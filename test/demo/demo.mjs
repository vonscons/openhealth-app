// Browser checks of the patient demo. It brings its own servers and a stub agent.
//   node test/demo/demo.mjs            everything, about five minutes. The stand-in for the agent takes 7 s, like the real one
//   node test/demo/demo.mjs stage      only the scenes whose name holds that word
import { readFile } from "node:fs/promises";
import axe from "axe-core";
import { readPdf } from "../../core/pdf/read.js";
import sample from "../../fixtures/OH-SUBJ-002.json" with { type: "json" };
import recorded from "../../web/vault/demo/recorded-run.json" with { type: "json" };
import { ASK, BRAND, COVER, LAST, PROOF, SAY } from "../../web/vault/demo/words.js";
import { formatDate } from "../../web/vault/airlock-view.js";
import { WORDS } from "../../web/vault/words.js";
import { agentStub, launch, route, serve } from "./setup.mjs";

const PDF = await readFile(new URL("../../fixtures/OH-SUBJ-002-lab-report.pdf", import.meta.url)), report = await readPdf(new Uint8Array(PDF)), ALL = report.rows.length;
const READ = WORDS.read(ALL, report.unread.length);
const only = process.argv[2], app = await serve();
let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `: ${detail}`}`); };

// What a visitor who already uses the app has in this browser. It only has to look real; nobody may read it.
const STORED = { "openhealth-sealed": JSON.stringify({ format: "openhealth.pqe/1", content: { data: "cmVhbA==" } }), "openhealth-device": JSON.stringify({ id: "cmVhbC1rZXk", alg: -7, publicKey: "MFkwEwYHKoZI", prf: true }), "openhealth-passwords": JSON.stringify({ "0xabc": { id: "cmVhbC1rZXk", salt: "c2FsdA==", iv: "aXY=", data: "Ym94" } }) };
const SESSION = { "openhealth-session": JSON.stringify({ state: "open", id: "aa", fingerprint: null }) };

// Everything about the person that must never stand on the page titled as the copy, as the record holds it and as the app writes it.
const PERSONAL = [...new Set([...Object.values(sample.identity), new Date(sample.identity.dateOfBirth).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }),
  sample.identity.fullName.split(" ").at(-1), ...sample.records.flatMap((r) => [r.author, r.organization])])];
/** Runs in the page. Looks at every frame and after every change in between, for as long as the page lives. */
function watchCopy(personal) {
  const seen = window.copySeen = { frames: 0, own: [], leaks: [] };
  const look = () => {
    for (const page of document.querySelectorAll(".document")) {
      const copy = page.classList.contains("agents"), found = personal.filter((value) => page.textContent.includes(value));
      if (!copy) { for (const f of found) if (!seen.own.includes(f)) seen.own.push(f); }
      else if (found.length) seen.leaks.push(`${found.join(", ")} at ${Math.round(performance.now())} ms, as ${[...page.querySelectorAll("*")].filter((n) => !n.children.length && personal.some((v) => n.textContent.includes(v))).map((n) => n.className || n.tagName).slice(0, 3).join()}`);
    }
  };
  const frame = () => { if (document.querySelector(".document.agents")?.checkVisibility()) seen.frames++; look(); requestAnimationFrame(frame); };
  new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class"] });
  requestAnimationFrame(frame);
}

async function scene(name, browserName, run, { up = true, delay = 7000, stage = false, init, passkey = false, hasPrf = true, ...rest } = {}) {
  const title = `${name}${browserName === "webkit" ? " (WebKit)" : ""}`;
  if (only && !title.includes(only)) return;
  const state = { up, delay, received: [], revoked: [] }, agent = await agentStub(state), browser = await launch(browserName, app, agent);
  try {
    const context = await browser.newContext({ viewport: { width: 1470, height: 826 }, ...rest }), home = await route(browserName, context, app, agent), page = await context.newPage();
    const problems = [], asked = [];
    page.on("console", (m) => { if (["error", "warning"].includes(m.type())) problems.push(m.text()); });
    page.on("pageerror", (e) => problems.push(e.message));
    page.on("request", (r) => asked.push({ url: r.url(), body: r.postDataBuffer()?.toString("latin1") ?? "" }));
    // Real storage first, filled from a plain file of the same origin, so no app code has run yet.
    await page.goto(`${home}icon.svg`);
    await page.evaluate(([stored, session]) => { for (const [k, v] of Object.entries(stored)) localStorage.setItem(k, v); for (const [k, v] of Object.entries(session)) sessionStorage.setItem(k, v); }, [STORED, SESSION]);
    let passkeys = null, sensor = null;
    if (passkey) {
      const cdp = await context.newCDPSession(page);
      await cdp.send("WebAuthn.enable");
      const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf } });
      const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
      await cdp.send("WebAuthn.addCredential", { authenticatorId, credential: { credentialId: Buffer.from("real-key").toString("base64"), isResidentCredential: true, rpId: "localhost", userHandle: Buffer.from("me").toString("base64"), signCount: 7, privateKey: Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64") } });
      sensor = { // the person has deleted the demo's passkey from the phone
        forgets: async () => { for (const c of await passkeys()) if (c.credentialId !== Buffer.from("real-key").toString("base64")) await cdp.send("WebAuthn.removeCredential", { authenticatorId, credentialId: c.credentialId }); },
      };
      passkeys = async () => (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials;
    }
    const before = passkeys && JSON.stringify(await passkeys());
    await context.addInitScript(() => { // counts every touch of the real storage
      window.touches = [];
      for (const kind of ["getItem", "setItem", "removeItem", "clear", "key"]) { const real = Storage.prototype[kind]; Storage.prototype[kind] = function (...given) { window.touches.push(`${kind} ${given[0]}`); return real.apply(this, given); }; }
    });
    await context.addInitScript(watchCopy, PERSONAL);
    if (init) await context.addInitScript(init);
    await page.goto(`${home}demo/${stage ? `?${stage}` : ""}`);
    const tools = {
      page, state, problems, asked, passkeys, sensor, home,
      check: (what, ok, detail) => check(`${title}: ${what}`, ok, typeof detail === "string" ? detail : JSON.stringify(detail)),
      async play() { await page.waitForSelector("[data-player=idle]"); await page.locator(".player-main").click(); },
      caption: () => page.locator(".player-words").innerText(),
      says: (words) => page.waitForFunction((w) => document.querySelector(".player-words").textContent === w, words, { timeout: 90_000 }),
      ends: async (limit = 120_000) => { const s = await page.waitForFunction(() => ["ended", "failed", "taken"].includes(document.documentElement.dataset.player) && document.documentElement.dataset.player, null, { timeout: limit }); return s.jsonValue(); },
      async untouched(extra = {}) {
        const touches = await page.evaluate(() => window.touches);
        await page.goto(`${home}icon.svg`);
        const now = await page.evaluate(() => [{ ...localStorage }, { ...sessionStorage }]), wanted = [{ ...STORED, ...extra }, SESSION], sorted = (o) => JSON.stringify(Object.entries(o).sort());
        check(`${title}: the visitor's storage is byte for byte the same`, now.every((o, i) => sorted(o) === sorted(wanted[i])), JSON.stringify(now));
        if (!stage) check(`${title}: the real storage was not even read`, !touches.length, touches.join());
        if (before) { const all = await passkeys(); check(`${title}: the visitor's passkey is the same, never used`, JSON.stringify(all.filter((c) => c.credentialId === JSON.parse(before)[0].credentialId)) === before && (stage || all.length === 1), JSON.stringify(all)); }
      },
      async copyIsClean() {
        const { frames, own, leaks } = await page.evaluate(() => window.copySeen);
        check(`${title}: the watch works: it finds the person on their own page`, own.length >= 5, own.join());
        check(`${title}: no personal detail stands on the copy in any of ${frames} frames`, frames > 100 && !leaks.length, `${leaks.length} times, first: ${leaks[0]}`);
      },
      async axe(where) { await page.evaluate(axe.source); const { violations } = await page.evaluate(() => window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] })); check(`${title}: axe finds nothing, ${where}`, !violations.length, JSON.stringify(violations.map((v) => [v.id, v.nodes[0].html.slice(0, 160)]))); },
    };
    await run(tools);
  } catch (e) { check(title, false, e.message.split("\n")[0]); }
  finally { await browser.close(); agent.close(); }
}

/** The whole play, and what it must have done. */
async function whole({ page, state, problems, asked, check, play, says, caption, ends, untouched, axe, copyIsClean }) {
  await page.locator("h1").first().waitFor(); // the app draws its first screen after its first check of the record
  await page.waitForSelector("main [data-action=open-file]");
  check("it starts before there is any record", await page.locator("main .document").count() === 0 && await page.locator("main [data-state=empty]").count() === 1);
  const cover = await page.evaluate(() => { const box = (css) => document.querySelector(css).getBoundingClientRect(), [card, who, pill] = [".cover", "main h1", ".player-main"].map(box), lines = (n) => Math.round(n.offsetHeight / parseFloat(getComputedStyle(n).lineHeight));
    return { text: document.querySelector(".cover").innerText, nameShows: who.bottom <= card.top, playUnder: pill.top >= card.bottom && pill.top - card.bottom < 60 && Math.abs(pill.left + pill.width / 2 - card.left - card.width / 2) < 2, lines: lines(document.querySelector(".cover h2")), controls: document.querySelectorAll(".cover :is(a, button, input):not(.player-bar *)").length }; });
  check("the cover says what this is, in its three lines", [BRAND, COVER.why, COVER.promise, COVER.foot].every((t) => cover.text.replace(/\s+/g, " ").includes(t)), cover);
  check("the title stays readable above the cover, and Play is the one thing to press, right under it", cover.nameShows && cover.playUnder && cover.controls === 0 && cover.lines <= 3, cover);
  await axe("before the start");
  await page.mouse.click(5, 300); // beside Play
  const loads = await page.evaluate(() => (window.sameLoad = true));
  const start = Date.now();
  await page.evaluate((all) => { window.heard = []; const node = document.querySelector(".player-words"); let was = "", since = 0; // how long each caption stands, and whether it is whole
    const tick = () => { const now = node.textContent; if (now !== was) { if (was) window.heard.push([was, performance.now() - since]); was = now; since = performance.now(); } requestAnimationFrame(tick); }; tick(); }, 0);
  await page.evaluate(() => addEventListener("change", (e) => { if (e.target.id === "file") window.given = e.target.files[0]; }, true));
  await play();
  await says(SAY.paper);
  await page.waitForTimeout(1500); // it has come in
  const paper = await page.evaluate(() => { const n = document.querySelector(".paper"), r = n.getBoundingClientRect(), over = (css) => { const o = document.querySelector(css).getBoundingClientRect(); return r.top < o.bottom && r.bottom > o.top && r.left < o.right && r.right > o.left; };
    return { text: n.textContent, inside: r.left >= 0 && r.right <= innerWidth && r.top >= 0, covers: ["main h1", ".dock button", ".player-bar"].filter(over), given: Boolean(window.given) }; });
  check("the PDF lies there first, with every line the file holds, and hides neither title nor button", [sample.identity.fullName, ...report.rows.flatMap((r) => [r.name, r.printed]), "repeat sample requested"].every((t) => paper.text.includes(t)) && paper.inside && !paper.covers.length && !paper.given, paper);
  await page.waitForSelector(".read-line");
  const given = await page.evaluate(async () => [...new Uint8Array(await window.given.arrayBuffer())]);
  check("the app's own file field got the real PDF, byte for byte", Buffer.from(given).equals(PDF), given.length);
  check("the app says how much was read", await page.locator(".read-line").innerText() === READ, await page.locator(".read-line").innerText());
  await says(SAY.stake);
  check("the paper is gone, and the values read from it stand on the page", await page.locator(".paper").count() === 0 && (await page.locator("main .document").innerText()).includes(report.rows[0].printed));
  const leaves = page.evaluate(() => new Promise((done) => { // each time a switch goes off: did its values leave in view?
    const seen = [], copy = () => document.querySelector(".document.agents"), head = (name) => [...copy().querySelectorAll("h3")].find((n) => n.textContent === name);
    addEventListener("change", (e) => { if (!e.target.matches("[role=switch]")) return; const name = e.target.labels[0].textContent.trim(), a = head(name)?.getBoundingClientRect(), s = e.target.getBoundingClientRect(), floor = document.querySelector(".player-bar").getBoundingClientRect().top, dock = document.querySelector(".dock").getBoundingClientRect(), end = dock.left < (a?.left ?? 0) + 5 && dock.width > innerWidth / 2 ? dock.top : floor;
      seen.push({ name, values: a && Math.round(a.bottom), end: Math.round(end), over: Math.round(s.bottom), ok: Boolean(a) && a.bottom + 40 < end && s.top >= 0 && s.bottom < end && (s.right < a.left || a.top > s.bottom) }); if (seen.length === 2) done(seen); }, true); }));
  check("the cover is gone when the first scene starts, without a new load", loads && await page.evaluate(() => window.sameLoad === true && !document.querySelector(".cover")));
  await page.waitForSelector(".demo-approval");
  check("the stand-in says what it is", await page.locator(".demo-approval").innerText() === "Demo approval");
  const left = await leaves;
  check("both parts leave the copy in view, under or beside their switch", left.every((l) => l.ok), left);
  await page.waitForSelector("dialog.proof", { timeout: 60_000 });
  check("the search opens while the agent works", state.received.length === 1 && await page.evaluate(() => document.querySelector("main [data-state]").dataset.state) === "waiting");
  await says(SAY.left);
  await page.waitForFunction((t) => document.querySelector(".proof-count").textContent === t, PROOF.matches(0), { timeout: 5000 });
  check("a part that was left out isn't in there", true);
  await says(SAY.gone);
  check("the search shows 0 matches", await page.locator(".proof-count").innerText() === PROOF.matches(0));
  await says(SAY.report);
  check("the report comes after the search", await page.locator("dialog").count() === 0 && await page.locator("[data-state=report]").count() === 1);
  const end = await ends(), seconds = Math.round((Date.now() - start) / 1000);
  check("it plays to the end", end === "ended", await caption());
  const heard = await page.evaluate(() => window.heard), short = heard.filter(([text, ms]) => ms < text.split(" ").length * 550);
  check("every caption stays long enough to read it twice", heard.length >= 15 && !short.length, short);
  check("one packet went to the agent, and its access was stopped", state.received.length === 1 && state.revoked.length === 1, [state.received.length, state.revoked.length]);
  const packet = Buffer.from(state.received[0] ?? []).toString();
  check("the name isn't in what the agent received", packet.length > 1000 && !packet.toLowerCase().includes("fictiva"));
  const times = packet.toLowerCase().split("glucose").length - 1, last = await page.evaluate(() => ({ title: document.querySelector(".last h2").innerText.split(/\s+/).join(" "), got: [...document.querySelectorAll(".last .got li")].map((n) => n.innerText), kept: [...document.querySelectorAll(".last .kept li")].map((n) => n.innerText), counts: [...document.querySelectorAll(".last .card-count")].map((n) => n.textContent).join(" | "), checked: document.querySelector(".last .card-check").innerText, foot: document.querySelector(".last .card-foot").innerText, fits: (({ top, bottom, left, right }) => top >= 0 && left >= 0 && right <= innerWidth && bottom <= document.querySelector(".player-bar").getBoundingClientRect().top)(document.querySelector(".last").getBoundingClientRect()), locked: document.querySelector("main .document-mark").innerText }));
  check("the last picture says what happened, over the locked summary", last.title === `${LAST.did.live} ${LAST.never}` && last.foot === LAST.foot && last.fits && last.locked.includes("Locked"), last);
  const mark = await page.evaluate(() => { const n = document.getElementById("session"), p = [...n.querySelectorAll("*")].filter((e) => e.checkVisibility() && e.offsetWidth > 1); return { text: n.innerText, whole: p.every((e) => e.scrollWidth <= e.clientWidth + 1 || getComputedStyle(e).overflowX === "visible") && n.getBoundingClientRect().right <= innerWidth }; });
  check("the mark in the header is whole and names the time", /sent \d\d:\d\d/.test(mark.text) && mark.whole, mark);
  const went = JSON.parse(packet).leaves.filter((l) => l.kind !== "session"), all = ALL, kinds = (kind) => went.filter((l) => l.kind === kind).length;
  check("the switches took both parts out of the copy", kinds("vital") === 0 && !/weight|sodium|tsh|ferritin|vitamin/i.test(packet) && went.length === 18 && times > 1);
  check("the last picture names what went and what stayed", last.got.join() === "Glucose and Insulin,Cholesterol and Lipids" && !last.got.some((t) => last.kept.includes(t)) && last.kept.join() === ["Weight", "Other Labs", ...LAST.who].join(), last);
  check("its numbers are counted in what was sent", last.counts === LAST.entries(went.length, all) && last.checked === LAST.checked(0), last);
  await axe("at the end");
  await page.getByRole("button", { name: LAST.search }).click();
  check("Search It Yourself opens the real search, with an empty field", await page.inputValue("#proof-search") === "" && await page.locator("#proof-title").innerText() === PROOF.live);
  await page.fill("#proof-search", "glucose");
  check("the same search finds what is there", await page.locator(".proof-count").innerText() === `${packet.toLowerCase().split("glucose").length - 1} matches`, await page.locator(".proof-count").innerText());
  check("the secret marker stays hidden", !(await page.locator(".proof pre").innerText()).includes(JSON.parse(packet).leaves.find((l) => l.name === "canary").value));
  check(`it takes its time, ${seconds} s`, seconds >= 55 && seconds <= 94);
  check("the cover names the right length", Math.abs(Number(COVER.foot.match(/(\d+) seconds/)[1]) - seconds) <= 8, seconds);
  check("no request carries the PDF or its unread line", asked.some((r) => r.body) && !asked.some((r) => /%PDF|repeat sample/.test(r.body)));
  await copyIsClean();
  await axe("in the search");
  check("nothing breaks the CSP or logs an error", !problems.length, problems);
  await untouched();
}

const blocked = (what) => ({
  localStorage: () => Object.defineProperty(window, "localStorage", { value: window.localStorage, configurable: false }),
  sessionStorage: () => Object.defineProperty(window, "sessionStorage", { value: window.sessionStorage, configurable: false }),
  credentials: () => Object.defineProperty(navigator, "credentials", { value: navigator.credentials, configurable: false }),
}[what]);

const scenes = [];
for (const engine of ["chromium", "webkit"]) {
  scenes.push(() => scene("whole", engine, whole, { passkey: engine === "chromium" }));
  scenes.push(() => scene("stopped halfway", engine, async ({ page, play, says, check, caption, untouched }) => {
    await play();
    await says(SAY.noName);
    await page.keyboard.press("Space");
    await page.waitForTimeout(1500);
    check("it pauses", await page.evaluate(() => document.documentElement.dataset.player) === "paused" && await caption() === SAY.noName);
    await untouched();
  }, { passkey: engine === "chromium" }));
  scenes.push(() => scene("take over", engine, async ({ page, state, play, says, check, caption, untouched }) => {
    await play();
    await page.waitForFunction(() => [...document.querySelectorAll("[data-action=unlock]")].some((b) => !b.disabled && b.getAttribute("aria-disabled") !== "true"));
    await page.locator("[data-action=unlock]").click();
    const act = async (name) => { await page.waitForFunction((n) => { const b = document.querySelector(`main [data-action="${n}"]`); return b && b.getAttribute("aria-disabled") !== "true" && !document.getElementById("main").classList.contains("moving"); }, name); await page.locator(`main [data-action="${name}"]`).first().click(); };
    await page.waitForSelector("[data-action=make-copy]");
    check("the app goes on for the person", await page.evaluate(() => document.documentElement.dataset.player) === "taken");
    check("the page still says it is the demo", await caption() === SAY.taken && (await page.evaluate(() => getComputedStyle(document.querySelector(".brand"), "::after").content)).includes("Demo"));
    await act("make-copy");
    await page.waitForSelector(".demo-approval");
    await act("send");
    await page.waitForFunction(() => document.querySelector("[data-action=stop]"));
    for (let i = 0; i < 100 && !state.received.length; i++) await page.waitForTimeout(100);
    check("sending works by hand, with the labelled stand-in", state.received.length === 1);
    await page.locator(".player-main").click();
    await page.waitForFunction(() => document.documentElement.dataset.player === "playing");
    check("Play Again starts from a clean page and plays at once, without the cover", await page.locator("main [data-action=open-file]").first().isVisible() && await page.locator(".cover").count() === 0);
    await untouched();
  }, { passkey: engine === "chromium" }));
  for (const what of ["localStorage", "sessionStorage", "credentials"]) scenes.push(() => scene(`${what} can't be replaced`, engine, async ({ page, check, asked, untouched }) => {
    await page.waitForSelector("h1");
    await page.waitForTimeout(500);
    const text = await page.locator("main").innerText();
    check("the demo stops with a clear message", text.includes("The Demo Can't Run Here") && text.includes(what), text);
    check("the app never started", await page.locator(".document, .player").count() === 0 && !asked.some(({ url }) => url.includes(":8787")));
    await untouched();
  }, { init: blocked(what) }));
}
for (const [engine, early] of [["chromium", false], ["chromium", "button"], ["webkit", "button"], ["chromium", "direct"]]) scenes.push(() => scene(`take over the paper${early ? `, before the script opens it, ${early}` : ""}`, engine, async ({ page, play, says, check }) => {
  await play();
  await (early ? page.waitForFunction(() => window.answering) : says(SAY.paper));
  if (early !== "direct") await page.getByRole("button", { name: "Take Over" }).click();
  if (early !== "direct") await page.waitForFunction(() => document.documentElement.dataset.player === "taken"); // or the first click on Open PDF does both
  if (early !== "direct") check("the paper goes, and nothing was opened", await page.locator(".paper").count() === 0 && await page.locator("main [data-state=empty]").count() === 1);
  const chooser = page.waitForEvent("filechooser", { timeout: 5000 });
  await page.locator("main [data-action=open-file]").click();
  await (await chooser).setFiles({ name: "report.pdf", mimeType: "application/pdf", buffer: PDF });
  await page.waitForSelector(".read-line");
  check("then the person's own click opens the computer's file window, and the PDF is read", await page.locator(".read-line").innerText() === READ);
}, { init: () => { const real = EventTarget.prototype.addEventListener; EventTarget.prototype.addEventListener = function (kind, ...rest) { if (kind === "click" && this.id === "file") window.answering = true; return real.call(this, kind, ...rest); }; } }));
const flip = (page, name, touch) => page.locator(".sharing label", { hasText: name }).first()[touch ? "tap" : "click"]();
const playing = (page) => page.evaluate(() => document.documentElement.dataset.player);
for (const [name, engine, when, more] of [["own choice", "chromium", "choose"], ["own choice", "webkit", "choose"], ["own choice, after the script chose", "chromium", "noName"], ["own choice, with the copy made", "chromium", "notSent"], ["own choice on a phone", "chromium", "choose", { viewport: { width: 402, height: 700 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }]]) scenes.push(() => scene(name, engine, async ({ page, state, problems, play, says, ends, caption, check, copyIsClean }) => {
  await play();
  await says(SAY[when]);
  const own = () => page.evaluate(() => [...document.querySelectorAll("main [role=switch]")].map((n) => n.checked).join());
  await flip(page, "Glucose and Insulin", more);
  check("a switch pauses the demo and says how to go on", await playing(page) === "paused" && await caption() === SAY.yours, [await playing(page), await caption()]);
  if (when !== "choose") await flip(page, "Weight", more); // first: the app keeps the last part on
  await flip(page, "Cholesterol and Lipids", more);
  const wanted = await own();
  await page.waitForTimeout(1500);
  check("it waits for the person", await playing(page) === "paused" && await own() === wanted);
  await page.locator(".player-main").click();
  await page.waitForFunction(() => document.querySelector("dialog.proof"), null, { timeout: 60_000 });
  const packet = Buffer.from(state.received[0] ?? []).toString();
  check("exactly this choice was sent", wanted === (when !== "choose" ? "false,false,true,false" : "false,false,true,true") && !/glucose|cholesterol/i.test(packet) && /weight/i.test(packet) && /ferritin/i.test(packet) === (when === "choose"), wanted);
  await says(SAY.left.replace("Weight", when !== "choose" ? "Ferritin" : "Cholesterol"));
  check("it plays to the end", await ends() === "ended", await caption());
  const last = await page.evaluate(() => ["got", "kept"].map((k) => [...document.querySelectorAll(`.last .${k} li`)].map((n) => n.innerText).join()));
  check("the last picture shows this choice", last[0] === (when !== "choose" ? "Weight" : "Weight,Other Labs") && last[1].startsWith("Glucose and Insulin,Cholesterol and Lipids"), last);
  check("no error", !problems.length, problems);
  await copyIsClean();
}, more));
scenes.push(() => scene("own choice, a click that changes nothing", "chromium", async ({ page, state, play, says, ends, caption, check }) => {
  await play();
  await says(SAY.choose);
  for (const name of ["Glucose and Insulin", "Weight", "Other Labs"]) await flip(page, name);
  await page.locator(".player-main").click();
  await says(SAY.notSent);
  await flip(page, "Cholesterol and Lipids"); // the last part stays on
  check("it pauses, and the finished copy stays", await playing(page) === "paused" && await page.locator("main [data-action=send]").count() === 1);
  await page.locator(".player-main").click();
  check("it plays to the end, and the copy goes out once", await ends() === "ended" && state.received.length === 1, await caption());
}));
scenes.push(() => scene("reduced motion", "chromium", async (t) => {
  await t.play();
  await t.page.waitForSelector(".player-ring.shown");
  t.check("no moving pointer", !await t.page.evaluate(() => document.querySelector(".player-pointer").checkVisibility()));
  t.check("it plays to the end", await t.ends() === "ended", await t.caption());
  await t.copyIsClean();
}, { reducedMotion: "reduce" }));
scenes.push(() => scene("phone", "chromium", whole, { viewport: { width: 402, height: 700 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }));
scenes.push(() => scene("agent down", "chromium", async ({ page, state, play, ends, caption, check, untouched, copyIsClean }) => {
  await play();
  await page.waitForFunction(() => /Recorded .* Not live/.test(document.querySelector("main").innerText), null, { timeout: 90_000 });
  check("the saved run shows its date", true);
  check("it plays to the end", await ends() === "ended", await caption());
  check("nothing was sent, and the end says so", state.received.length === 0 && await page.locator(".last .card-foot").innerText() === LAST.recordedOn(formatDate(recorded.recordedAt)));
  check("the last picture speaks of the recorded run", (await page.locator(".last h2").innerText()).replace(/\s+/g, " ") === `${LAST.did.recorded} ${LAST.never}`);
  await copyIsClean();
  check("the check finds no personal detail in the recorded packet either", await page.locator(".last .card-check").innerText() === LAST.checked(0) && (await page.locator(".last .kept li").allInnerTexts()).join() === ["Weight", "Other Labs", ...LAST.who].join());
  const went = recorded.packet.leaves.filter((l) => l.kind).length;
  check("the recorded run left out the same parts as the script", await page.locator(".last .card-count").innerText() === LAST.entries(went, ALL) && went === 18 && !/weight|sodium|tsh|ferritin|fictiva/i.test(JSON.stringify(recorded.packet)));
  await page.getByRole("button", { name: LAST.search }).click();
  check("and the search says that it is a recorded run", await page.locator("#proof-title").innerText() === PROOF.recorded);
  await untouched();
}, { up: false }));
scenes.push(() => scene("slow agent", "chromium", async ({ page, state, play, says, ends, caption, check }) => {
  await play();
  await says(SAY.year);
  await says(SAY.waits);
  check("one more search fills the wait, then the waiting screen shows", await page.locator("dialog").count() === 0 && await page.evaluate(() => document.querySelector("main [data-state]").dataset.state) === "waiting");
  check("it plays to the end with the saved run", await ends(170_000) === "ended", await caption());
  check("the packet was sent, stopped and searched", state.received.length === 1 && state.revoked.length === 1 && !(await page.locator(".last").innerText()).includes("Recorded"));
  check("the last picture doesn't claim that an agent read it", (await page.locator(".last h2").innerText()).replace(/\s+/g, " ") === `${LAST.did.none} ${LAST.neverSent}`);
}, { delay: 100_000 }));
for (const link of ["id", "stage"]) scenes.push(() => scene(`stage, ?${link}`, "chromium", async ({ page, passkeys, play, ends, caption, check, untouched }) => {
  await play();
  check("it waits for the real sensor and goes on", await ends() === "ended", await caption());
  check("no stand-in appears", !await page.evaluate(() => window.sawStandIn));
  const first = await passkeys();
  check("it made one passkey of its own", first.length === 2, first.length);
  await page.locator(".player-main").click();
  await page.waitForFunction(() => document.documentElement.dataset.player === "playing");
  check("a second rehearsal plays to the end", await ends() === "ended", await caption());
  check("and uses the same passkey again", (await passkeys()).length === 2, (await passkeys()).length);
  await page.goto("http://localhost:5174/icon.svg");
  const key = await page.evaluate(() => localStorage.getItem("openhealth-demo-device"));
  check("only its ID and public key are kept", Object.keys(JSON.parse(key)).sort().join() === "alg,id,prf,publicKey");
  await untouched({ "openhealth-demo-device": key });
}, { stage: link, passkey: true, init: () => new MutationObserver(() => { if (document.querySelector(".demo-approval")) window.sawStandIn = true; }).observe(document, { childList: true, subtree: true }) }));

// ------------------------------------------------------------------ opened from the home screen of an iPhone, with the real check

/** Makes Chromium look like the app window of an iPhone 16 Pro and notes every device check. `strict`: a call that isn't made by a person's own press is refused at once, as Safari once did. */
function likeAPhone(strict) {
  Object.defineProperty(navigator, "standalone", { value: true });
  Object.defineProperty(navigator, "vendor", { value: "Apple Computer, Inc." });
  const calls = window.calls = [];
  for (const kind of ["create", "get"]) {
    const real = CredentialsContainer.prototype[kind];
    CredentialsContainer.prototype[kind] = function (options) {
      const pressed = window.event?.type === "click" && window.event.isTrusted;
      calls.push({ kind, pressed, prf: Boolean(options.publicKey.extensions?.prf), at: document.querySelector("main [data-state]")?.dataset.state });
      if (strict && !pressed) return Promise.reject(new DOMException("No press", "NotAllowedError"));
      return window.says === "no" ? new Promise((_, no) => setTimeout(no, 900, new DOMException("Cancelled", "NotAllowedError"))) : real.call(this, options);
    };
  }
  new MutationObserver(() => { if (document.querySelector(".demo-approval")) window.sawStandIn = true; }).observe(document, { childList: true, subtree: true });
}
const IPHONE = { viewport: { width: 402, height: 874 }, screen: { width: 402, height: 874 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, passkey: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1" };
const strictPhone = { ...IPHONE, init: `(${likeAPhone})(true)` }, freePhone = { ...IPHONE, init: `(${likeAPhone})(false)` };
const sheetOf = (page) => page.evaluate(() => { const n = document.querySelector("dialog.ask"), r = n?.getBoundingClientRect(); return n && { title: n.querySelector("h2").textContent, text: n.querySelector("p").textContent, buttons: [...n.querySelectorAll("button:not(.player *)")].filter((b) => b.checkVisibility()).map((b) => b.textContent), inside: r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= document.querySelector(".player-bar").getBoundingClientRect().top }; });
const FACE = "Face ID", press = (page, name) => page.locator("dialog.ask").getByRole("button", { name, exact: true }).tap();
/** Presses, and waits until this very sheet is gone. The next one may follow at once. */
async function answer(page, name) { const sheet = await page.$("dialog.ask"); await press(page, name); await page.waitForFunction((n) => !n.isConnected, sheet); }
/** Plays on, and presses once each time the play waits for the person. Returns what each sheet said. */
async function answerAll(page) {
  const seen = [];
  for (;;) {
    const next = await page.waitForFunction(() => (["ended", "failed", "taken"].includes(document.documentElement.dataset.player) ? "over" : document.querySelector("dialog.ask button.primary:not([aria-disabled])") && "sheet"), null, { timeout: 120_000 });
    if (await next.jsonValue() === "over") return seen;
    seen.push(await sheetOf(page));
    await answer(page, `Use ${FACE}`);
  }
}

scenes.push(() => scene("home screen, no call without a press", "chromium", async ({ page, state, passkeys, play, says, ends, caption, check, axe, home }) => {
  await play();
  await page.waitForSelector("dialog.ask");
  const first = await sheetOf(page);
  check("a refused call waits at one button that says Face ID", first.buttons.join() === `Use ${FACE}` && first.title === ASK.title.plain && first.text === "" && first.inside, first);
  await says(FACE); // the caption says it too
  await axe("with the sheet");
  await page.evaluate(() => { window.says = "no"; }); // the person cancels
  await press(page, `Use ${FACE}`);
  await page.waitForFunction((t) => document.querySelector("dialog.ask p").textContent === t, ASK.no);
  const no = await sheetOf(page);
  check("a no is calm and leads on", no.buttons.join() === `Try Again,Play Without ${FACE}` && no.inside, no);
  await page.touchscreen.tap(200, 200); // beside the sheet
  check("a tap beside the button doesn't end the demo", await playing(page) === "playing" && await page.locator("dialog.ask").count() === 1, await playing(page));
  await page.evaluate(() => { window.says = "yes"; });
  await answer(page, "Try Again");
  const rest = await answerAll(page), calls = await page.evaluate(() => window.calls), good = calls.filter((c) => c.pressed);
  check("it plays to the end", await ends() === "ended" && state.received.length === 1, await caption());
  check("Unlock and Make Copy ask in the same way", rest.map((s) => s.title).slice(-2).join() === [ASK.title.locked, ASK.title.choose].join() && rest.every((s) => s.inside && s.buttons.join() === `Use ${FACE}`), rest);
  check("every check that counted was the person's own press, and the lock at the end needs none", good.at(-1).at === "choose" && calls.length === 2 * good.length - 1, calls);
  check("no stand-in appears", !await page.evaluate(() => window.sawStandIn));
  const before = await passkeys();
  check("it made one passkey", before.length === 2, before.length);
  await page.locator(".player-main").tap();
  await page.waitForFunction(() => document.documentElement.dataset.player === "playing");
  const again = await answerAll(page);
  check("the next run needs three presses and the same passkey", again.length === 3 && await ends() === "ended" && (await passkeys()).length === 2, again.map((s) => s.title));
  await page.goto(`${home}icon.svg`);
  await page.evaluate(() => localStorage.removeItem("openhealth-demo-device")); // as if the icon had been deleted and added again
  await page.goto(`${home}demo/`);
  await play();
  await page.waitForSelector("dialog.ask");
  await answer(page, `Use ${FACE}`);
  const after = await passkeys(), both = before.filter((b) => after.some((a) => a.credentialId === b.credentialId));
  check("a new passkey takes the place of the old one, and only of that one", after.length === 2 && both.length === 1 && both[0].credentialId === Buffer.from("real-key").toString("base64"), after.map((c) => c.userHandle));
}, strictPhone));
scenes.push(() => scene("home screen, calls go through", "chromium", async ({ page, state, play, ends, caption, check }) => {
  await play();
  check("it plays to the end with nothing to press but the system's own question", await ends() === "ended" && state.received.length === 1, await caption());
  const calls = await page.evaluate(() => window.calls);
  check("the checks are real, for Lock, Unlock and Make Copy", calls.at(0).kind === "create" && calls.map((c) => c.at).filter((at, i, all) => at !== all[i - 1]).join() === "plain,locked,choose" && !await page.evaluate(() => window.sawStandIn), calls);
}, freePhone));
scenes.push(() => scene("home screen, without Face ID after all", "chromium", async ({ page, play, check }) => {
  await play();
  await page.waitForSelector("dialog.ask");
  await page.evaluate(() => { window.says = "no"; }); // the person cancels
  await press(page, `Use ${FACE}`);
  await press(page, `Play Without ${FACE}`);
  await page.waitForSelector(".demo-approval", { timeout: 60_000 });
  check("the person's own choice starts a run that is marked", await page.locator(".demo-approval").innerText() === "Demo approval" && page.url().includes("?standin") && (await page.evaluate(() => window.calls)).length === 0, page.url());
}, strictPhone));
scenes.push(() => scene("home screen, the passkey is gone", "chromium", async ({ page, sensor, passkeys, play, ends, check, caption }) => {
  await play();
  await ends();
  await sensor.forgets();
  await page.locator(".player-main").tap();
  await page.waitForFunction(() => document.documentElement.dataset.player === "playing");
  await page.waitForSelector("dialog.ask", { timeout: 100_000 });
  const lost = await sheetOf(page);
  check("the sheet offers a new passkey", lost.buttons.includes(ASK.fresh) || lost.buttons.join() === `Use ${FACE}`, lost);
  if (!lost.buttons.includes(ASK.fresh)) { await press(page, `Use ${FACE}`); await page.waitForFunction((t) => document.querySelector("dialog.ask p").textContent === t, ASK.no, { timeout: 100_000 }); }
  await press(page, ASK.fresh);
  await page.waitForFunction(() => document.documentElement.dataset.player === "playing" && !document.querySelector("dialog.ask"));
  check("and a new run makes one and plays to the end", await ends() === "ended" && (await passkeys()).length === 2, await caption());
}, freePhone));
scenes.push(() => scene("home screen, the sheet is closed by the browser", "chromium", async ({ page, play, check, ends, caption }) => {
  await play();
  const sheet = await page.waitForSelector("dialog.ask");
  for (let i = 0; i < 6 && await sheet.evaluate((n) => n.isConnected); i++) { await page.keyboard.press("Escape"); await page.waitForTimeout(100); } // the browser tells the page a moment later; a press after that would be one on the page
  check("Escape can close it", !await sheet.evaluate((n) => n.isConnected));
  await page.waitForSelector("dialog.ask", { timeout: 30_000 }); // the app said no, and the play pressed Try Again
  check("that counts as a no, and the demo asks again", await playing(page) === "playing", await playing(page));
  await answerAll(page);
  check("and it plays to the end", await ends() === "ended", await caption());
}, strictPhone));
scenes.push(() => scene("home screen, a passkey that can't lock", "chromium", async ({ page, home, passkeys, play, ends, check, caption }) => {
  await play();
  await page.waitForSelector(".demo-approval", { timeout: 60_000 });
  check("the run goes on with the marked stand-in", page.url().includes("?standin") && await ends() === "ended", await caption());
  const made = (await passkeys()).length;
  await page.goto(`${home}demo/?id`); // the icon is opened again
  await page.waitForSelector(".cover .stand-in");
  await play();
  check("the next run starts with the stand-in and makes no other passkey", await ends() === "ended" && (await page.evaluate(() => window.calls)).length === 0 && (await passkeys()).length === made, await caption());
}, { ...freePhone, hasPrf: false }));
scenes.push(() => scene("home screen, a passkey that promises to lock and doesn't", "chromium", async ({ page, play, ends, check, caption }) => {
  await play();
  await page.waitForSelector(".demo-approval", { timeout: 60_000 });
  check("the run goes on with the marked stand-in", page.url().includes("?standin") && await ends() === "ended", await caption());
}, { ...freePhone, init: `(${likeAPhone})(false); PublicKeyCredential.prototype.getClientExtensionResults = function () { return this.response.attestationObject ? { prf: { enabled: true } } : {}; };` }));
for (const engine of ["chromium", "webkit"]) scenes.push(() => scene("home screen, no device check here", engine, async ({ page, play, check }) => {
  await page.waitForSelector(".cover");
  check("the cover says that the run uses the stand-in", (await page.locator(".cover").innerText()).replace(/\s+/g, " ").includes(COVER.standIn));
  await play();
  await page.waitForSelector(".demo-approval", { timeout: 60_000 });
  check("and each check is marked", await page.locator(".demo-approval").innerText() === "Demo approval");
}, { stage: "id", init: () => { Object.defineProperty(navigator, "standalone", { value: true }); PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = async () => false; } }));

// ------------------------------------------------------------------ the same iPhone, but a browser tab: nothing of the above may show there

/** Every caption of a run, in its order. A tab shows these, whatever the device. */
const TAB_WORDS = ["A lab report, as a PDF", "Your browser reads it", "Your summary has your name", "Your device keeps it locked", "Here your device would check you", "You choose each part", "You leave out your weight", "You leave out the other labs", "Your name is not in the copy", "Nothing is sent yet", "You press Send", "This copy was sent"];
const likeATab = `(${likeAPhone})(false); Object.defineProperty(navigator, "standalone", { value: false });`.replace('Object.defineProperty(navigator, "standalone", { value: true });', "");
const asInATab = (page) => page.evaluate(() => { const css = (q, p) => getComputedStyle(document.querySelector(q))[p], bar = document.querySelector(".player-bar").getBoundingClientRect();
  return { installed: document.documentElement.className.includes("installed"), viewport: document.querySelector("meta[name=viewport]").content, label: Math.round(parseFloat(css(".label", "height"))), wrap: css(".top .wrap", "paddingLeft"), floor: innerHeight - bar.bottom, strip: getComputedStyle(document.body, "::after").content, shield: document.querySelector(".brand svg").getAttribute("viewBox") }; });
const TAB = { installed: false, viewport: "width=device-width, initial-scale=1", label: 28, wrap: "20px", floor: 10, strip: "none", shield: "0 0 24 24" };
scenes.push(() => scene("browser tab on an iPhone", "chromium", async ({ page, play, ends, check, untouched }) => {
  const look = await asInATab(page);
  check("the page is laid out as ever, without the full screen of the phone", JSON.stringify(look) === JSON.stringify(TAB), look);
  check("the cover has its three lines and no more", !(await page.locator(".cover").innerText()).includes("not used") && await page.locator(".cover .stand-in").count() === 0);
  await page.evaluate(() => { window.heard = []; window.sheets = 0; new MutationObserver(() => { const now = document.querySelector(".player-words").textContent; if (now && window.heard.at(-1) !== now) window.heard.push(now); if (document.querySelector("dialog.ask")) window.sheets++; }).observe(document, { childList: true, subtree: true, characterData: true }); });
  await play();
  const end = await ends(), { heard, sheets, calls, stood } = await page.evaluate(() => ({ heard: window.heard, sheets: window.sheets, calls: window.calls, stood: Boolean(window.sawStandIn) }));
  check("it plays to the end with the marked stand-in, and never asks the device", end === "ended" && stood && !calls.length && !sheets, { end, stood, calls, sheets });
  check("the captions are word for word the ones it always had", JSON.stringify(heard.slice(0, TAB_WORDS.length)) === JSON.stringify(TAB_WORDS) && !heard.some((t) => /Face ID|Touch ID/.test(t)), heard);
  await untouched();
}, { ...IPHONE, init: likeATab }));
scenes.push(() => scene("browser tab on an iPhone, ?id", "chromium", async ({ page, play, ends, check, passkeys }) => {
  await page.evaluate(() => { window.sheets = 0; window.touch = false; new MutationObserver(() => { if (document.querySelector("dialog.ask")) window.sheets++; if (document.querySelector(".player-words").textContent === "Touch ID") window.touch = true; }).observe(document, { childList: true, subtree: true, characterData: true }); });
  await play();
  const end = await ends(), { sheets, touch, calls } = await page.evaluate(() => ({ sheets: window.sheets, touch: window.touch, calls: window.calls })), names = (await passkeys()).map((c) => Buffer.from(c.userHandle ?? "", "base64").toString("latin1"));
  check("the real check works as ever: its old caption, no extra sheet, and no fixed name for the passkey", end === "ended" && calls.length >= 3 && !sheets && touch && !names.some((n) => n.startsWith("openhealth-demo/")), { end, calls: calls.length, sheets, touch, names });
}, { ...IPHONE, stage: "id", init: likeATab }));

if (!only) {
  const normal = app.built["app.js"], words = ["Demo approval", "demo-approval", "openhealth-demo-device", "softwareKeys", "player-bar", "placesOf", "card-words", "page 1 of 2"];
  check("the normal bundle contains no stand-in, no player and no search", words.every((w) => app.built["demo/demo.js"].includes(w) && !normal.includes(w)), words.filter((w) => normal.includes(w)).join());
  const page = async (path) => (await readFile(new URL(`../../web/vault/${path}`, import.meta.url), "utf8")), head = (html) => html.slice(html.indexOf("<meta"), html.indexOf("<title")).replaceAll("../", "");
  const [plain, demo] = [await page("index.html"), await page("demo/index.html")], csp = (html) => html.match(/Content-Security-Policy" content="([^"]+)/)[1];
  check("the demo page has the app's own frame, head and strict CSP", /id=\\?"session\\?"/.test(app.built["demo/demo.js"]) && !demo.includes("session") && head(plain) === head(demo) && csp(plain) === csp(demo));
  check("captions are short, and the agent is never called an AI", Object.values(SAY).every((t) => t === SAY.taken || t.split(" ").length <= 8) && !/\bAI\b/.test(WORDS.receiver + Object.values(SAY).join(" ")));
  check("no word of the demo claims too much or uses a long dash", ![...Object.values(SAY), ...Object.values(COVER), ...Object.values(PROOF), JSON.stringify(ASK), JSON.stringify(LAST)].some((t) => /anonym|\bsaved\b|[\u2013\u2014]/i.test(t)));
  check("the searched name is the sample's", sample.identity.fullName.endsWith("Fictiva"));
}
const LANES = 4; // side by side, but not so many that the pages stutter
await Promise.all(Array.from({ length: LANES }, async () => { while (scenes.length) await scenes.shift()(); }));
app.close();
console.log(failed ? `${failed} failed` : "All passed");
process.exit(failed ? 1 : 0);
