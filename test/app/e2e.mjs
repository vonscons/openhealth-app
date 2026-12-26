// Browser checks of the whole app. Start "npm run app" first, and "npm run agent" for the live part.
//   node test/app/e2e.mjs            everything
//   node test/app/e2e.mjs stub       without a real agent or model
//   node test/app/e2e.mjs approvals  only the device approval and the stored password
//   node test/app/e2e.mjs journey    only the way through all steps, and what can go wrong on it
//   node test/app/e2e.mjs document   only the document and its squares
//   node test/app/e2e.mjs repairs    only what happens when building, sending or stopping fails
//   SHOTS=folder node test/app/e2e.mjs   also saves screenshots
//   APP_PORT=5184 AGENT_PORT=8797 node test/app/e2e.mjs   tests servers on other ports, at the same addresses the app uses
// Passkeys come from Chromium's virtual authenticator, so no real Touch ID is involved.
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import axe from "axe-core";
import { chromium } from "playwright";
import { analyze } from "../../agent/analyze.mjs";
import { canonicalBytes, scanOutbound, sha256Hex } from "../../core/index.js";
import { newPassword } from "../../web/vault/device.js";
import { NOTICE, openRecord, sealRecord } from "../../web/vault/seal.js";
import { WORDS } from "../../web/vault/words.js";

const APP = "http://localhost:5174/", OLD_APP = "http://127.0.0.1:5174/", AGENT = "http://127.0.0.1:8787";
const APP_PORT = process.env.APP_PORT ?? 5174, AGENT_PORT = process.env.AGENT_PORT ?? 8787;
const PASS = "correct horse battery";
const WIDTHS = [320, 360, 393, 402, 768, 1024, 1240, 1280, 1440, 1920, 2560, 3840];
const BANNED = /clinician-verified|md-signed|ehr-verified|secure enclave|\bquest\b|labcorp|zero leaks|70\/30|0 b(ytes)? uploaded/i;
const fixture = JSON.parse(await readFile(new URL("../../fixtures/OH-SUBJ-002.json", import.meta.url)));
const only = process.argv[2];

const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `: ${detail}`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ a stub in place of the service

/** The real rule-based report, made here, so the stub answers with valid data unless `edit` changes it. */
async function answerFor(bytes, sessionId) {
  const receivedSha256 = await sha256Hex(bytes);
  const { report } = await analyze(JSON.parse(new TextDecoder().decode(bytes)), receivedSha256, { ask: async () => { throw new Error("stub"); } });
  const now = new Date().toISOString();
  return { report, chat: [], receipt: { schema: "openhealth.receipt/1", sessionId, receivedSha256, receivedBytes: bytes.length, receivedAt: now, completedAt: now, reportSha256: await sha256Hex(canonicalBytes(report)), model: report.model } };
}
// A real server on a free port. The stub browser is told to reach it whenever the page calls port 8787, so upload events and CORS are real.
let state;
const stubServer = createServer(async (req, res) => {
  const now = state, chunks = [];
  const cors = { "Access-Control-Allow-Origin": "http://localhost:5174", "Access-Control-Allow-Headers": "Content-Type, X-Session-Id" };
  const reply = (status, body) => { res.writeHead(status, { ...cors, "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
  if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
  for await (const c of req) chunks.push(c);
  const bytes = Buffer.concat(chunks);
  if (req.url === "/health") await sleep(now.healthDelay ?? 0);
  if (req.url === "/health") return now.up ? reply(200, { ok: true }) : req.socket.destroy();
  if (req.url === "/revoke") {
    now.asked.push(JSON.parse(bytes).sessionId);
    await sleep(now.revokeDelay ?? 0);
    if (!now.revokeUp) return req.socket.destroy();
    const { sessionId } = JSON.parse(bytes);
    now.revoked.push(sessionId);
    return reply(200, { sessionId, revokedAt: new Date().toISOString() });
  }
  const id = req.headers["x-session-id"];
  now.analyze.push({ id, bytes });
  const answer = await answerFor(new Uint8Array(bytes), id);
  await now.edit?.(answer);
  await sleep(now.delay);
  if (now.drop) return req.socket.destroy();
  return now.status === 200 ? reply(200, answer) : reply(now.status, { error: "Internal error" });
});
const stub = async (_page, options = {}) => (state = { analyze: [], revoked: [], asked: [], up: true, revokeUp: true, delay: 0, edit: null, status: 200, drop: false, ...options });
await new Promise((done) => stubServer.listen(0, "127.0.0.1", done));

// ------------------------------------------------------------------ helpers

let browser;
const launch = async (agentPort) => {
  await browser?.close();
  const rules = ["localhost:5174", "127.0.0.1:5174"].map((at) => `MAP ${at} 127.0.0.1:${APP_PORT}`);
  browser = await chromium.launch({ args: [`--host-resolver-rules=${[...rules, `MAP 127.0.0.1:8787 127.0.0.1:${agentPort}`].join(", ")}`] });
};
/** device: "prf" locks passwords and approves, "noprf" only approves, "none" can't confirm the user. */
async function addDevice(page, device) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  if (device === "none") return null;
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", { options: {
    protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: device === "prf" } });
  return (method, params = {}) => cdp.send(`WebAuthn.${method}`, { authenticatorId, ...params });
}
async function open({ width = 1440, height = 900, init, initArg, device = "prf", at = APP, empty = false, ...rest } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, acceptDownloads: true, permissions: ["clipboard-read", "clipboard-write"], ...rest });
  if (init) await context.addInitScript(init, initArg);
  await context.addInitScript(() => {
    window.prompts = { create: 0, get: 0 };
    for (const kind of ["create", "get"]) {
      const real = navigator.credentials?.[kind].bind(navigator.credentials);
      if (real) navigator.credentials[kind] = async (options) => { window.prompts[kind]++; await window.hold; if (window.cancel) throw new DOMException("cancelled", "NotAllowedError"); return real(options); };
    }
  });
  const page = await context.newPage();
  page.problems = []; page.requests = []; page.logs = [];
  page.on("console", (m) => { page.logs.push(m.text()); if (["error", "warning"].includes(m.type())) page.problems.push(m.text()); });
  page.on("pageerror", (e) => page.problems.push(e.message));
  page.on("request", (r) => page.requests.push({ url: r.url(), method: r.method(), body: r.postDataBuffer(), headers: r.headers() }));
  page.on("dialog", (d) => { page.warned = d.type(); d.accept(); });
  page.device = await addDevice(page, device);
  await page.goto(at);
  await page.waitForSelector("main h1");
  if (!empty && await page.locator("main [data-state=empty]").count()) await press(page, "Use Sample"); // most checks start from the sample
  return page;
}
const press = (page, name) => page.getByRole("button", { name, exact: true }).first().click();
/** By the stable name of a button, whatever it says. */
const act = (page, action) => page.locator(`[data-action="${action}"]`).first().click();
/** Waits for a screen, by its state: the headline is only wording. */
const on = (page, state) => page.waitForSelector(`.stage:is(${[state].flat().map((s) => `[data-state="${s}"]`).join()})`, { timeout: only === "live" || !state ? 160_000 : 10_000 });
const shows = async (page, text) => (await page.locator("body").innerText()).includes(text);
const bar = (page) => page.locator("#session p").innerText();
const REVIEW = "choose", REPORT = ["report", "saved-run"];
/** The squares lift, then the choice opens by itself. */
const toReview = (page, opens = REVIEW) => on(page, opens);
const more = async (page) => { if (!await page.locator("main details:not(details details)").first().evaluate((d) => d.open)) await page.locator("main summary", { hasText: /^More$/ }).click(); };
const details = (page) => page.locator("main summary", { hasText: /^Details$/ }).click();
/** Locks the document, opens it again and goes to the choice. */
async function seal(page, opens = REVIEW) {
  await act(page, "lock");
  await on(page, "locked");
  await unlock(page, opens);
}
async function unlock(page, opens = REVIEW) { await act(page, "unlock"); await toReview(page, opens); }
async function lockTyped(page) {
  await page.fill("#passphrase", PASS);
  await page.fill("#repeat", PASS);
  await act(page, "lock");
  await on(page, "locked");
}
async function sealTyped(page, opens = REVIEW) { await lockTyped(page); await openTyped(page, PASS, opens); }
async function unlockTyped(page, pass = PASS) { await page.fill("#passphrase", pass); await act(page, "unlock"); }
async function openTyped(page, pass = PASS, opens = REVIEW) { await unlockTyped(page, pass); await toReview(page, opens); }
/** Until every move is over. */
const still = (page) => page.waitForFunction(() => !document.querySelector(".moving"));
const back = async (page) => { await page.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished))); await press(page, "Back"); };
async function make(page) { await act(page, "make-copy"); await on(page, "ready"); }
async function send(page) { await make(page); await act(page, "send"); }
/** It asks only while a report could still be lost. */
async function stopAccess(page) {
  await act(page, "stop");
  if (await page.locator("dialog").count()) await act(page, "confirm");
}
async function done(page) { await act(page, "done"); await on(page, "locked"); }
const choose = (page, name, content) => page.setInputFiles("#file", { name, mimeType: "application/octet-stream", buffer: Buffer.from(typeof content === "string" ? content : JSON.stringify(content)) });
async function saved(page, name) {
  const [file] = await Promise.all([page.waitForEvent("download"), press(page, name)]);
  return { name: file.suggestedFilename(), text: await readFile(await file.path(), "utf8") };
}
async function receiptFile(page) {
  if (!await page.locator("main details").first().evaluate((d) => d.open)) await details(page);
  return saved(page, "Download Receipt");
}
const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `${name}-${page.viewportSize().width}.png`), fullPage: true }); };

const layout = { overflow: [], small: [], axe: [], label: [], banned: [], focus: [] };
/** Runs on every screen: no sideways scroll at any width, 48 px targets, axe, the label, no banned claim. */
async function inspect(page, name) {
  await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a.effect.getTiming().iterations !== Infinity).map((a) => a.finished))); // a fading dialog has false contrast. The reading light never ends
  const size = page.viewportSize();
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: size.height });
    const extra = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (extra > 0) layout.overflow.push(`${name} at ${width}: ${extra} px`);
    if (![393, 768, 1440].includes(width)) continue;
    layout.small.push(...await page.evaluate((where) => [...document.querySelectorAll("button, a:not(.skip), summary, input, label.button")].filter((n) => n.checkVisibility() && !n.closest("dialog:not([open])")).flatMap((n) => {
      const r = n.getBoundingClientRect();
      return r.width < 47.9 || r.height < 47.9 ? [`${where}: ${n.textContent || n.id} ${Math.round(r.width)}x${Math.round(r.height)}`] : [];
    }), `${name} at ${width}`));
    await page.evaluate(axe.source);
    const { violations } = await page.evaluate(() => window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] }));
    layout.axe.push(...violations.map((v) => `${name} at ${width}: ${v.impact} ${v.id} (${v.nodes[0].target})`));
    await shot(page, name);
  }
  await page.setViewportSize(size);
  const text = await page.locator("body").innerText();
  if (!await page.locator("#label").isVisible() || !text.includes(NOTICE)) layout.label.push(name);
  if (BANNED.test(text)) layout.banned.push(`${name}: ${text.match(BANNED)[0]}`);
}
const report = (name, list) => check(name, list.length === 0, [...new Set(list)].join("; "));

// ------------------------------------------------------------------ the journey against a stub

async function stubbed() {
  await launch(stubServer.address().port);
  if (only === "repairs") return repairs();
  if (!["approvals", "journey"].includes(only)) await documents(); if (only === "document") return;
  if (only !== "journey") await approvals(); if (only === "approvals") return;
  { // the main path, with every screen inspected
    const page = await open(), s = await stub(page, { delay: 1500 });
    await inspect(page, "record");
    await seal(page);
    check("5. nothing is requested from the agent before sending", !page.requests.some((r) => r.url.startsWith(AGENT)));
    check("3. the bar says nothing is sent before sending", await bar(page) === "Nothing sent");
    await inspect(page, "review");
    await details(page); await page.getByText("Exact Data").click();
    await inspect(page, "review-details");
    const known = scanOutbound(new TextEncoder().encode("{}"), fixture).searched;
    check("counts under Details come from the data", await shows(page, `No match for ${known} known personal details.`) && await shows(page, "205 lab values, 3 weights, 2 medications and 1 allergy"));
    await make(page);
    check("making a copy sends nothing, and the focus is on the title, not on Send", s.analyze.length === 0 && !page.requests.some((r) => r.url.startsWith(AGENT)) && await page.evaluate(() => document.activeElement.tagName) === "H1");
    check("Copy Ready: two equal buttons, what our agent does, and what a copy means", await page.locator(".dock p").allInnerTexts().then((t) => t.join("|")) === `${WORDS.receiverDoes}|Anyone who gets this copy can keep it.` && await page.evaluate(() => { const [a, b] = ["send", "save-file"].map((x) => document.querySelector(`[data-action=${x}]`).getBoundingClientRect()); return a.top === b.top && Math.abs(a.width - b.width) < 1 && a.height === b.height; }) && await page.locator(".dock small").allInnerTexts().then((t) => t.join()) === `${WORDS.receiver},For your own AI`);
    check("our agent is never called an AI", !/\bAI\b/.test(WORDS.receiver + WORDS.receiverDoes));
    await inspect(page, "ready");
    const bars = [];
    await page.exposeFunction("seen", (t) => bars.push(t));
    await page.evaluate(() => new MutationObserver(() => window.seen(document.querySelector("#session p").textContent)).observe(document.querySelector("#session"), { childList: true, subtree: true, characterData: true }));
    await page.evaluate(() => { const b = document.querySelector("[data-action=send]"); for (let i = 0; i < 10; i++) b.click(); });
    await on(page, "waiting");
    await page.waitForTimeout(200);
    check("focus moves to the new heading", await page.evaluate(() => document.activeElement.tagName) === "H1");
    await on(page, REPORT);
    check("7. ten fast clicks make one request", s.analyze.length === 1, String(s.analyze.length));
    check("3. the bar never says nothing is sent once sending starts", bars.length > 0 && !bars.slice(bars.findIndex((t) => t !== "Nothing sent")).includes("Nothing sent"), bars.join(" | "));
    check("4. the size shown is the size received", /^Sent \d\d:\d\d ICT$/.test(await bar(page)) && (await details(page), await shows(page, `${s.analyze[0].bytes.length.toLocaleString("en-US")} bytes`)), await bar(page));
    check("fixed rules are named as such", await shows(page, "Fixed rules wrote this."));
    await checkSources(page);
    await inspect(page, "report");

    await page.goBack(); await sleep(300);
    check("going back can't change what was sent", await page.locator("[data-state=report]").count() === 1 && await page.locator("[data-group]").count() === 0);
    const reportFile = await saved(page, "Save Report");
    await stopAccess(page);
    await on(page, "stopped");
    check("stop after the report: no question, honest words and one call", await page.locator("dialog").count() === 0 && await shows(page, WORDS.agentKeeps) && s.revoked.length === 1 && s.revoked[0] === s.analyze[0].id);
    check("the bar shows the stop time", /^Stopped \d\d:\d\d ICT$/.test(await bar(page)));
    await inspect(page, "finish");
    const receipt = await receiptFile(page);
    check("2. downloads carry the label", [reportFile, receipt].every((f) => f.text.includes(NOTICE)), `${reportFile.name} ${receipt.name}`);
    check("14. downloads make no banned claim", ![reportFile, receipt].some((f) => BANNED.test(f.text)));
    await back(page); await on(page, "report");
    check("the report can be read after stopping", await page.locator(".finding").count() > 0);
    const canary = JSON.parse(s.analyze[0].bytes.toString()).leaves.at(-1).value;
    const kept = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.documentElement.outerHTML]));
    check("14. the canary is in no page, storage, log or download", ![kept, page.logs.join(), reportFile.text, receipt.text].some((t) => t.includes(canary)));
    check("only the sealed file and the marker are stored", !Object.values(fixture.identity).some((v) => kept.split("<html")[0].includes(v)));
    check("17. every request stays on this computer", page.requests.every((r) => /^(http:\/\/(localhost:5174|127\.0\.0\.1:8787)\/|blob:)/.test(r.url)));
    check("no console errors", page.problems.length === 0, page.problems.join("; "));
    await done(page);
    check("done: the summary is locked, and the bar still mentions the copy", (await bar(page)).startsWith("Nothing new sent. Earlier: sent ") && s.revoked.length === 1);
    await inspect(page, "unlock");
    await page.context().close();
  }

  { // passphrase and file problems
    const page = await open({ device: "none" });
    await act(page, "lock");
    check("short passphrase explained", await shows(page, "Enter at least 12 characters."));
    await page.fill("#passphrase", PASS); await page.fill("#repeat", `${PASS}x`); await page.keyboard.press("Enter");
    check("mismatch explained", await shows(page, "The passphrases don't match."));
    const refusal = (words) => page.locator("[data-notice=fail]", { hasText: words }).waitFor({ timeout: 12_000 }).then(() => true, () => false); // a PDF goes through the worker first
    await choose(page, "scan.pdf", "%PDF-1.7");
    check("a PDF that is not our sample: words", await refusal("Only our sample report opens here for now."));
    await choose(page, "notes.txt", "Not a record");
    check("unsupported file: words", await refusal("Only OpenHealth files open here. Try another file."));
    await inspect(page, "file-error");
    await press(page, "Use Sample");
    await choose(page, "patient.json", { resourceType: "Bundle" });
    await page.waitForSelector("[data-notice=fail]");
    check("real patient file: words", await shows(page, "Only test data opens here. Try another file."));
    await press(page, "Use Sample");
    await sealTyped(page);
    await back(page); await on(page, "open"); await still(page); await more(page);
    check("how it's locked: words", await shows(page, "AES-256-GCM, with post-quantum ML-KEM-768 and ML-DSA-65."));
    const file = await saved(page, "Download Locked File");
    check("the sealed file opens again outside the app", file.name === "OH-SUBJ-002.openhealth.pqe" && (await openRecord(new TextEncoder().encode(file.text), PASS)).records.length === fixture.records.length);
    await page.reload();
    await on(page, "locked");
    check("a page left while a copy was ready warned first", page.warned === "beforeunload");
    await unlockTyped(page, "wrong horse battery");
    await page.waitForSelector("#passphrase[aria-invalid]");
    check("wrong passphrase: words, and the text stays", await shows(page, "That didn't open it. Check capitals and spaces.") && await page.inputValue("#passphrase") === "wrong horse battery");
    await more(page); await press(page, "Forgot Passphrase");
    await inspect(page, "forgot-dialog");
    check("lost passphrase: words", await shows(page, "It can't be recovered."));
    await press(page, "Delete Locked Record");
    await on(page, "empty");
    check("empty record step: a way on", await page.getByRole("button", { name: "Use Sample" }).isVisible() && await page.evaluate(() => localStorage.length) === 0);
    await choose(page, file.name, file.text);
    await page.waitForSelector("text=Passphrase or Recovery Password");
    await openTyped(page);
    check("a downloaded sealed file can be opened", true);
    const damaged = JSON.parse(file.text); damaged.kdf.iterations += 1;
    await back(page); await on(page, "open"); await still(page);
    await choose(page, file.name, damaged);
    await page.waitForSelector("[data-notice=fail]");
    check("damaged file: words, and the open record stays", await shows(page, "This file was changed. Open another one.") && await page.locator("[data-state=open]").count() === 1);
    await inspect(page, "damaged-file");
    await page.context().close();
  }

  { // the first visit: an empty page that asks for a PDF, and nothing loaded that the person didn't open
    const page = await open({ empty: true });
    check("first visit: empty, with one main button for the PDF", await page.locator("main [data-state=empty]").count() === 1 && await page.locator("main .document").count() === 0 && await page.locator("main [data-action=open-file]").innerText() === WORDS.openPdf);
    check("first visit: the sample PDF comes first among the links", (await page.locator("main .links button").allInnerTexts()).join() === ["Get Sample PDF", WORDS.openLocked, "Use Sample"].join());
    const window = page.waitForEvent("filechooser", { timeout: 5000 });
    await act(page, "open-file");
    await (await window).setFiles(new URL("../../fixtures/OH-SUBJ-002-lab-report.pdf", import.meta.url).pathname);
    await on(page, "plain");
    await act(page, "lock");
    await on(page, "locked");
    check("first visit: the PDF is read, then locked", await shows(page, WORDS.read(38, 1)));
    await inspect(page, "first-visit");
    await page.context().close();
  }

  { // personal data in the record
    const page = await open(), s = await stub(page);
    const planted = structuredClone(fixture);
    planted.records[0].unit = `mg/dL call ${fixture.identity.phone}`;
    await choose(page, "planted.json", planted);
    await page.waitForSelector("text=planted", { timeout: 500 }).catch(() => {});
    await seal(page, "blocked");
    check("6. a planted phone number blocks sending", await shows(page, "Personal details found: phone. Open another file.") && await page.locator("[data-action=make-copy], [data-action=send], [data-action=save-file]").count() === 0 && s.analyze.length === 0);
    await inspect(page, "scan-blocked");
    await act(page, "open-file");
    check("a blocked record leads to another one", await page.locator("[data-state=empty]").count() === 1);
    await page.context().close();
  }

  { // an entry without a sharing rule stops the whole record
    const page = await open(), odd = structuredClone(fixture);
    odd.records.push({ ...fixture.records.find((r) => r.kind === "medication"), name: "unlisted drug" });
    await choose(page, "odd.json", odd); await page.waitForSelector("[data-notice=fail]");
    check("no sharing rule: the record is refused, and the drug isn't named", await shows(page, "One entry has no sharing rule. Open another file.") && !await shows(page, "unlisted") && await page.evaluate(() => localStorage.length) === 0);
    await page.context().close();
  }

  { // the browser cannot store
    const page = await open({ init: () => { Storage.prototype.setItem = () => { throw new DOMException("full", "QuotaExceededError"); }; } });
    await act(page, "lock"); await on(page, "open");
    check("can't save: words", await shows(page, "This browser can't keep your record. Download both now."));
    await inspect(page, "cannot-save");
    const file = await saved(page, "Download Locked File"), password = passwordIn((await saved(page, "Get Recovery Password")).text);
    check("can't save: the downloaded file opens with the downloaded password", (await openRecord(new TextEncoder().encode(file.text), password)).records.length === fixture.records.length);
    await page.context().close();
  }

  { // agent down, then up
    const page = await open(), s = await stub(page, { up: false });
    await seal(page); await send(page);
    await page.waitForSelector("[data-problem]");
    check("agent down: words, and nothing was sent", await shows(page, WORDS.offline) && s.analyze.length === 0 && await bar(page) === "Nothing sent");
    check("an error takes the focus", await page.evaluate(() => document.activeElement.classList.contains("notice")));
    await inspect(page, "agent-down");
    await press(page, "Open Recorded Run");
    await on(page, REPORT);
    check("20. the saved run says it is not live", /Recorded \d+ \w+ 2026, \d\d:\d\d ICT\. Not live\./.test(await page.locator("main").innerText()) && await bar(page) === "Recorded run, nothing sent");
    await checkSources(page);
    await inspect(page, "saved-run");
    check("the saved report download says it is not live", (await saved(page, "Save Report")).text.includes("Not live."));
    await press(page, "Close Recorded Run"); await on(page, REVIEW);
    check("an approval doesn't outlive its screen", await page.locator("[data-action=send]").count() === 0);
    await make(page); await act(page, "send"); await page.waitForSelector("[data-problem]");
    s.up = true;
    const asked = (await prompts(page)).get;
    await act(page, "send");
    await on(page, REPORT);
    check("agent back up: the unused approval still counts", s.analyze.length === 1 && (await prompts(page)).get === asked);
    await page.context().close();
  }

  for (const [name, options, words] of [
    ["agent fails midway", { status: 500 }, WORDS.failed.other],
    ["packet arrives twice", { status: 409 }, "The copy arrived twice, so no report came. Try again."],
    ["connection lost midway", { drop: true }, WORDS.failed.other],
    ["8. a changed number", { edit: (a) => { a.report.findings[0].text = "HOMA-IR went from 3.33 to 7.77."; } }, "The report failed our checks. Try again."],
    ["8. a changed value", { edit: (a) => { a.report.findings[0].values[0] = 7.77; } }, "The report failed our checks. Try again."],
    ["a receipt for another packet", { edit: (a) => { a.receipt.receivedSha256 = `0x${"7".repeat(64)}`; } }, "The report failed our checks. Try again."],
  ]) {
    const page = await open(), s = await stub(page, options);
    await seal(page); await send(page);
    await on(page, "failed");
    check(`${name}: words, nothing shown`, await shows(page, words) && !await shows(page, "7.77"));
    if (options.status) {
      await inspect(page, "failed");
      Object.assign(s, { status: 200 });
      await act(page, "try-again");
      await on(page, REVIEW);
      check("try again ends the old session and sends nothing by itself", s.revoked[0] === s.analyze[0].id && s.analyze.length === 1);
      await send(page); await on(page, REPORT);
      check("try again makes a new packet and session", s.analyze[1].id !== s.analyze[0].id && !s.analyze[1].bytes.equals(s.analyze[0].bytes));
    }
    await page.context().close();
  }

  { // slow, then stopped while waiting, with a late answer
    const page = await open();
    await page.clock.install();
    const s = await stub(page, { delay: 3000 });
    await seal(page); await send(page); await on(page, "waiting");
    check("the wait looks like the result, in plain grey lines", await page.locator(".report .bar").count() > 0 && await page.locator(".report canvas").count() === 0);
    const wait = await page.evaluate(() => { const card = document.querySelector(".agent"), copy = card.querySelector(".document.agents"), light = card.querySelector(".light").getAnimations()[0]; return { card: card.innerText, sheet: document.querySelector(".report").innerText, copies: document.querySelectorAll(".document").length, inert: Boolean(copy.closest("[inert]")), turns: light.effect.getTiming().iterations }; });
    check("the wait says who works, on what, and where the report comes back", wait.card.startsWith(WORDS.receiver) && wait.card.includes(WORDS.reading) && wait.sheet.includes(WORDS.comesBack) && wait.sheet.includes("Usually under 20 seconds.") && wait.copies === 1 && wait.inert, JSON.stringify(wait));
    check("the wait invents no progress", wait.turns === null || wait.turns === Infinity, String(wait.turns));
    check("the wait shows no percentage and no count", !/%|\d+ of \d+|step \d/i.test(wait.sheet + await page.locator("h1").innerText()) && await page.locator("main progress, main [role=progressbar]").count() === 0);
    await act(page, "stop");
    check("11. the dialog opens on Keep Waiting", await page.evaluate(() => document.activeElement.textContent) === "Keep Waiting");
    check("11. the dialog highlights Stop only", await page.locator("dialog button.primary").allTextContents().then((t) => t.join()) === "Stop");
    await inspect(page, "dialog");
    await page.keyboard.press("Enter");
    await page.waitForSelector("dialog", { state: "detached" });
    check("a stray Enter keeps access", s.revoked.length === 0);
    await act(page, "stop");
    await page.keyboard.press("Escape");
    await page.waitForSelector("dialog", { state: "detached" });
    const after = await page.evaluate(() => document.activeElement.textContent.slice(0, 80));
    check("escape keeps access and returns the focus", s.revoked.length === 0 && after === "Stop", after);
    await inspect(page, "waiting");
    await page.clock.fastForward(21_000);
    await page.waitForSelector("[data-notice=wait]");
    check("agent slow after 20 seconds: words, and the saved run is at hand", await shows(page, "This takes longer than usual. Wait or stop.") && await page.getByRole("button", { name: "Open Recorded Run" }).isVisible());
    await inspect(page, "slow");
    s.delay = 0;
    await stopAccess(page); await on(page, "stopped");
    await sleep(3500);
    check("10. stopped while waiting: a late report never appears", await page.locator(".findings").count() === 0 && await page.locator("#back").isHidden());
    await page.context().close();
  }

  { // the agent does not confirm the stop
    const page = await open(), s = await stub(page);
    await seal(page); await send(page); await on(page, REPORT);
    s.revokeUp = false;
    await stopAccess(page); await on(page, "unconfirmed");
    const text = await page.locator("body").innerText();
    check("stop not confirmed: words, never \"Access stopped\"", text.includes(WORDS.noAnswerToStop) && !/access stopped|^Stopped/im.test(text));
    await inspect(page, "stop-unconfirmed");
    s.revokeUp = true;
    await press(page, "Try Again"); await on(page, "stopped");
    check("try again confirms the stop", s.revoked.length === 1);
    await page.reload();
    await on(page, "locked");
    check("12. refresh on Stopped", await shows(page, "The agent was stopped."));
    await page.context().close();
  }

  { // refresh while waiting and on the report
    const page = await open(), s = await stub(page, { delay: 20_000 });
    await seal(page); await send(page); await on(page, "waiting");
    await page.reload();
    await page.waitForSelector("text=The page closed, so the agent was stopped.");
    check("12. refresh while waiting ends the session at the agent", s.revoked.includes(s.analyze[0].id) && !(await bar(page)).startsWith("Nothing sent"), await bar(page));
    await inspect(page, "reload-ended");
    s.delay = 0;
    await unlock(page); await send(page); await on(page, REPORT);
    page.warned = null; s.revokeUp = false;
    await page.reload();
    await page.waitForSelector(`text=${WORDS.noAnswerToStop}`);
    check("12. refresh on Report warns, and says when the end is not confirmed", page.warned === "beforeunload");
    s.revokeUp = true;
    await press(page, "Try Again");
    await page.waitForSelector("text=The page closed, so the agent was stopped.");
    await page.context().close();
  }

  { // odd orders of events
    const page = await open(), s = await stub(page, { delay: 300 });
    s.healthDelay = 700;
    await seal(page); await send(page); await page.goBack(); await sleep(1500);
    check("a copy thrown away during the check is not sent", s.analyze.length === 0 && await bar(page) === "Nothing sent" && await page.locator("[data-state=open]").count() === 1);
    await press(page, "Copy for AI"); await on(page, REVIEW);
    await page.evaluate(() => { window.hold = new Promise((r) => { window.release = r; }); });
    await act(page, "make-copy"); await page.goBack(); await page.evaluate(() => { window.release(); window.hold = null; }); await sleep(1000);
    check("leaving while the device asks makes no copy", s.analyze.length === 0 && await page.locator("[data-action=send]").count() === 0 && await page.locator("[data-state=open]").count() === 1);
    await press(page, "Copy for AI"); await make(page); await press(page, "Back"); await on(page, REVIEW);
    check("Back from Copy Ready takes the approval away", await page.locator("[data-action=send], [data-action=save-file]").count() === 0);
    await make(page); await page.goBack(); await on(page, "open"); await press(page, "Lock"); await on(page, "locked");
    check("locking takes it away too", await page.locator("[data-action=send], [data-action=save-file]").count() === 0 && s.analyze.length === 0);
    await unlock(page); s.healthDelay = 0; s.delay = 1500;
    await send(page); await on(page, "waiting"); await page.goBack(); await sleep(200);
    check("going back while waiting keeps the wait and its Stop", await page.locator(".dock [data-action=stop]").count() === 1);
    await on(page, REPORT);
    await page.locator("#skip").focus(); await page.keyboard.press("Enter");
    check("the skip link keeps the screen", await page.evaluate(() => document.activeElement.id === "main" && document.querySelector(".stage").dataset.state === "report"));
    s.revokeDelay = 600;
    await act(page, "done");
    check("Done from the report asks nothing, and puts the summary up at once", await page.locator("dialog").count() === 0 && await page.locator("[data-state=open]").count() === 1);
    await on(page, "locked"); await sleep(900);
    check("Done ends the open session at the agent", s.revoked.at(-1) === s.analyze.at(-1).id);
    s.revokeDelay = 0;
    await page.reload(); await on(page, "locked");
    check("3. a reload does not forget what was sent", (await bar(page)).startsWith("Nothing new sent. Earlier: sent "), await bar(page));
    s.delay = 5000; s.revokeUp = false;
    await unlock(page); await send(page); await on(page, "waiting");
    await stopAccess(page); await on(page, "unconfirmed");
    await act(page, "done");
    const warning = `text=${WORDS.noAnswerToStop}`;
    await page.waitForSelector(warning);
    check("Done keeps the warning and Try Again, and never says stopped", !/agent was stopped/i.test(await page.locator("body").innerText()) && await page.getByRole("button", { name: "Try Again" }).isVisible());
    await inspect(page, "start-over-unconfirmed");
    await page.reload(); await page.waitForSelector(warning);
    check("a reload keeps the warning too", await page.getByRole("button", { name: "Try Again" }).isVisible());
    await unlock(page); await still(page); await back(page); await page.waitForSelector(warning);
    check("unlocking keeps the warning", await page.locator("[data-state=open]").count() === 1);
    s.revokeUp = true;
    await press(page, "Try Again"); await page.waitForSelector("text=The agent was stopped.");
    check("try again then clears it", s.revoked.at(-1) === s.analyze.at(-1).id && await page.getByRole("button", { name: "Try Again" }).count() === 0);
    await page.context().close();
  }
  { // the upload never finishes, so nothing may call it sent
    const page = await open({ init: () => { XMLHttpRequest.prototype.send = function () { this.upload.onprogress?.(); }; } });
    await stub(page);
    await seal(page); await send(page); await page.waitForFunction(() => document.querySelector("#session p").textContent === "Sending...");
    await stopAccess(page); await on(page, "stopped");
    const words = WORDS.mayHaveReached("17,807 bytes");
    check("unconfirmed send: bar and Details say so", (await bar(page)).includes("May have been sent") && (await details(page), await page.locator("main").innerText()).includes(`Not confirmed. ${words}`) && !/were sent|Sent at/.test(await page.locator("body").innerText()));
    await inspect(page, "send-unconfirmed");
    const kept = JSON.parse((await receiptFile(page)).text);
    check("unconfirmed send: the receipt leaves out time and size", kept.sendConfirmed === false && !("sentAt" in kept) && !("bytesSent" in kept));
    await done(page);
    check("unconfirmed send: still so after Done", (await bar(page)).includes("Earlier: may have been sent "), await bar(page));
    await page.context().close();
  }
  { // a second tab made by duplicating this one
    const page = await open(), s = await stub(page);
    await seal(page); await send(page); await on(page, REPORT);
    const [copy] = await Promise.all([page.context().waitForEvent("page"), page.evaluate(() => { window.open(location.href); })]);
    await copy.waitForSelector("h1"); await sleep(500);
    check("a duplicated tab does not end the session", s.revoked.length === 0 && await copy.evaluate(() => !document.body.innerText.includes("was stopped")));
    await page.context().close();
  }

  { // on a phone, from the first frame after Unlock until the report: no identity on the copy, and nothing wider than the screen
    const page = await open({ width: 402, height: 874 }), s = await stub(page, { delay: 700 });
    s.healthDelay = 300;
    const day = "9 Mar 1984", own = [...Object.values(fixture.identity).map(String).filter((t) => t.length > 3 && !["true", "false"].includes(t)), day, ...new Set(fixture.records.flatMap((r) => [r.author, r.organization])), "Aug 2026", "Nov 2026", "tirzepatide"];
    await page.evaluate((terms) => {
      window.frames = 0; window.leaks = new Set(); window.wide = new Set();
      const look = () => { for (const copy of document.querySelectorAll(".document.agents")) for (const t of terms) if (copy.outerHTML.includes(t)) window.leaks.add(t); };
      new MutationObserver(look).observe(document, { childList: true, subtree: true, characterData: true, attributes: true }); // also what never gets painted
      const frame = () => { look(); if (document.querySelector(".agents")) window.frames++; const over = document.documentElement.scrollWidth - innerWidth; if (over > 0) window.wide.add(`${document.querySelector(".stage")?.dataset.state} ${over} px at ${innerWidth}`); requestAnimationFrame(frame); };
      requestAnimationFrame(frame);
    }, own);
    check("the frame check knows what it looks for", (await page.locator(".yours").innerText()).includes(fixture.identity.fullName) && own.includes(fixture.identity.fullName));
    for (const width of [402, 360]) {
      await page.setViewportSize({ width, height: 874 });
      await act(page, "lock"); await on(page, "locked"); await unlock(page); await still(page);
      const tree = await page.locator(".agents").ariaSnapshot();
      if (own.some((t) => tree.includes(t))) await page.evaluate(() => window.leaks.add("accessibility tree"));
      await page.evaluate(() => { const old = document.querySelector(".agents"); window.turned?.disconnect(); window.turned = new MutationObserver(() => { const copy = document.querySelector(".agents"); if (copy && copy !== old && copy.textContent.includes("ApoB")) window.leaks.add("a part that was switched off"); }); window.turned.observe(document, { childList: true, subtree: true, characterData: true }); });
      await page.locator("[data-group=lipids]").click(); await sleep(900); await page.evaluate(() => window.turned.disconnect());
      await send(page); await page.waitForFunction(() => document.querySelector("#session p").textContent === "Sending...").catch(() => {});
      await on(page, REPORT); await stopAccess(page); await on(page, "stopped"); await still(page); await done(page);
      const { frames, leaks, wide } = await page.evaluate(() => ({ frames: window.frames, leaks: [...window.leaks], wide: [...window.wide] }));
      check(`${width}: no frame, node or label of the copy ever holds who the patient is`, frames > 60 && leaks.length === 0, `${frames} frames, ${leaks}`);
      check(`${width}: nothing is ever wider than the screen, also not while sending`, wide.length === 0, wide.join("; "));
      if (width === 402) { await page.evaluate(() => { localStorage.clear(); window.leaks.clear(); }); await choose(page, "again.json", fixture); await page.waitForSelector(".file-name"); }
    }
    await page.context().close();
  }

  { // screens opened without what they need
    const page = await open();
    const at = async (step) => page.evaluate((id) => { dispatchEvent(new PopStateEvent("popstate", { state: { step: id } })); return document.querySelector("main").innerText; }, step);
    check("empty screens lead somewhere", (await at("review")).includes("Your Summary") && (await at("report")).includes("No report yet.") && (await at("finish")).includes("Nothing to stop."));
    await inspect(page, "empty-finish");
    await page.context().close();
  }

  for (const [name, options] of [["1. keyboard only at 1440 px", {}], ["1. keyboard only at 393 px", { width: 393, height: 852 }], ["16. 200% zoom with reduced motion", { width: 720, height: 450, deviceScaleFactor: 2, reducedMotion: "reduce" }]]) {
    const page = await open(options);
    await stub(page, { delay: 300 });
    await keyboardJourney(page);
    check(`${name}: sample to receipt`, true);
    if (options.reducedMotion) check("16. reduced motion turns animation off", await page.evaluate(() => getComputedStyle(document.querySelector("button")).transitionProperty !== "background-color" || getComputedStyle(document.querySelector("button")).transitionDuration === "0s"));
    await page.context().close();
  }
  await repairs();
  report("15. focus is always visible", layout.focus);
  report("no sideways scroll from 320 to 2560 px, on every screen", layout.overflow);
  report("15. every target is 48 px or more", layout.small);
  report("accessibility check has no findings", layout.axe);
  report("2. the label is on every screen", layout.label);
  report("14. no banned claim on any screen", layout.banned);
}

/** What happens when building, sending or stopping fails: nobody is stuck, nothing is lost, and the words stay true. */
async function repairs() {
  const ready = "[data-action=make-copy]:not([aria-disabled])";
  /** The next hash can't be made, so the next copy can't be built. */
  const fail = (page) => page.evaluate(() => { const real = SubtleCrypto.prototype.digest; SubtleCrypto.prototype.digest = async function () { SubtleCrypto.prototype.digest = real; throw new Error("no memory"); }; });
  const part = async (name, run) => { try { await run(); } catch (e) { check(`${name}: the run finished`, false, e.message.split("\n")[0]); } };

  await part("a switch that fails", async () => {
    const page = await open(), s = await stub(page), box = (id) => page.locator(`[data-group=${id}]`);
    await seal(page); await still(page); await box("weight").click(); await page.waitForSelector(ready); await still(page);
    await fail(page); await box("lipids").click(); await page.waitForSelector("[data-problem]", { timeout: 4000 });
    check("a copy that can't be built: the last choice is back, on the same screen", await box("lipids").isChecked() && !await box("weight").isChecked() && await page.locator("[data-state=choose]").count() === 1 && await page.locator("dialog").count() === 0 && await shows(page, "The copy couldn't be made. Try again."));
    await inspect(page, "not-built");
    await send(page); await on(page, REPORT);
    const names = JSON.parse(s.analyze[0].bytes.toString()).leaves.map((l) => l.name);
    check("and what goes out is that choice", names.includes("ApoB") && !names.includes("Body Weight"));
    await page.context().close();
  });
  await part("a new try that fails", async () => {
    const page = await open(), s = await stub(page, { status: 500 });
    await seal(page); await send(page); await on(page, "failed");
    s.status = 200;
    await fail(page); await act(page, "try-again"); await page.waitForSelector("[data-state=choose] [data-problem]", { timeout: 4000 });
    check("Try Again that can't build a copy leaves a way on", await page.locator(ready).innerText() === "Try Again" && s.revoked.length === 1);
    await fail(page); await act(page, "make-copy"); await sleep(300); await page.waitForSelector("[data-problem]");
    await act(page, "make-copy"); await page.waitForFunction(() => !document.querySelector("[data-problem]")); await page.waitForSelector(ready); await send(page); await on(page, REPORT);
    check("and then it works", s.analyze.length === 2 && s.analyze[1].id !== s.analyze[0].id);
    await page.context().close();
  });
  await part("the order of days", async () => {
    const page = await open({ width: 402, height: 874 });
    await stub(page, { edit: async (a) => { for (const f of a.report.findings.filter((x) => x.leafIds.length === 2)) { f.leafIds.reverse(); f.values.reverse(); } a.receipt.reportSha256 = await sha256Hex(canonicalBytes(a.report)); } });
    await seal(page); await send(page); await on(page, REPORT);
    const row = await page.locator(".finding-row").evaluateAll((all) => all.map((n) => n.textContent).find((t) => t.startsWith("Fasting Insulin")));
    check("before and after follow the days, whatever order the agent used", /before 12\.97, after 8\.14 .*37% lower/.test(row), row);
    await stopAccess(page); await on(page, "stopped");
    check("402: the stop time stays on one line", await page.locator("#session p").evaluate((n) => n.getBoundingClientRect().height) < 24 && /^Stopped \d\d:\d\d$/.test(await bar(page)), await bar(page));
    await page.context().close();
  });
  await part("calm on a phone", async () => {
    const page = await open({ width: 402, height: 874 }), named = { delay: 2500, edit: async (a) => { a.report.model = a.receipt.model = "claude-haiku-5-5"; a.receipt.reportSha256 = await sha256Hex(canonicalBytes(a.report)); } };
    await stub(page, named);
    await page.evaluate(() => {
      window.sizes = []; window.blank = 0; window.lines = 0;
      const frame = () => {
        const state = document.querySelector(".stage")?.dataset.state, copy = document.querySelector(".agents");
        if (state === "choose" && copy) window.sizes.push([copy.getBoundingClientRect().width / copy.offsetWidth, copy.getBoundingClientRect().left]);
        if (state === "waiting") { const all = [...document.querySelectorAll(".report .findings > li")]; window.lines++; if (!all.length || all.some((n) => getComputedStyle(n).opacity !== "1")) window.blank++; }
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    await seal(page); await still(page); await sleep(200);
    const sizes = await page.evaluate(() => window.sizes), lefts = sizes.map(([, left]) => left);
    check("402: the copy comes in at full size, in one movement", sizes.length > 10 && sizes.every(([size]) => Math.abs(size - 1) < 0.01) && lefts[0] > 300 && lefts.every((x, i) => !i || x <= lefts[i - 1] + 1), `${sizes.length} frames, smallest ${Math.min(...sizes.map(([size]) => size)).toFixed(2)}`);
    await send(page); await on(page, REPORT);
    const { blank, lines } = await page.evaluate(() => ({ blank: window.blank, lines: window.lines }));
    check("402: the waiting page has its lines from the first frame", lines > 10 && blank === 0, `${blank} of ${lines} frames`);
    await done(page); await still(page);
    const status = page.locator("#session p"), seen = await status.evaluate((n) => ({ height: n.getBoundingClientRect().height, short: n.querySelector(".brief")?.innerText }));
    check("402: after Done the header is one short line", seen.height < 24 && /^Earlier: sent \d\d:\d\d$/.test(seen.short), JSON.stringify(seen));
    const heard = await status.ariaSnapshot();
    check("402: a screen reader gets the whole sentence, once", /Nothing new sent\. Earlier: sent \d\d:\d\d/.test(heard) && heard.match(/Earlier/g).length === 1, heard);
    await page.context().close();
    const wide = await open({ width: 1470, height: 830 }); await stub(wide, named);
    await seal(wide); await send(wide); await on(wide, REPORT); await still(wide);
    const rows = await wide.locator(".author").evaluate((n) => { const walk = document.createTreeWalker(n, NodeFilter.SHOW_TEXT), tops = new Set(); while (walk.nextNode()) { const at = walk.currentNode.data.indexOf("claude-"); if (at < 0) continue; const range = document.createRange(); range.setStart(walk.currentNode, at); range.setEnd(walk.currentNode, walk.currentNode.length); for (const box of range.getClientRects()) tops.add(Math.round(box.top)); } return tops.size; });
    check("1470: the model's name stays in one piece", rows === 1 && /Written by claude-haiku-5-5\.$/.test(await wide.locator(".author").textContent()), `${rows} lines`);
    await wide.context().close();
  });
  for (const width of [402, 1470]) await part(`a quick answer, ${width}`, async () => { // it arrives while the waiting page is still coming in
    const page = await open({ width, height: 830 }); await stub(page, { delay: 800 });
    await seal(page); await make(page);
    await page.evaluate(() => {
      window.log = []; const frame = (now) => { const state = document.querySelector(".stage")?.dataset.state, sheet = document.querySelector(".stage > .report"); window.log.push([state, now, sheet && getComputedStyle(sheet).transform !== "none"]); requestAnimationFrame(frame); }; requestAnimationFrame(frame);
    });
    await act(page, "send"); await on(page, REPORT); await still(page);
    const log = await page.evaluate(() => window.log), wait = log.filter(([s]) => s === "waiting"), ms = Math.round(wait.at(-1)?.[1] - wait[0]?.[1]);
    check(`${width}: a quick answer never makes the waiting page flash by`, ms >= 430, `${ms} ms`);
    check(`${width}: the report moves in from where the agent stood`, log.filter(([s, , moves]) => s === "report" && moves).length > 5);
    await page.context().close();
  });
  await part("a failed scan", async () => {
    const page = await open(), planted = structuredClone(fixture), { phone } = fixture.identity;
    await stub(page);
    planted.records[0].unit = `mg/dL call ${phone}`;
    await choose(page, "planted.json", planted); await page.waitForSelector(".file-name");
    await seal(page, "blocked"); await still(page);
    check("a failed scan: what leaked isn't on the copy page either", (await page.locator(".yours").innerHTML()).includes(phone) && !(await page.locator(".agents").innerHTML()).includes(phone) && !(await page.locator(".agents").ariaSnapshot()).includes(phone));
    await page.context().close();
  });
  await part("a stop nobody confirms", async () => {
    const page = await open(), s = await stub(page);
    await seal(page); await send(page); await on(page, REPORT);
    s.revokeUp = false;
    await act(page, "done"); await on(page, "locked"); await page.waitForSelector("[data-notice=wait]"); await sleep(200);
    check("Done without an answer: the header says that the stop isn't confirmed", await bar(page) === "Stop not confirmed", await bar(page));
    await unlock(page); await still(page);
    check("and the next copy still says that the agent may have access", await shows(page, WORDS.noAnswerToStop));
    s.revokeUp = true;
    await page.context().close();
  });
  await part("Done while a stop is still on its way", async () => {
    const page = await open(), s = await stub(page, { revokeDelay: 1200, revokeUp: false });
    await seal(page); await send(page); await on(page, REPORT);
    await act(page, "stop"); await on(page, "stopping");
    await page.locator("#back").click(); await on(page, REPORT);
    await act(page, "done"); await on(page, "locked");
    await page.waitForFunction(() => !document.querySelector("#session").textContent.includes("Stopping"));
    check("Stop, Back, Done without an answer: the header still says that the stop isn't confirmed", await bar(page) === "Stop not confirmed", await bar(page));
    s.revokeUp = true;
    await page.context().close();
  });
  await part("a tab closed while stopping", async () => {
    for (const button of ["done", "stop"]) {
      const page = await open(), s = await stub(page, { revokeDelay: 4000 });
      await seal(page); await send(page); await on(page, REPORT);
      await act(page, button);
      while (!s.asked.length) await sleep(20);
      await page.goto("about:blank"); await sleep(500);
      check(`the tab closes while ${button} is still stopping the agent: the stop is sent once more, for good`, s.asked.length === 2 && s.asked[1] === s.analyze[0].id, String(s.asked.length));
      await page.context().close();
    }
  });
  await part("a passkey that is gone", async () => {
    for (const last of ["filed", "report"]) {
      const page = await open(); await stub(page);
      await seal(page); await page.device("clearCredentials");
      await act(page, "make-copy"); await page.waitForSelector("[data-problem]"); await press(page, "Set Up Again");
      await page.waitForFunction(() => document.activeElement.dataset.action === "make-copy"); await make(page);
      if (last === "filed") { await saved(page, `Save File ${WORDS.saveFileFor}`); await on(page, "filed"); } else { await act(page, "send"); await on(page, REPORT); }
      await act(page, "done"); await sleep(400);
      check(`${last}: Done warns before the only password that still works is forgotten`, await page.locator("dialog").count() === 1 && await shows(page, "Not downloaded: recovery password."));
      await inspect(page, `password-${last}`);
      await press(page, "Keep Record");
      const password = passwordIn((await saved(page, "Get Recovery Password")).text);
      await act(page, "done"); await on(page, "locked");
      await more(page); await press(page, "Use Recovery Password"); await openTyped(page, password);
      check(`${last}: the password it offers opens the record`, true);
      await page.context().close();
    }
  });
  await part("own passphrase", async () => { // this device can confirm, but not keep a password: there is no recovery password to lose
    const page = await open({ device: "noprf" }); await stub(page);
    await act(page, "lock"); await page.waitForSelector("text=This device can't keep a password. Choose your own.");
    await sealTyped(page); await make(page); await saved(page, `Save File ${WORDS.saveFileFor}`); await on(page, "filed"); await done(page);
    await openTyped(page); check("without PRF: after Save File and Done, the patient's own passphrase opens the record", await page.locator("dialog").count() === 0);
    await page.context().close();
  });
  await part("a connection that fails at once", async () => {
    const page = await open({ init: () => { const real = XMLHttpRequest.prototype.send; XMLHttpRequest.prototype.send = function (...a) { if (window.works) return real.apply(this, a); setTimeout(() => this.dispatchEvent(new ProgressEvent("error"))); }; } }), s = await stub(page);
    await seal(page); await still(page); await send(page); await page.waitForSelector("[data-problem]"); await still(page); await sleep(200);
    const seen = await page.locator(".agents").evaluate((n) => [getComputedStyle(n).opacity, getComputedStyle(n).transform].join());
    check("a send that fails at once: the copy is on screen again", seen === "1,none" && await shows(page, "Nothing was sent.") && await bar(page) === "Nothing sent", seen);
    await page.evaluate(() => { window.works = true; }); await send(page); await on(page, REPORT);
    check("and sending works after a new check", s.analyze.length === 1);
    await page.context().close();
  });
}

const passwordIn = (text) => text.match(/([0-9A-Z]{4}-){12}[0-9A-Z]{4}/)?.[0];
const prompts = (page) => page.evaluate(() => window.prompts);
const stored = (page) => page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));

/** The document: what squares hide is gone, a locked page says nothing, and the agent's copy is the packet. */
async function documents() {
  const day = (iso) => { const [y, m, d] = iso.slice(0, 10).split("-").map(Number); return `${d} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1]} ${y}`; };
  const secrets = [...new Set([...Object.values(fixture.identity).map(String), day(fixture.identity.dateOfBirth), fixture.handle,
    ...fixture.records.flatMap((r) => [r.name, r.organization, r.author, day(r.collectedAt), r.collectedAt.slice(0, 10)])])].filter((t) => t.length > 3 && !["true", "false"].includes(t));
  /** Everything a person, a screen reader, a copy or a print could get out of the page. */
  const everything = async (page) => {
    await page.evaluate(() => navigator.clipboard.writeText(""));
    await page.evaluate(() => { getSelection().selectAllChildren(document.body); document.execCommand("copy"); getSelection().removeAllRanges(); });
    const seen = [await page.content(), await page.locator("body").innerText(), await page.locator("body").ariaSnapshot(), await page.evaluate(() => navigator.clipboard.readText())];
    await page.emulateMedia({ media: "print" });
    seen.push(await page.locator("body").innerText());
    await page.emulateMedia({ media: "screen" });
    return seen;
  };
  const found = (texts) => secrets.filter((t) => texts.some((all) => all.includes(t)));
  /** When each covered place changes, by its height on the page. */
  const watch = (page) => page.evaluate(() => {
    const places = [...document.querySelectorAll(".document .slot")].map((n) => ({ n, top: n.getBoundingClientRect().top + scrollY, was: Boolean(n.querySelector(".words").textContent) }));
    window.changes = [];
    const step = (now) => { for (const p of places) if (Boolean(p.n.querySelector(".words").textContent) !== p.was && !p.done) { p.done = true; window.changes.push([p.top, now]); } if (!window.enough) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  });
  const inOrder = async (page) => {
    const changes = await page.evaluate(() => { window.enough = true; return window.changes; });
    return changes.length > 20 && changes.every(([a, at]) => changes.every(([b, then]) => a + 60 >= b || at <= then + 1));
  };
  const labels = (page) => page.evaluate(() => { const top = document.querySelector(".document").getBoundingClientRect().top; return JSON.stringify([...document.querySelectorAll(".document :is(h2, h3, dt, thead th)")].map((n) => [n.textContent.replace(/, hidden|\d.*|Hidden/g, "").trim(), Math.round(n.getBoundingClientRect().top - top)])); });

  for (const width of [1440, 393]) {
    const page = await open({ width, height: width === 393 ? 852 : 900 });
    await inspect(page, "document-open");
    check(`${width}: an open document is readable`, found([await page.locator(".document").innerText()]).length > 10);
    const stand = await labels(page);
    await page.evaluate(() => { window.enough = false; }); await watch(page);
    await act(page, "lock");
    await page.waitForFunction(() => document.querySelectorAll(".document canvas").length > 30 && document.querySelectorAll(".words:not(:empty)").length > 10); await shot(page, "document-locking");
    await on(page, "locked");
    check(`${width}: words go from the top down`, await inOrder(page));
    const left = found(await everything(page));
    check(`${width}: nothing covered is anywhere in the page, for a reader, a screen reader, a copy or a print`, left.length === 0, left.join(", "));
    check(`${width}: labels stay where they are while the page locks`, await labels(page) === stand);
    await inspect(page, "document-locked");
    await page.reload(); await on(page, "locked");
    check(`${width}: a locked page after a reload hides everything too`, found(await everything(page)).length === 0);
    const before = await labels(page);
    await act(page, "unlock");
    await on(page, "open");
    check(`${width}: the words stand before the squares leave`, await page.evaluate(() => document.querySelectorAll(".document canvas").length > 30 && document.querySelectorAll(".words:not(:empty)").length > 30));
    await on(page, REVIEW);
    await still(page);
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished)));
    await inspect(page, "review-first");
    await back(page); await on(page, "open"); await sleep(400);
    check(`${width}: labels stay where they are while the squares lift`, await labels(page) === before);
    check(`${width}: unlocking brings back the values`, found([await page.locator(".document").innerText()]).length > 10);
    await inspect(page, "document-lifted");
    check(`${width}: no console errors`, page.problems.length === 0, page.problems.join("; "));
    await page.context().close();
  }

  { // two records, one with a single group
    const one = structuredClone(fixture);
    one.records = one.records.filter((r) => r.kind === "allergy");
    const shapes = [];
    const page = await open();
    for (const [name, vault] of [["a", fixture], ["b", one]]) {
      await page.evaluate(() => localStorage.clear());
      await choose(page, `${name}.openhealth.pqe`, new TextDecoder().decode(await sealRecord(vault, PASS)));
      await page.waitForSelector(`.file-name:text-is("${name}.openhealth.pqe")`);
      await page.waitForFunction(() => [...document.querySelectorAll(".document canvas")].every((c) => c.width !== 300));
      shapes.push(await page.evaluate(() => { const at = document.querySelector(".document"); return at.outerHTML + JSON.stringify([...at.querySelectorAll("*")].map((n) => { const r = n.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })); }));
    }
    check("a locked page looks the same for every record", shapes[0] === shapes[1] && shapes[0].length > 1000);
    await openTyped(page); await back(page); await on(page, "open"); await sleep(400);
    const text = await page.locator(".document").innerText();
    check("a group the record doesn't have says so, and never \"none\"", text.split("Not in this record").length - 1 === 5 && !/\bnone\b/i.test(text), text);
    check("places the record doesn't use stay empty, and no screen reader stops there", await page.locator(".document tbody tr[aria-hidden=true]").count() === 12);
    await inspect(page, "document-one-group");
    await page.context().close();
  }

  { // the agent's copy against the bytes that go out
    const page = await open(), s = await stub(page);
    await seal(page); await still(page);
    check("the agent's copy hides who the patient is", found([await page.locator(".agents").innerHTML()]).filter((t) => fixture.identity.fullName === t || Object.values(fixture.identity).includes(t) || t === day(fixture.identity.dateOfBirth) || / 2026$|2026-/.test(t)).length === 0);
    check("changed items are marked in place", await page.locator(".agents").innerText().then((t) => t.includes("Day 0") && t.includes("Day 96") && t.includes("drug type only")));
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished)));
    const fits = await page.evaluate(() => [...document.querySelectorAll(".document .link")].every((n) => n.getBoundingClientRect().right <= n.closest(".sheet").getBoundingClientRect().right - 16) && [...document.querySelectorAll(".document")].map((n) => n.getBoundingClientRect()).every((r) => r.width >= 440 && r.bottom <= innerHeight));
    check("at 1440 px both pages stand side by side in full", fits);
    await shot(page, "review-pair");
    check("both pages show in full, without scrolling inside", await page.evaluate(() => [...document.querySelectorAll(".sheet")].every((n) => n.scrollHeight <= n.clientHeight)));
    if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, "review-top.png") });
    const first = await page.evaluate(() => [...document.querySelectorAll(".agents tbody tr:not([aria-hidden]):has(td .line)")].map((tr) => [...tr.children].map((c) => c.textContent.replace("\u200b", ""))));
    await page.evaluate(() => { window.blocks = [...document.querySelectorAll(".agents :is(.allergies, .medications) .words")].map((n) => n.textContent); });
    for (const button of await page.locator(".agents .tail button").all()) await button.click();
    await inspect(page, "review-all-open");
    const shown = await page.evaluate(() => [...document.querySelectorAll(".agents .all-results li")].flatMap((li) => { const unit = li.querySelector("small")?.textContent ?? "", name = li.querySelector("h4").firstChild.textContent; return [...li.querySelectorAll("dl > div")].map((d) => { const [when, id] = d.querySelector("dt").textContent.split(", "); return [id, name, unit, when, d.querySelector("dd").textContent].join("|"); }); }));
    await details(page); await page.getByText("Exact Data").click();
    const head = await page.locator("main").innerText();
    await send(page); await on(page, REPORT);
    const { leaves, ...rest } = JSON.parse(s.analyze[0].bytes.toString()), canary = leaves.pop();
    const sent = leaves.map((l) => [l.id, l.name, l.unit, `Day ${l.day}`, l.value].join("|"));
    const blocks = await page.evaluate(() => window.blocks);
    check("every entry of the packet is on the agent's copy, and nothing else", shown.every((x) => sent.includes(x)) && sent.filter((x) => !shown.includes(x)).length === blocks.filter((t) => t.replace("\u200b", "")).length, `${shown.length} shown, ${sent.length} sent`);
    check("the rows shown first are entries of the packet", first.length === 15 && first.every(([name, a, b, unit]) => [a, b].every((v) => leaves.some((l) => l.name === name && l.unit === unit && String(l.value) === v))));
    check("share code, format, checksum, level and test mark are there too, and the canary only as a marker", Object.keys(rest).length === 5 && [rest.handle, rest.merkleRoot, rest.schema, `"tier": ${rest.tier}`, `"synthetic": ${rest.synthetic}`, "a secret marker that can show a leak."].every((t) => head.includes(t)) && !(await page.content()).includes(canary.value), head);
    await stopAccess(page); await on(page, "stopped"); await still(page);
    check("after stopping, the agent's copy turns pale and keeps its words: the agent may have kept them", await page.locator(".agents.pale").count() === 1 && await page.locator(".agents").innerText().then((t) => t.includes("Day 96")));
    await page.context().close();
  }

  { // the phone switch, and reduced motion
    const page = await open({ width: 393, height: 852, reducedMotion: "reduce" });
    await stub(page);
    await act(page, "lock"); await on(page, "locked");
    const from = Date.now();
    await unlock(page);
    check("reduced motion: one short cross-fade", Date.now() - from < 1500, String(Date.now() - from));
    const front = () => page.evaluate(() => [...document.querySelectorAll(".pair .document")].map((n) => { const r = n.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; }).join());
    await page.waitForFunction(() => !document.querySelector(".moving")); await sleep(200);
    const start = await front(), edge = await page.evaluate(() => document.querySelector(".yours").getBoundingClientRect().right);
    await page.getByRole("button", { name: "Your Summary" }).click(); await sleep(300);
    check("on a phone the agent's copy is in front, the other page's edge shows, and a button changes sides", start === "false,true" && edge > 4 && await front() === "true,false" && await page.getByRole("button", { name: "Your Summary" }).getAttribute("aria-pressed") === "true");
    await inspect(page, "review-your-side");
    await page.context().close();
  }

  { // nobody waits for motion
    const page = await open();
    await stub(page);
    await page.evaluate(() => { const real = Element.prototype.animate; window.moves = []; Element.prototype.animate = function (...a) { const m = real.apply(this, a); window.moves.push(m); return m; }; });
    await act(page, "lock"); await on(page, "locked"); await act(page, "unlock"); await on(page, "open");
    const from = Date.now();
    await page.keyboard.press("Shift"); await on(page, REVIEW);
    const lifted = Date.now() - from;
    await page.keyboard.press("Shift");
    check("a key finishes the lift and the glide at once", lifted < 700 && await page.evaluate(() => window.moves.length > 0 && window.moves.every((m) => m.playState !== "running")), String(lifted));
    await send(page); await on(page, REPORT); await stopAccess(page); await on(page, "stopped");
    await inspect(page, "finish-stopped");
    await page.context().close();
  }

  { // choosing what to share
    const page = await open(), s = await stub(page), box = (id) => page.locator(`[data-group=${id}]`);
    const other = structuredClone(fixture);
    other.records.push({ ...fixture.records[0], name: "Chlamydia trachomatis", value: "negative", unit: "" });
    await choose(page, "other.json", other); await page.waitForSelector(".file-name");
    await seal(page); await still(page);
    check("only Everything Else is off at first, and it names what it holds", await page.locator("[data-group]:not(:checked)").evaluateAll((all) => all.map((n) => n.dataset.group).join()) === "other" && await page.locator("label[for=share-other]").innerText().then((t) => t.includes("Everything Else") && t.includes("Chlamydia trachomatis")));
    await box("lipids").click(); await page.waitForSelector("[data-action=make-copy]:not([aria-disabled])"); await still(page);
    const copy = await page.locator(".agents").innerText();
    check("a group switched off is covered on the copy, and stays on the patient's page", !copy.includes("ApoB") && await page.locator(".agents canvas").count() > 20 && (await page.locator(".yours").innerText()).includes("ApoB"));
    check("the focus stays on the switch", await page.evaluate(() => document.activeElement.dataset.group) === "lipids");
    check("screen readers hear that it is hidden", Boolean((await page.locator(".agents").ariaSnapshot()).match(/Cholesterol and Lipids ?, hidden/)));
    await inspect(page, "review-chosen");
    // a choice while the device asks makes that approval worthless
    await page.evaluate(() => { window.hold = new Promise((r) => { window.release = r; }); });
    await act(page, "make-copy"); await page.waitForSelector("text=Confirm on This Device...");
    await box("weight").click(); await page.waitForSelector("[data-action=make-copy]:not([aria-disabled])");
    await page.evaluate(() => { window.release(); window.hold = null; }); await sleep(900);
    check("an approval never survives a change", s.analyze.length === 0 && await page.locator("[data-state=choose]").count() === 1 && await bar(page) === "Nothing sent");
    for (const id of ["glucose", "allergies", "medications"]) { await box(id).click(); await page.waitForSelector("[data-action=make-copy]:not([aria-disabled])"); }
    await box("labs").click();
    check("the last group can't be switched off", await box("labs").isChecked() && await shows(page, "Choose at least one part."));
    await inspect(page, "review-last-group");
    // the same choice as a file
    const before = (await prompts(page)).get;
    let files = 0; page.on("download", () => files++);
    await page.evaluate(() => { window.cancel = true; });
    await act(page, "make-copy"); await page.waitForSelector("text=Not confirmed. Try again."); await page.evaluate(() => { window.cancel = false; });
    check("not confirmed: no copy, no file", files === 0 && await page.locator("[data-action=save-file]").count() === 0);
    await make(page);
    const file = await saved(page, `Save File ${WORDS.saveFileFor}`), terms = Object.values(fixture.identity).filter((v) => String(v).length > 3);
    await on(page, "filed");
    check("one check covers the copy, and Save File needs no second one", (await prompts(page)).get === before + 2);
    check("the file: its name, the notice, no identity, no code, no real date", file.name === "Health-Summary-for-AI.txt" && file.text.includes(NOTICE) && file.text.split("\n").slice(0, 3).join().includes("may be left out") && ![...terms, fixture.handle].some((t) => file.text.includes(t)) && !/20\d\d-|\b20[23]\d\b/.test(file.text));
    check("the file doesn't say what this copy leaves out", !/ApoB|Weight|Penicillin|Glucose|Allerg|Medication|Vitals|trachomatis|held|hidden/i.test(file.text) && file.text.includes("hs-CRP"));
    check("after Save File: Done, one line, and no claim that anything was saved or stopped", await shows(page, "Your AI account can show who you are.") && await page.locator(".dock [data-action=done]").count() === 1 && await bar(page) === "Nothing sent" && !/\bsaved\b|anonym|stopped/i.test(await page.locator("body").innerText()) && s.analyze.length === 0);
    await inspect(page, "filed");
    await box("weight").click(); await page.waitForSelector("[data-action=make-copy]:not([aria-disabled])");
    check("a new choice takes the approved copy away", await page.locator("[data-action=save-file], [data-action=send]").count() === 0);
    await box("weight").click(); await page.waitForSelector("[data-action=make-copy]:not([aria-disabled])");
    await send(page); await on(page, REPORT);
    const { leaves } = JSON.parse(s.analyze[0].bytes.toString());
    check("the packet holds only the chosen group, and doesn't show a gap", leaves.length === 126 && leaves.every((l, i) => l.id === `L${String(i + 1).padStart(3, "0")}`) && !leaves.some((l) => ["ApoB", "Body Weight", "Penicillin", "Fasting Glucose", "Chlamydia trachomatis"].includes(l.name)), String(leaves.length));
    await stopAccess(page); await on(page, "stopped");
    check("choosing: no console errors", page.problems.length === 0, page.problems.join("; "));
    await page.context().close();
  }

  { // a touch device hands the file to the share sheet
    const page = await open({ width: 393, height: 852, hasTouch: true, isMobile: true, init: () => {
      window.shared = [];
      Object.defineProperty(navigator, "canShare", { value: () => true });
      Object.defineProperty(navigator, "share", { value: async ({ files }) => { window.active = navigator.userActivation.isActive; if (window.closes) throw new DOMException("closed", "AbortError"); window.shared.push(files[0].name); } });
    } });
    await stub(page); await seal(page); await make(page);
    await page.evaluate(() => { window.closes = true; });
    await act(page, "save-file"); await sleep(300);
    check("a closed share sheet stays on Copy Ready, without an error", await page.locator("[data-state=ready]").count() === 1 && await page.locator("[data-problem], [data-notice]").count() === 0);
    await page.evaluate(() => { window.closes = false; });
    await act(page, "save-file"); await on(page, "filed");
    check("the share sheet opens straight from the click, with the file", await page.evaluate(() => window.active && window.shared.join()) === "Health-Summary-for-AI.txt");
    await done(page);
    await page.context().close();
  }

  { // the app on an iPhone's home screen: a file goes to the share sheet, and a closed sheet saved nothing
    const page = await open({ width: 402, height: 874, hasTouch: true, isMobile: true, init: () => {
      window.shared = []; window.closes = true;
      Object.defineProperty(navigator, "standalone", { value: true });
      Object.defineProperty(navigator, "canShare", { value: () => true });
      Object.defineProperty(navigator, "share", { value: async ({ files }) => { if (window.closes) throw new DOMException("closed", "AbortError"); window.shared.push(files[0].name); } });
    } });
    await stub(page); await seal(page); await send(page); await on(page, REPORT);
    const warns = () => page.evaluate(() => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
    await act(page, "save-report"); await sleep(200);
    check("home screen: a report whose share sheet was closed still asks before leaving", await warns());
    await page.evaluate(() => { window.closes = false; }); await act(page, "save-report"); await sleep(200);
    check("home screen: a report that was handed over doesn't ask", !await warns() && (await page.evaluate(() => window.shared.splice(0).join())).startsWith("openhealth-report-"));
    await page.evaluate(() => { window.closes = true; });
    await stopAccess(page); await on(page, "stopped");
    const offer = page.locator(".recovery [data-action=save-recovery]"), heard = () => page.locator("#live").textContent();
    await offer.click(); await sleep(300);
    check("home screen: a closed share sheet doesn't count as saved, the password stays on offer", await offer.count() === 1 && !(await heard()).includes("Download started") && await page.evaluate(() => window.shared.length) === 0, await heard());
    await page.evaluate(() => { window.closes = false; });
    await offer.click(); await sleep(300);
    check("home screen: once the file is handed over, the offer goes", await offer.count() === 0 && (await heard()).includes("Download started") && /^openhealth-recovery.*\.txt$/.test(await page.evaluate(() => window.shared.join())), await page.evaluate(() => window.shared.join()));
    await page.context().close();
  }

  { // only "Everything Else": nothing is chosen at first
    const page = await open(), s = await stub(page), only = structuredClone(fixture);
    only.records = [{ ...fixture.records[0], name: "Rare Marker" }];
    await choose(page, "rare.json", only); await page.waitForSelector(".file-name");
    await seal(page); await still(page);
    check("nothing chosen: no way to make a copy", await page.locator("[data-action=make-copy]").count() === 0 && await shows(page, "Choose at least one part."));
    await inspect(page, "review-nothing-chosen");
    await page.locator("[data-group=other]").click(); await send(page); await on(page, REPORT);
    check("choosing Everything Else sends it", JSON.parse(s.analyze[0].bytes.toString()).leaves[0].name === "Rare Marker");
    await page.context().close();
  }

  for (const [width, height, deviceScaleFactor] of [[402, 874, 3], [1470, 830, 2], [1710, 981, 2], [1920, 1080, 2], [3840, 2160, 1], [7680, 4320, 1]]) { // nothing jumps
    const page = await open({ width, height, deviceScaleFactor }), wide = width > 1240;
    await stub(page, { delay: 1500 });
    const seen = [], look = async () => { await still(page); seen.push(await page.evaluate(() => ["h1", ".dock .primary"].map((q) => { const r = document.querySelector(q).getBoundingClientRect(), row = document.querySelector(".dock .two")?.getBoundingClientRect(); return [r.x, r.y, q === "h1" ? r.width : row?.width ?? r.width, r.height].map((v) => v.toFixed(1)).join(); }).join(" ") + " " + [...document.querySelectorAll(".document")].map((n) => n.offsetWidth)[0])); };
    await look(); await act(page, "lock"); await on(page, "locked"); await look();
    await act(page, "unlock"); await on(page, REVIEW); await look();
    const fits = !wide || await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight && [...document.querySelectorAll(".sheet, .beside")].every((n) => n.scrollHeight <= n.clientHeight + 1));
    const largest = await page.evaluate(() => Math.max(...[...document.querySelectorAll("canvas")].map((c) => c.width)));
    await make(page); await look(); await act(page, "send"); await on(page, "waiting");
    const title = await page.evaluate(() => { const h = document.querySelector("h1"), range = document.createRange(); range.selectNodeContents(h); const r = range.getBoundingClientRect(); return { lines: Math.round(h.offsetHeight / parseFloat(getComputedStyle(h).lineHeight)), free: document.querySelector(".report").getBoundingClientRect().left - r.right }; });
    check(`${width} x ${height}: "Waiting for Report" stands on one line`, title.lines === 1 && (!wide || title.free > 8), JSON.stringify(title));
    await on(page, REPORT); await still(page);
    const report = await page.evaluate(() => ["h1", ".dock .primary"].map((q) => { const r = document.querySelector(q).getBoundingClientRect(), row = document.querySelector(".dock .two")?.getBoundingClientRect(); return [r.x, r.y, q === "h1" ? r.width : row?.width ?? r.width, r.height].map((v) => v.toFixed(1)).join(); }).join(" "));
    await stopAccess(page); await on(page, "stopped"); await look();
    check(`${width} x ${height}: title, button and page width move 0 px between all screens`, new Set(seen).size === 1 && seen[0].startsWith(report), [...new Set([...seen, report])].join(" | "));
    check(`${width} x ${height}: the choice fits one screen, and no canvas is wider than 1920 px`, fits && largest <= 1920, String(largest));
    await page.context().close();
  }

  for (const [width, height, pins] of [[402, 700, true], [402, 874, true], [768, 1024, true], [201, 350, false], [874, 402, false]]) { // the switches stay in view while the copy moves under them
    const page = await open({ width, height }), name = `${width} x ${height}`, top = (css) => page.evaluate((q) => document.querySelector(q).getBoundingClientRect().top, css);
    await act(page, "lock"); await on(page, "locked"); await act(page, "unlock"); await on(page, REVIEW); await still(page);
    const free = await page.evaluate(() => document.querySelector(".dock").getBoundingClientRect().top - document.querySelector(".sharing").offsetHeight), before = await page.evaluate(() => document.documentElement.scrollHeight);
    const path = await page.evaluate(async () => { const all = [], n = document.querySelector(".sharing"), copy = document.querySelector(".pair"); for (let y = 0; y <= 400; y += 8) { scrollTo({ top: y, behavior: "instant" }); await new Promise(requestAnimationFrame); if (scrollY < y) break; all.push([n.getBoundingClientRect().top, copy.getBoundingClientRect().top + scrollY]); } return all; });
    const at = await top(".sharing"), smooth = path.every(([y, page], i) => !i || (path[i - 1][0] - y >= -0.5 && path[i - 1][0] - y <= 8.5 && Math.abs(page - path[0][1]) < 0.5));
    await page.evaluate(() => scrollTo({ top: 300, behavior: "instant" }));
    if (!pins) check(`${name}: on a low or zoomed screen the switches scroll away with the page`, at < 0, at);
    else {
      check(`${name}: the switches stay under the header, nothing jumps, and half of the screen is left`, at > 70 && at < 90 && smooth && free >= height / 2 && before === await page.evaluate(() => document.documentElement.scrollHeight), JSON.stringify({ at, smooth, free }));
      await page.locator("[data-group=labs]").evaluate((n) => n.focus({ preventScroll: true })); const y = await page.evaluate(() => scrollY);
      await page.keyboard.press("Shift+Tab"); await page.keyboard.press("Tab"); await sleep(300);
      check(`${name}: moving between the pinned switches by keyboard doesn't move the page`, await page.evaluate(() => document.activeElement.dataset.group === "labs") && Math.abs(await page.evaluate(() => scrollY) - y) < 1, String(await page.evaluate(() => scrollY) - y));
      await page.keyboard.press("Space"); await page.waitForSelector("[data-action=make-copy]:not([aria-disabled])"); await still(page);
      check(`${name}: a switch keeps the focus and the place`, await page.evaluate(() => document.activeElement.dataset.group === "labs" && !document.activeElement.checked) && Math.abs(await page.evaluate(() => scrollY) - y) < 1);
      const hidden = await page.evaluate(async () => { const bad = [], under = document.querySelector(".sharing").getBoundingClientRect().bottom; for (const n of document.querySelectorAll(".agents button")) { if (!n.checkVisibility()) continue; scrollTo({ top: 600, behavior: "instant" }); n.focus(); await new Promise((r) => setTimeout(r, 50)); if (n.getBoundingClientRect().top < under) bad.push(n.textContent); } return bad; });
      check(`${name}: what gets the focus is never under the switches`, !hidden.length, hidden.join());
      await inspect(page, `pinned-${width}`);
    }
    await page.context().close();
  }

  { // one record must not silently replace another
    const page = await open();
    await stub(page);
    await seal(page);
    const old = await page.evaluate(() => localStorage.getItem("openhealth-sealed"));
    await back(page); await on(page, "open"); await choose(page, "again.json", fixture); await page.waitForSelector(".file-name");
    const asked = await prompts(page);
    await act(page, "lock");
    await page.waitForSelector("text=Replace the Old Record?");
    await inspect(page, "replace-dialog");
    check("the old sealed file can be downloaded first", (await saved(page, "Download Old Locked File")).text === old);
    await press(page, "Keep Old Record");
    check("Keep Old Record changes nothing and asks the device nothing", await page.evaluate(() => localStorage.getItem("openhealth-sealed")) === old && JSON.stringify(await prompts(page)) === JSON.stringify(asked));
    await act(page, "lock"); await act(page, "confirm"); await on(page, "locked");
    check("Replace Record replaces it", await page.evaluate(() => localStorage.getItem("openhealth-sealed")) !== old);
    await page.context().close();
  }

  { // the recovery password stays on offer after sending
    const page = await open();
    await stub(page);
    await seal(page); await send(page); await on(page, REPORT); await stopAccess(page); await on(page, "stopped");
    await inspect(page, "finish-recovery");
    check("the recovery password is offered on Stopped, until it is saved", Boolean(passwordIn((await saved(page, "Get Recovery Password")).text)) && await page.locator("[data-action=save-recovery]").count() === 0);
    await page.context().close();
  }

  { // a record this browser couldn't save
    const page = await open({ init: () => { Storage.prototype.setItem = () => { throw new DOMException("full", "QuotaExceededError"); }; } });
    await act(page, "lock"); await on(page, "open");
    await choose(page, "next.json", fixture);
    await page.waitForSelector("text=Not downloaded: locked file and recovery password.");
    await inspect(page, "leave-dialog");
    await press(page, "Keep Record");
    await saved(page, "Download Locked File");
    await choose(page, "next.json", fixture); await page.waitForSelector("dialog");
    check("leaving asks until file and password are downloaded", await shows(page, "Not downloaded: recovery password."));
    await press(page, "Keep Record");
    await saved(page, "Get Recovery Password");
    await choose(page, "next.json", fixture); await on(page, "plain");
    check("then leaving doesn't ask", await page.locator("dialog").count() === 0);
    await page.context().close();
  }

  { // another record is chosen while slow work is still running
    const page = await open({ init: () => { const real = SubtleCrypto.prototype.deriveKey; SubtleCrypto.prototype.deriveKey = async function (...a) { await window.slow; return real.apply(this, a); }; } });
    const s = await stub(page);
    const hold = () => page.evaluate(() => { window.slow = new Promise((r) => { window.go = r; }); });
    await hold();
    await act(page, "lock"); await page.waitForSelector("text=Locking...");
    await choose(page, "other.json", { ...fixture, handle: "OH-SUBJ-003" }); await page.waitForSelector(".file-name:text-is('other.json')");
    await page.evaluate(() => window.go()); await sleep(1200);
    check("a seal that finishes after another record was chosen saves nothing", await page.evaluate(() => localStorage.getItem("openhealth-sealed")) === null && await page.locator("[data-state=plain]").count() === 1);
    await act(page, "lock"); await on(page, "locked");
    await more(page); await press(page, "Use Recovery Password"); await hold(); await unlockTyped(page, newPassword()); await page.waitForSelector("text=Unlocking...");
    await choose(page, "typed.json", { ...fixture, handle: "OH-SUBJ-004" }); await page.waitForSelector(".file-name:text-is('typed.json')");
    await page.evaluate(() => window.go()); await sleep(1200);
    check("the same with a typed password", await page.locator("[data-state=plain]").count() === 1 && await page.locator("[data-notice=fail]").count() === 0);
    await page.reload(); await on(page, "locked");
    await hold(); await act(page, "unlock"); await sleep(400);
    await choose(page, "third.json", fixture); await page.waitForSelector(".file-name:text-is('third.json')");
    await page.evaluate(() => window.go()); await sleep(1200);
    check("an unlock that finishes after another record was chosen opens nothing", await page.locator("[data-state=plain]").count() === 1);

    await act(page, "lock"); await act(page, "confirm"); await on(page, "locked"); await page.reload(); await on(page, "locked"); await unlock(page); await back(page); await on(page, "open");
    await more(page);
    await page.evaluate(() => { window.hold = new Promise((r) => { window.release = r; }); });
    let files = 0; page.on("download", () => files++);
    await page.evaluate(() => { document.querySelector("[data-action=save-recovery]").click(); });
    await choose(page, "next.json", fixture); await on(page, "plain");
    await page.evaluate(() => window.release()); await sleep(800);
    check("a recovery password that arrives after the record is gone isn't saved", files === 0);

    await page.evaluate(() => { window.hold = null; }); await act(page, "lock"); await act(page, "confirm"); await on(page, "locked"); await unlock(page);
    s.status = 500;
    await send(page); await on(page, "failed");
    // the new packet takes long to build, and meanwhile the patient starts over
    await page.evaluate(() => { const real = SubtleCrypto.prototype.digest; let first = true; window.slow = new Promise((r) => { window.go = r; }); SubtleCrypto.prototype.digest = async function (...a) { if (first) { first = false; window.waiting = true; await window.slow; } return real.apply(this, a); }; });
    await act(page, "try-again"); await page.waitForFunction(() => window.waiting);
    await page.evaluate(() => dispatchEvent(new PopStateEvent("popstate", { state: { step: "finish" } })));
    await on(page, "stopped"); await act(page, "done"); await on(page, "locked");
    await page.evaluate(() => window.go()); await sleep(1000);
    check("Try Again does nothing once the patient is done", await page.locator("[data-state=locked]").count() === 1 && page.problems.filter((p) => !p.includes("500")).length === 0, page.problems.join("; "));
    await page.context().close();
  }

  { // the list of stored passwords can't be read
    const page = await open();
    await act(page, "lock"); await on(page, "locked");
    await more(page);
    const password = passwordIn((await saved(page, "Get Recovery Password")).text);
    await page.evaluate(() => localStorage.setItem("openhealth-passwords", "{broken"));
    await page.reload(); await on(page, "locked");
    check("damaged passwords: words", await shows(page, "The stored password is damaged. Use your recovery password."));
    await inspect(page, "passwords-unreadable");
    await openTyped(page, password);
    check("damaged passwords: the recovery password opens the record, and the list is left alone", await page.evaluate(() => localStorage.getItem("openhealth-passwords")) === "{broken");
    await page.context().close();
  }
}

/** The device's approval before every send, and the password nobody types. */
async function approvals() {
  { // one prompt for ten clicks, and nothing leaves before it is answered
    const page = await open(), s = await stub(page);
    await inspect(page, "device-seal");
    await act(page, "lock"); await on(page, "locked");
    check("sealing asks once, and needs no passphrase", JSON.stringify(await prompts(page)) === JSON.stringify({ create: 1, get: 0 }), JSON.stringify(await prompts(page)));
    await inspect(page, "recovery-offer");
    await unlock(page);
    await still(page); await back(page); await on(page, "open"); await more(page);
    check("where the password is kept, and that the passkey may sync", await shows(page, "stored only in this browser, encrypted under your passkey. The passkey may sync"));
    check("the recovery password is offered, not shown", !passwordIn(await page.locator("body").innerText()));
    const kept = await saved(page, "Get Recovery Password"), password = passwordIn(kept.text);
    check("the saved recovery password has the label", Boolean(password) && kept.text.includes(NOTICE));
    await page.reload(); await on(page, "locked"); await more(page);
    const later = await saved(page, "Get Recovery Password");
    check("it can be saved at any time, after the device confirms", passwordIn(later.text) === password && (await prompts(page)).get === 1);
    await unlock(page); await still(page); await back(page); await more(page);
    await inspect(page, "recovery-later");
    await press(page, "Copy for AI"); await page.evaluate(() => { window.prompts.get = 0; });
    const file = await page.evaluate(() => localStorage.getItem("openhealth-sealed"));
    check("the recovery password opens the sealed file outside the app", (await openRecord(new TextEncoder().encode(file), password)).records.length === fixture.records.length);

    await page.evaluate(() => { window.hold = new Promise((r) => { window.release = r; }); }); // the patient has not answered yet
    await page.evaluate(() => { for (let i = 0; i < 10; i++) document.querySelector("[data-action=make-copy]").click(); });
    await page.waitForSelector("text=Confirm on This Device...");
    await sleep(700);
    check("ten fast clicks make one prompt", (await prompts(page)).get === 1);
    check("no packet request goes out before the approval", s.analyze.length === 0 && !page.requests.some((r) => r.url.endsWith("/analyze")) && await bar(page) === "Nothing sent");
    await inspect(page, "approving");
    await page.evaluate(() => window.release()); await on(page, "ready");
    check("the approval alone sends nothing", s.analyze.length === 0 && await bar(page) === "Nothing sent");
    await act(page, "send"); await on(page, REPORT);
    check("approved: one prompt, one request", (await prompts(page)).get === 1 && s.analyze.length === 1);

    const { credentials } = await page.device("getCredentials");
    const ids = credentials.flatMap((c) => [c.credentialId, c.credentialId.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")]);
    const out = page.requests.map((r) => `${r.url} ${JSON.stringify(r.headers)} ${r.body?.toString() ?? ""}`).join("\n");
    check("the agent gets no approval data", !ids.some((id) => out.includes(id)) && !/signature|credential|passkey|approv|webauthn/i.test(out.replaceAll(/sec-fetch-\S+/g, "")));
    check("the packet sent is the one approved", await page.evaluate(() => JSON.parse(sessionStorage.getItem("openhealth-session")).size) === s.analyze[0].bytes.length);
    await stopAccess(page); await on(page, "stopped");
    const receipt = (await receiptFile(page)).text, facts = JSON.parse(receipt);
    check("the receipt says when the packet was approved, and nothing about how", facts.packetApprovedAt <= facts.sentAt && facts.packetFingerprint === await sha256Hex(new Uint8Array(s.analyze[0].bytes)) && !/finger ?print approv|biometric|touch id|face id/i.test(receipt) && !ids.some((id) => receipt.includes(id)));

    await page.reload(); await on(page, "locked");
    await inspect(page, "device-unlock");
    await unlock(page);
    check("opening the record asks once", (await prompts(page)).get === 1);
    const all = `${await stored(page)} ${page.logs.join()} ${out} ${await page.locator("html").innerHTML()}`;
    check("no plain password in storage, logs, requests or the page", ![password, password.replaceAll("-", "")].some((p) => all.includes(p)));

    // the stored password is damaged, so the recovery password takes over
    await page.evaluate(() => { const all = JSON.parse(localStorage.getItem("openhealth-passwords")); for (const box of Object.values(all)) box.data = (box.data[0] === "A" ? "B" : "A") + box.data.slice(1); localStorage.setItem("openhealth-passwords", JSON.stringify(all)); });
    await page.reload(); await on(page, "locked");
    await act(page, "unlock");
    await page.waitForSelector("text=The stored password didn't open. Use your recovery password.");
    await inspect(page, "recovery-entry");
    await unlockTyped(page, newPassword());
    await page.waitForSelector("#passphrase[aria-invalid]");
    check("a wrong recovery password is refused", await shows(page, "That didn't open it. Check each letter."));
    await openTyped(page, password.toLowerCase().replaceAll("-", " "));
    check("the recovery password opens the record, typed by hand", true);
    check("no console errors during approvals", page.problems.length === 0, page.problems.join("; "));
    await page.context().close();
  }

  { // refused, then tampered with, then the passkey is gone
    const page = await open(), s = await stub(page);
    await seal(page);
    await page.evaluate(() => { window.cancel = true; });
    await act(page, "make-copy");
    await page.waitForSelector("text=Not confirmed. Try again.");
    check("not approved: nothing is sent, and the message has the focus", s.analyze.length === 0 && await bar(page) === "Nothing sent" && await page.evaluate(() => document.activeElement.classList.contains("notice")));
    await inspect(page, "not-approved");
    await page.evaluate(() => { window.cancel = false; });
    for (const bits of [{ isBogusSignature: true }, { isBadUV: true }, { isBadUP: true }]) {
      await page.device("setResponseOverrideBits", bits);
      await press(page, "Try Again");
      await sleep(800);
      const said = await page.locator(".beside").innerText();
      check(`a false approval is refused: ${Object.keys(bits)[0]}`, s.analyze.length === 0 && said.includes("That check failed. Try again."), said.replaceAll("\n", " "));
    }
    await page.device("setResponseOverrideBits", {});
    await page.evaluate(() => { const real = SubtleCrypto.prototype.digest; SubtleCrypto.prototype.digest = async function (...a) { SubtleCrypto.prototype.digest = real; return new ArrayBuffer(32); }; }); // the next hash is wrong
    await press(page, "Try Again"); await page.waitForSelector("text=The copy changed. Make it again.");
    check("a copy that changed is never approved", await page.locator("[data-action=send], [data-action=save-file]").count() === 0);
    await act(page, "make-copy"); await page.waitForFunction(() => !document.querySelector("[data-problem]") && document.querySelector("[data-action=make-copy]:not([aria-disabled])")); await make(page);
    check("and it can be built anew", s.analyze.length === 0);
    await press(page, "Back"); await on(page, REVIEW);
    await page.device("clearCredentials");
    await act(page, "make-copy");
    await page.waitForSelector("text=Not confirmed. Try again.");
    check("a deleted passkey sends nothing", s.analyze.length === 0);
    await press(page, "Set Up Again");
    await page.waitForFunction(() => document.activeElement.dataset.action === "make-copy");
    check("setting up again makes and sends nothing by itself", s.analyze.length === 0 && await page.locator("[data-problem]").count() === 0);
    s.status = 500;
    const before = (await prompts(page)).get;
    await send(page); await on(page, "failed");
    s.status = 200;
    await act(page, "try-again"); await on(page, REVIEW); await send(page); await on(page, REPORT);
    check("Try Again needs a new approval", (await prompts(page)).get === before + 2 && s.analyze.length === 2);
    await page.reload(); await on(page, "locked"); await act(page, "unlock");
    await page.waitForSelector("text=Not confirmed. Still locked. Try again.");
    check("a deleted passkey can't open the record, and the recovery password is offered", (await more(page), await page.getByRole("button", { name: "Use Recovery Password" }).first().isVisible()));
    await inspect(page, "unlock-refused");
    await page.context().close();
  }

  { // the system can't verify the user (the virtual device stays locked after this, so it gets a page of its own)
    const page = await open(), s = await stub(page);
    await seal(page);
    await page.device("setUserVerified", { isUserVerified: false });
    await act(page, "make-copy");
    await page.waitForSelector("text=Not confirmed. Try again.");
    check("a failed check by the device sends nothing", s.analyze.length === 0 && (await prompts(page)).get === 2);
    await page.context().close();
  }

  { // cancelled while sealing
    const page = await open();
    await page.device("setUserVerified", { isUserVerified: false });
    await act(page, "lock");
    await page.waitForSelector("text=Not confirmed. Nothing was locked. Try again.");
    check("cancelled sealing stores nothing", await page.evaluate(() => localStorage.length) === 0);
    await inspect(page, "seal-refused");
    check("one way to try again", await page.getByRole("button", { name: "Try Again" }).count() === 1);
    await press(page, "Use My Own Passphrase");
    await sealTyped(page);
    check("the patient's own passphrase still works", await page.evaluate(() => localStorage.getItem("openhealth-passwords")) === null);
    await page.context().close();
  }

  { // the device confirms the user but can't lock a password
    const page = await open({ device: "noprf" }), s = await stub(page);
    await act(page, "lock");
    await page.waitForSelector("text=This device can't keep a password. Choose your own.");
    await inspect(page, "no-prf");
    await sealTyped(page); await send(page); await on(page, REPORT);
    check("without PRF: own passphrase, and sending still asks", (await prompts(page)).get === 1 && s.analyze.length === 1);
    await page.context().close();
  }

  { // a record sealed before this change, with a typed passphrase
    const old = new TextDecoder().decode(await sealRecord(fixture, PASS));
    const page = await open({ init: (text) => { if (!localStorage.getItem("openhealth-sealed")) localStorage.setItem("openhealth-sealed", text); }, initArg: old }), s = await stub(page);
    await openTyped(page);
    check("a record sealed earlier with a passphrase still opens", true);
    await act(page, "make-copy");
    await page.waitForSelector("text=Set up Touch ID or Face ID first.");
    check("first copy: approval is set up before anything leaves", s.analyze.length === 0);
    await inspect(page, "approval-setup");
    await act(page, "set-up"); await page.waitForFunction(() => document.activeElement.dataset.action === "make-copy");
    await send(page); await on(page, REPORT);
    check("then the first send works", s.analyze.length === 1);
    await page.context().close();
  }

  { // nothing on this device can confirm the user
    const page = await open({ device: "none" }), s = await stub(page);
    await sealTyped(page);
    check("no device check: sending is blocked, with a way forward", await shows(page, "Turn on Touch ID, Face ID or a device password.") && await page.locator("[data-action=make-copy]").count() === 0 && s.analyze.length === 0);
    await inspect(page, "no-device");
    await press(page, "Open Recorded Run"); await on(page, REPORT);
    check("the saved run needs no approval", JSON.stringify(await prompts(page)) === JSON.stringify({ create: 0, get: 0 }));
    await page.context().close();
  }

  { // the old address
    const page = await open({ at: OLD_APP });
    await page.waitForURL(APP);
    check("the old address leads to localhost", true);
    await page.context().close();
    const old = new TextDecoder().decode(await sealRecord(fixture, PASS));
    const kept = await open({ at: OLD_APP, init: (text) => { if (location.hostname === "127.0.0.1") localStorage.setItem("openhealth-sealed", text); }, initArg: old });
    check("a record at the old address stays reachable", await shows(kept, "This only works at localhost. Download your record, open it there.") && kept.url() === OLD_APP);
    await inspect(kept, "old-address");
    const file = await saved(kept, "Download Locked File");
    await kept.goto(APP); await choose(kept, "record.openhealth.pqe", file.text); await kept.waitForSelector("text=Passphrase or Recovery Password");
    await openTyped(kept);
    check("and moves to localhost as a file", true);
    await kept.context().close();
  }
}

/** Opens every source and compares it with the fixture. */
async function checkSources(page) {
  const cards = page.locator(".finding"), wrong = [], dates = new Set();
  const labels = { Aug: "08", Nov: "11", Sep: "09", Oct: "10" };
  for (let i = 0; i < await cards.count(); i++) {
    const card = cards.nth(i);
    await card.locator(".finding-row").click();
    for (const record of await card.locator(".source-record").allInnerTexts()) {
      const [value, date, organization, entry] = record.split("\n").filter(Boolean);
      const source = fixture.records[Number(entry.match(/L(\d+)/)[1]) - 1];
      const [d, m, y] = date.split(" ");
      dates.add(`${y}-${labels[m]}-${d.padStart(2, "0")}`);
      if (value !== `${source.value} ${source.unit}` || organization !== source.organization || !entry.startsWith(source.name) || !source.collectedAt.startsWith(`${y}-${labels[m]}-${d.padStart(2, "0")}`)) wrong.push(record);
    }
    if (i > 0) { await page.keyboard.press("Escape"); if (await card.locator(".finding-body").isVisible()) wrong.push("Escape did not close the source"); }
  }
  const sorted = [...dates].sort();
  const span = (Date.parse(sorted.at(-1)) - Date.parse(sorted[0])) / 86_400_000;
  check("9. every finding opens the right record; dates span 96 days", await cards.count() > 0 && wrong.length === 0 && span === 96, `${wrong.join("; ")} span ${span}`);
  if (!await page.getByLabel(WORDS.sawOption).isVisible()) await details(page);
  await page.getByLabel(WORDS.sawOption).check({ force: true });
  for (const row of await page.locator(".finding-row").all()) await row.click();
  check("what the agent saw has no real dates", !/20\d\d/.test(await page.locator(".findings").innerText()) && /day 96/.test(await page.locator(".findings").innerText()));
  await page.getByLabel(/Real dates/).check({ force: true });
}

async function tabTo(page, name) {
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press("Tab");
    const at = await page.evaluate(() => {
      const n = document.activeElement, target = n.type === "file" || n.type === "radio" ? n.nextElementSibling : n;
      const style = getComputedStyle(target), r = target.getBoundingClientRect();
      const top = document.querySelector("body > header").getBoundingClientRect().bottom;
      const dock = [...document.querySelectorAll(".dock, .send")].find((d) => ["fixed", "sticky"].includes(getComputedStyle(d).position) && !d.contains(n)); const low = dock?.getBoundingClientRect().top ?? innerHeight;
      return { text: n.labels?.[0]?.textContent || n.textContent, id: n.id, ring: style.outlineStyle !== "none" && parseFloat(style.outlineWidth) >= 2, hidden: !n.closest("#session, .top, dialog, .skip") && n !== document.body && (r.bottom <= top || r.top >= Math.min(low, innerHeight)) };
    });
    if (at.id !== "" || at.text) { if (!at.ring && at.text.length < 200) layout.focus.push(`no ring on ${at.text || at.id}`); if (at.hidden) layout.focus.push(`${at.text} is covered or off screen`); }
    if (at.id === name || at.text === name || (name === "HOMA-IR" && at.text.startsWith(name))) return;
  }
  throw new Error(`Tab never reached ${name}`);
}
async function keyboardJourney(page) {
  const { keyboard } = page;
  await tabTo(page, "Lock"); await keyboard.press("Enter");
  await on(page, "locked");
  if (!await page.evaluate(() => document.activeElement.dataset.action === "unlock")) throw new Error("The focus left the main button"); await keyboard.press("Enter");
  await on(page, REVIEW);
  await tabTo(page, "Make Copy"); await keyboard.press("Enter"); await on(page, "ready");
  await keyboard.press("Enter"); await sleep(200); // on the heading: must not send
  if ((await bar(page)) !== "Nothing sent") throw new Error("Enter on the page sent the copy");
  await tabTo(page, `Send ${WORDS.receiver}`); await keyboard.press("Enter");
  await on(page, REPORT);
  await tabTo(page, "HOMA-IR"); await keyboard.press("Enter");
  if (!await page.locator(".finding-body").first().isVisible()) throw new Error("The row did not open");
  await keyboard.press("Escape");
  await tabTo(page, "Stop"); await keyboard.press("Enter");
  await on(page, "stopped");
  const file = page.waitForEvent("download");
  await tabTo(page, "Details"); await keyboard.press("Enter"); await tabTo(page, "Download Receipt"); await keyboard.press("Enter"); await file;
}

// ------------------------------------------------------------------ the journey against the real agent

async function live() {
  state = null; // the real service may need the longer wait
  await launch(AGENT_PORT);
  for (let run = 1; run <= 3; run++) {
    const page = await open(run === 2 ? { width: 393, height: 852 } : {}), started = Date.now();
    await seal(page); await send(page); await on(page, REPORT);
    const waited = ((Date.now() - started) / 1000).toFixed(0);
    const sent = page.requests.filter((r) => r.url.endsWith("/analyze"));
    const main = await page.locator("main").innerText();
    const live = page.requests.every((r) => /^(http:\/\/(localhost:5174|127\.0\.0\.1:8787)\/|blob:)/.test(r.url));
    check(`live run ${run}: report after ${waited} s, ${main.match(/Written by .*|Fixed rules.*/)?.[0]}`, sent.length === 1 && live && await page.locator(".finding").count() === 6);
    await checkSources(page);
    const id = await page.evaluate(() => JSON.parse(sessionStorage.getItem("openhealth-session")).id);
    await stopAccess(page); await on(page, "stopped");
    const receipt = JSON.parse((await receiptFile(page)).text);
    const again = await fetch(`http://127.0.0.1:${AGENT_PORT}/analyze`, { method: "POST", headers: { "Content-Type": "application/json", "X-Session-Id": id }, body: sent[0].body });
    check(`live run ${run}: receipt matches the bytes, session refused afterwards, no console errors`,
      receipt.agentReceipt.receivedSha256 === await sha256Hex(new Uint8Array(sent[0].body)) && receipt.agentReceipt.receivedBytes === receipt.bytesSent && again.status === 403 && page.problems.length === 0, `${again.status} ${page.problems.join("; ")}`);
    check(`20. live run ${run} took ${((Date.now() - started) / 1000).toFixed(0)} s, under 3:00`, Date.now() - started < 180_000);
    await page.context().close();
  }
  { // stopped while the real agent is working
    const page = await open();
    await seal(page); await send(page); await on(page, "waiting"); await sleep(1000);
    await stopAccess(page); await on(page, "stopped");
    check("live: stopped while the agent works", await page.locator(".findings").count() === 0);
    await page.context().close();
  }
}

try {
  if (only !== "live") await stubbed();
  if (!["stub", "approvals", "document", "journey", "repairs"].includes(only)) await live();
} catch (e) { check("the run finished", false, e.stack); }
await browser.close();
stubServer.close();
stubServer.closeAllConnections();
console.log(`${results.filter(Boolean).length} of ${results.length} passed`);
process.exitCode = results.every(Boolean) ? 0 : 1;
