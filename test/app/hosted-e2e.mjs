// Browser check of the hosted build: the real pages in dist/ with the headers of vercel.json, and two agent instances that share a store.
//   npm run test:hosted        Chromium with a virtual passkey. Uses free ports only
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit } from "playwright";
import { createHostedAgent } from "../../agent/hosted.mjs";
import { buildWeb, SITE } from "../../scripts/build-web.mjs";
import { WORDS } from "../../web/vault/words.js";
import { fakeClaude, fakeStore, fakeVercel } from "./hosted-harness.mjs";

let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `: ${detail}`}`); };
const press = (page, name) => page.getByRole("button", { name, exact: true }).first().click();
/** Waits for a screen, by its state: the headline is only wording. */
const on = (page, state) => page.waitForSelector(`.stage[data-state="${state}"]`, { timeout: 15_000 });
const act = (page, action) => page.locator(`[data-action="${action}"]`).first().click();
/** Make Copy, then Send. */
const send = async (page) => { await act(page, "make-copy"); await on(page, "ready"); await act(page, "send"); };
const body = (page) => page.locator("body").innerText();

const [store, claude, folder, browser] = await Promise.all([fakeStore(), fakeClaude(), mkdtemp(join(tmpdir(), "openhealth-e2e-")), chromium.launch()]);
process.env.ANTHROPIC_BASE_URL = claude.url;
const key = "not-a-real-key", KEY = { ANTHROPIC_API_KEY: key };

/** Opens the site for one set of settings. Packets go to one instance, everything else to another. `site`: the address the build is for, its own if not set. */
async function visit(env, { site: builtFor } = {}) {
  const out = join(folder, String(Math.random()).slice(2));
  const [first, second] = [createHostedAgent(env), createHostedAgent(env)];
  const site = await fakeVercel({ out, pick: (path) => (path === "/api/analyze" ? first : second) });
  const origin = `http://localhost:${site.port}`;
  await buildWeb({ out, env, site: builtFor ?? origin });
  const context = await browser.newContext();
  await context.addInitScript(() => { window.violations = []; document.addEventListener("securitypolicyviolation", (e) => window.violations.push(`${e.violatedDirective} ${e.blockedURI}`)); });
  const page = await context.newPage();
  const requests = [], problems = [];
  page.on("request", (r) => requests.push({ url: r.url(), method: r.method(), body: r.postDataBuffer() }));
  page.on("console", (m) => { if (["error", "warning"].includes(m.type())) problems.push(m.text()); });
  page.on("pageerror", (e) => problems.push(e.message));
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true } });
  const response = await page.goto(`${origin}/?promise=1`);
  await page.waitForSelector("h1");
  if (!builtFor) {
    await page.getByRole("button", { name: "Use Sample" }).click();
    await act(page, "lock");
    await on(page, "locked");
    await act(page, "unlock");
    await on(page, "choose");
  }
  const quiet = async (name, allowed = /^$/) => {
    const bad = [...problems.filter((p) => !allowed.test(p)), ...await page.evaluate(() => window.violations)];
    check(`${name}: no policy violation and no page error`, bad.length === 0, bad.join("; "));
    check(`${name}: every request stays on the site's own address`, requests.every((r) => new URL(r.url).origin === origin));
    await context.close();
    site.close();
  };
  return { page, cdp, authenticatorId, requests, headers: response.headers(), quiet };
}

/** The lab report on the built site, with its real headers: the worker, the lines that were not read, a refusal, and what stays. */
async function openPdf(name, engine) {
  const out = join(folder, `pdf-${name}`), agent = createHostedAgent(store.env), site = await fakeVercel({ out, pick: () => agent }), origin = `http://localhost:${site.port}`, own = await engine.launch();
  const said = (what) => `PDF, ${name}: ${what}`, pdf = await readFile(new URL("../../fixtures/OH-SUBJ-002-lab-report.pdf", import.meta.url));
  try {
    await buildWeb({ out, env: store.env, site: origin });
    const context = await own.newContext(), page = await context.newPage(), requests = [], problems = [];
    await context.addInitScript(() => { window.violations = []; document.addEventListener("securitypolicyviolation", (e) => window.violations.push(`${e.violatedDirective} ${e.blockedURI}`)); });
    context.on("request", (r) => requests.push({ url: r.url(), method: r.method(), body: r.postDataBuffer()?.toString("latin1") ?? "" }));
    page.on("console", (m) => { if (["error", "warning"].includes(m.type())) problems.push(m.text()); });
    page.on("pageerror", (e) => problems.push(e.message));
    await page.goto(origin);
    await page.waitForSelector("h1");
    const give = (file) => page.setInputFiles("#file", file), refused = async (file) => { await give(file); return page.locator("[data-notice=fail]").innerText(); };
    const other = Buffer.from(pdf.toString("latin1").replaceAll("SYNTHETIC TEST DOCUMENT", "LABORATORY TEST REPORT "), "latin1");
    check(said("a report without our mark is refused in one plain sentence"), await refused({ name: "real.pdf", mimeType: "application/pdf", buffer: other }) === "Only our sample report opens here for now.");
    check(said("nothing of it is on the page"), await page.locator(".document").count() === 0);
    const [saved] = await Promise.all([page.waitForEvent("download"), act(page, "sample-pdf")]), path = join(folder, `${name}.pdf`);
    await saved.saveAs(path);
    check(said("the sample can be downloaded"), (await readFile(path)).equals(pdf));
    await give(path);
    await on(page, "plain");
    const line = page.locator(".read-line");
    check(said("the page says how much was read"), await line.innerText() === WORDS.read(38, 1), await line.innerText());
    await line.locator("summary").click();
    check(said("the line that was not read is one press away, and not in the summary"), (await line.innerText()).includes("Page 2: Homocysteine repeat sample requested") && !/Homocysteine/.test(await page.locator(".document").innerText()));
    check(said("the values stand on the page"), /Fasting Glucose\s+104\s+92/.test(await page.locator(".document").innerText()));
    check(said("nothing is stored before Lock"), await page.evaluate(() => localStorage.length) === 0);
    for (const id of ["#passphrase", "#repeat"]) await page.fill(id, "a long passphrase here");
    await act(page, "lock");
    await on(page, "locked");
    const kept = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
    check(said("only the locked record is kept: no PDF, no value, no unread line"), /openhealth-sealed/.test(kept) && !/%PDF|JVBERi|Glucose|Fictiva|Homocysteine/.test(kept) && !/Homocysteine|Glucose 1/.test(await body(page)));
    await page.fill("#passphrase", "a long passphrase here");
    await act(page, "unlock");
    await on(page, "choose");
    check(said("unlocked, the same record can be chosen from"), await page.locator("main [role=switch]").count() === 4);
    check(said("the worker came from the site, and no request carried the PDF"), requests.some((r) => r.url === `${origin}/dist/reader.js`) && requests.every((r) => new URL(r.url).origin === origin || r.url.startsWith("blob:")) && !requests.some((r) => /%PDF|Homocysteine/.test(r.body)), requests.map((r) => r.url).join());
    const bad = [...problems, ...await page.evaluate(() => window.violations)];
    check(said("no policy violation and no page error"), !bad.length, bad.join("; "));
  } catch (e) { check(said("runs through"), false, e.message.split("\n")[0]); }
  finally { await own.close(); site.close(); }
}

try {
  { // no key: fixed rules
    const { page, requests, headers, quiet } = await visit(store.env);
    check("the page arrives with its security headers", /frame-ancestors 'none'/.test(headers["content-security-policy"]) && /max-age/.test(headers["strict-transport-security"]) && headers["x-content-type-options"] === "nosniff" && headers["referrer-policy"] === "no-referrer");
    await page.locator("main summary", { hasText: /^Details$/ }).click();
    check("no key: Details speak of our server, not of this computer, a model or a deposit", /our server/.test(await body(page)) && !/this computer|online model|xDAI|deposit|signing page/i.test(await body(page)));
    await send(page);
    await on(page, "report");
    check("no key: fixed rules wrote the report", /Fixed rules wrote this/.test(await body(page)) && !/online model/.test(await body(page)) && claude.state.calls.length === 0);
    const { method, body: sent } = requests.find((r) => r.url.endsWith("/api/analyze"));
    check("the packet went to the site's own agent", method === "POST" && sent.length > 10_000);
    await quiet("no key");
  }
  { // a key, and Stop while the other instance is still working
    claude.state.delay = 8_000;
    const { page, quiet } = await visit({ ...store.env, ...KEY });
    await send(page);
    await on(page, "waiting");
    while (!claude.state.calls.length) await page.waitForTimeout(20);
    await act(page, "stop");
    await act(page, "confirm");
    await on(page, "stopped");
    while (!claude.state.hungUp) await page.waitForTimeout(20);
    check("Stop is confirmed, and the question to the model is cancelled", true);
    claude.state.delay = 0;
    await quiet("stop");
  }
  { // a key: Claude writes
    const { page, quiet } = await visit({ ...store.env, ...KEY });
    await send(page);
    await on(page, "report");
    await page.waitForSelector(".finding");
    check("with a key the report names the model", /Written by claude-haiku-5-5/.test(await body(page)));
    await quiet("key");
  }
  { // no store: nothing may leave
    const { page, requests, quiet } = await visit(KEY);
    await send(page);
    await page.waitForSelector("[data-problem]");
    check("no store: the packet is never sent", !requests.some((r) => r.url.endsWith("/api/analyze")));
    await quiet("no store", /status of 503/);
  }
  { // the demo, with the site's own headers and agent
    const { page, authenticatorId, cdp, requests, quiet } = await visit(store.env);
    const stored = () => page.evaluate(() => JSON.stringify(Object.entries(localStorage).sort())), keys = async () => (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials.length;
    await page.evaluate(() => { onbeforeunload = null; });
    page.on("dialog", (dialog) => dialog.accept());
    await page.goto(new URL("/icon.svg", page.url()).href);
    const before = [await stored(), await keys()], sent = requests.filter((r) => r.url.endsWith("/api/analyze")).length;
    await page.goto(new URL("/demo", page.url()).href); // without the last slash, as people type it
    await page.waitForSelector("[data-player=idle]");
    await page.locator(".player-main").click();
    const end = await (await page.waitForFunction(() => ["ended", "failed"].includes(document.documentElement.dataset.player) && document.documentElement.dataset.player, null, { timeout: 150_000 })).jsonValue();
    check("the demo plays to the end on the site", end === "ended", await page.locator(".player-words").innerText());
    check("the demo sends one packet to the site's own agent, without the name", requests.filter((r) => r.url.endsWith("/api/analyze")).length === sent + 1 && /: 0\.$/.test(await page.locator(".last .card-check").innerText()) && await page.locator(".last .kept li").count() === 4 && /18 of 38/.test(await page.locator(".last").innerText()));
    const violations = await page.evaluate(() => window.violations);
    check("the demo breaks no policy", !violations.length, violations.join());
    await page.goto(new URL("/icon.svg", page.url()).href);
    check("the demo leaves the visitor's record and passkey alone", await stored() === before[0] && before[0].length > 100 && await keys() === before[1]);
    await page.goto(new URL("/", page.url()).href);
    await quiet("demo");
  }
  for (const [name, engine] of [["chromium", chromium], ["webkit", webkit]]) await openPdf(name, engine);
  { // a preview, or any other address
    const { page, cdp, authenticatorId, quiet } = await visit(store.env, { site: SITE });
    check("another address: the page names the real one", await page.locator(`main a[href="${SITE}"]`).innerText() === `Open ${new URL(SITE).host}`);
    const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
    check("another address: no button, no passkey, nothing stored", await page.locator("button").count() === 0 && credentials.length === 0 && await page.evaluate(() => localStorage.length) === 0);
    await page.screenshot({ path: process.env.SHOT ?? join(folder, "other.png") });
    await quiet("another address");
  }
} finally {
  await browser.close();
  store.close(); claude.close();
  await rm(folder, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : "All passed");
process.exitCode = failed ? 1 : 0;
