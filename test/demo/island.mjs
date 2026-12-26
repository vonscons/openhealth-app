// Opened from the home screen of an iPhone 16 Pro: is every word and button clear of the camera island, the clock and the home bar?
//   node test/demo/island.mjs              the demo and the app, upright and sideways. About four minutes
//   node test/demo/island.mjs sideways     only the runs whose name holds that word
//   SHOTS=folder node test/demo/island.mjs also saves each screen with the island drawn on it
// A browser on a computer has no such areas, so the measures of the phone go into the four --inset variables of style.css.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { agentStub, launch, route, serve } from "./setup.mjs";

const HOLDS = { // points, iPhone 16 Pro
  upright: { width: 402, height: 874, top: 62, right: 0, bottom: 34, left: 0, island: [138.5, 14, 125, 37], bar: [129, 861, 144, 5] },
  sideways: { width: 874, height: 402, top: 0, right: 62, bottom: 21, left: 62, island: [14, 138.5, 37, 125], bar: [312, 389, 250, 5] },
};
const AGENT = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
const only = process.argv[2], shots = process.env.SHOTS, app = await serve();
let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`); };

/** Runs in the page before anything else: an app window on an iPhone, its measures, and the eyes of this test. */
function phone({ top, right, bottom, left, says }) {
  Object.defineProperty(navigator, "standalone", { value: true });
  Object.defineProperty(navigator, "vendor", { value: "Apple Computer, Inc." });
  window.says = says; // "strict": a device check that no person pressed for is refused. "no": the person cancels
  for (const kind of ["create", "get"]) {
    const real = CredentialsContainer.prototype[kind];
    CredentialsContainer.prototype[kind] = function (options) {
      const refuse = (ms) => new Promise((_, no) => setTimeout(no, ms, new DOMException("No", "NotAllowedError")));
      if (window.says && !(window.event?.type === "click" && window.event.isTrusted)) return refuse(0);
      return window.says === "no" ? refuse(900) : real.call(this, options);
    };
  }
  const inset = { top, right, bottom, left };
  const measure = () => { if (!document.documentElement) return false; for (const [side, px] of Object.entries(inset)) document.documentElement.style.setProperty(`--inset-${side}`, `${px}px`); return true; };
  if (!measure()) new MutationObserver((_, watch) => { if (measure()) watch.disconnect(); }).observe(document, { childList: true });

  const zones = () => [["top", 0, 0, innerWidth, top], ["bottom", 0, innerHeight - bottom, innerWidth, innerHeight], ["left", 0, 0, left, innerHeight], ["right", innerWidth - right, 0, innerWidth, innerHeight]].filter(([, x1, y1, x2, y2]) => x2 > x1 && y2 > y1);
  const solid = (node) => { const c = getComputedStyle(node).backgroundColor, a = /^rgba\(.*, ([\d.]+)\)$/.exec(c); return !a || Number(a[1]) > 0.95; };
  /** Whether `node` is what a person sees at this point: nothing solid lies over it. */
  const seen = (node, x, y) => {
    const was = node.style.pointerEvents;
    node.style.pointerEvents = "auto"; // else a node that lets presses through can't be found
    const hits = document.elementsFromPoint(x, y);
    node.style.pointerEvents = was;
    for (const hit of hits) { if (hit === node || node.contains(hit)) return true; if (solid(hit)) return false; }
    return false;
  };
  /** The part of a box that its scrolling or clipping parents let through. */
  const cut = (box, node) => {
    let [x1, y1, x2, y2] = [box.left, box.top, box.right, box.bottom];
    for (let n = node; n && n !== document.body; n = n.parentElement) {
      const style = getComputedStyle(n);
      if (style.overflowX !== "visible" || style.overflowY !== "visible") { const r = n.getBoundingClientRect(); x1 = Math.max(x1, r.left); y1 = Math.max(y1, r.top); x2 = Math.min(x2, r.right); y2 = Math.min(y2, r.bottom); }
      if (style.position === "fixed") break;
    }
    return [x1, y1, x2, y2];
  };
  const shown = (node) => node.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  /** Every line of text, every control and every drawing, with its boxes. */
  function* things() {
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const node = texts.currentNode, parent = node.parentElement;
      if (!node.data.trim() || !shown(parent)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const box of range.getClientRects()) yield [parent, box, node];
    }
    for (const node of document.querySelectorAll("button, a[href], input, summary, [role=switch], svg, canvas, mark")) if (shown(node)) yield [node, node.getBoundingClientRect(), node];
  }
  const nameOf = (node) => `${node.tagName.toLowerCase()}.${node.getAttribute("class") ?? ""} "${(node.textContent || node.getAttribute("aria-label") || "").trim().slice(0, 40)}"`;
  const BLANK = ".player-pointer, .player-ripple, .player-ring, .paper > svg"; // the finger of the demo, and the blank sheet of the lab report. Its words are looked at one by one

  /** What stands in a place that the phone keeps for itself. */
  window.intruders = () => {
    const found = [];
    for (const [node, box] of things()) {
      for (const [zone, zx1, zy1, zx2, zy2] of zones()) {
        if (box.right <= zx1 + 0.5 || box.left >= zx2 - 0.5 || box.bottom <= zy1 + 0.5 || box.top >= zy2 - 0.5 || node.matches(BLANK) || node.closest(".player-pointer")) continue;
        const [bx1, by1, bx2, by2] = cut(box, node.parentElement), [x1, y1, x2, y2] = [Math.max(bx1, zx1), Math.max(by1, zy1), Math.min(bx2, zx2), Math.min(by2, zy2)];
        if (x2 - x1 <= 1 || y2 - y1 <= 1) continue;
        const inside = [0.1, 0.5, 0.9].flatMap((i) => [0.1, 0.5, 0.9].map((j) => [x1 + (x2 - x1) * i, y1 + (y2 - y1) * j]));
        if (inside.some(([x, y]) => seen(node, x, y))) found.push(`${zone}: ${nameOf(node)} at ${[box.left, box.top, box.right, box.bottom].map(Math.round)}`);
      }
    }
    return found;
  };
  /** The colours that fill the kept places, and the points that nothing fills. Behind an open sheet the page can't be asked, and it was asked before. */
  window.fills = () => {
    const out = {};
    if (document.querySelector("dialog[open]")) return out;
    for (const [zone, x1, y1, x2, y2] of zones()) {
      const colours = new Set();
      for (let x = x1 + 1; x < x2; x += 20) for (let y = y1 + 1; y < y2; y += 20) { const hit = document.elementsFromPoint(x, y).find(solid); colours.add(hit ? getComputedStyle(hit).backgroundColor : "nothing"); }
      out[zone] = [...colours];
    }
    return out;
  };
  /** Whether the open sheet lies in the clear, and above the controls of the demo. */
  window.sheetOut = () => {
    const sheet = [...document.querySelectorAll("dialog[open]")].at(-1), r = sheet?.getBoundingClientRect(), bar = document.querySelector(".player-bar")?.getBoundingClientRect();
    return r && !(r.top >= top && r.left >= left && r.right <= innerWidth - right && r.bottom <= (bar?.top ?? innerHeight - bottom)) ? [`${nameOf(sheet)} at ${[r.left, r.top, r.right, r.bottom].map(Math.round)}, controls from ${Math.round(bar?.top ?? 0)}`] : [];
  };
  /** Scrolls through the page, or the open sheet, and gives back every line of text that never came into view, and all that got into a kept place on the way. */
  window.sweep = async () => {
    const sheet = [...document.querySelectorAll("dialog[open]")].at(-1), root = sheet ?? document.querySelector("main"), scroller = sheet ?? document.scrollingElement, was = scroller.scrollTop, bad = new Set(), left = new Map();
    const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const own = (node) => { for (let n = node; n && n !== root; n = n.parentElement) { const s = getComputedStyle(n); if (/auto|scroll/.test(s.overflowY + s.overflowX) && (n.scrollHeight > n.clientHeight + 1 || n.scrollWidth > n.clientWidth + 1)) return n; } return null; };
    for (const [node, box, key] of things()) if (root.contains(node) && !node.closest(".hidden, .full, .player, [inert], .tint, .over") && box.width > 1 && box.height > 1) { const by = own(node.parentElement); if (!by || by.matches(".pair")) left.set(key, node); }
    const look = () => {
      for (const text of window.intruders()) bad.add(text);
      for (const [node, box, key] of things()) {
        if (!left.has(key)) continue;
        const x = (box.left + box.right) / 2, y = (box.top + box.bottom) / 2, clear = zones().every(([, x1, y1, x2, y2]) => x <= x1 || x >= x2 || y <= y1 || y >= y2);
        if (x > 0 && y > 0 && x < innerWidth && y < innerHeight && clear && (seen(node, x, y) || node.matches("input"))) left.delete(key);
      }
    };
    const pairs = [...document.querySelectorAll(".pair")], places = pairs.map((p) => p.scrollLeft);
    for (const side of pairs.length ? [0, 1e5] : [0]) {
      for (const p of pairs) { p.style.scrollSnapType = "none"; p.scrollLeft = side; }
      for (let y = 0, end = false; !end; y += 40) { scroller.scrollTo({ top: y, behavior: "instant" }); await frame(); end = scroller.scrollTop + 1 < y || scroller.scrollHeight <= scroller.clientHeight + 1; look(); }
    }
    pairs.forEach((p, i) => { p.style.scrollSnapType = ""; p.scrollLeft = places[i]; });
    scroller.scrollTo({ top: was, behavior: "instant" });
    await frame();
    return { bad: [...bad], hidden: [...left].filter(([key]) => key.isConnected).map(([, node]) => nameOf(node)), wide: Math.max(document.documentElement.scrollWidth - innerWidth, 0) };
  };
}

const artist = shots && await chromium.launch();
if (shots) await mkdir(shots, { recursive: true });
/** Saves the screen as the phone shows it: with the island, the clock and the home bar on top. */
async function shoot(page, hold, name) {
  if (!shots) return;
  const { width, height, island, bar } = hold, picture = (await page.screenshot({ scale: "device", style: "" })).toString("base64"), box = ([x, y, w, h], colour) => `<div style="position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;border-radius:99px;background:${colour}"></div>`;
  const over = await artist.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
  const clock = hold === HOLDS.upright ? `<b style="position:absolute;left:52px;top:22px;font:600 17px system-ui;color:#fff">9:41</b>` : "";
  await over.setContent(`<body style="margin:0"><img src="data:image/png;base64,${picture}" style="display:block;width:${width}px;height:${height}px">${box(island, "#000")}${box(bar, "#777")}${clock}`);
  await over.screenshot({ path: join(shots, `${name.replaceAll(/[^\w]+/g, "-")}.png`) });
  await over.close();
}

/** Opens one page as the app on the phone. */
async function visit(engine, hold, path, says, run) {
  const { width, height, top, right, bottom, left } = hold, how = hold === HOLDS.upright ? "upright" : "sideways", title = `${path ? "demo" : "app"}, ${how}${engine === "webkit" ? " (WebKit)" : ""}`;
  if (only && !title.includes(only)) return;
  const state = { up: true, delay: 9000, received: [], revoked: [] }, agent = await agentStub(state), browser = await launch(engine, app, agent), screens = new Map(), colours = {}, problems = [];
  try {
    const context = await browser.newContext({ viewport: { width, height }, screen: { width, height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: AGENT }), home = await route(engine, context, app, agent), page = await context.newPage();
    page.on("pageerror", (e) => problems.push(e.message));
    if (engine === "chromium") {
      const cdp = await context.newCDPSession(page);
      await cdp.send("WebAuthn.enable");
      await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true } });
    }
    await context.addInitScript(phone, { top, right, bottom, left, says });
    await page.goto(`${home}${path}`);
    /** One screen: the kept places as it stands, then all of it by scrolling. */
    const screen = async (name) => {
      await page.waitForTimeout(700); // what comes in has come in
      const still = await page.evaluate(() => ({ bad: window.intruders(), fills: window.fills(), out: window.sheetOut() }));
      await shoot(page, hold, `${title} ${screens.size + 1} ${name}`);
      const swept = await page.evaluate(() => window.sweep());
      for (const [zone, list] of Object.entries(still.fills)) (colours[zone] ??= new Set(), list.forEach((c) => colours[zone].add(c)));
      screens.set(name, { bad: [...new Set([...still.bad, ...swept.bad])], hidden: swept.hidden, wide: swept.wide, out: still.out });
    };
    const extra = await run({ page, state, screen });
    const all = [...screens], wrong = (key) => all.filter(([, s]) => (Array.isArray(s[key]) ? s[key].length : s[key])).map(([name, s]) => [name, Array.isArray(s[key]) ? s[key].slice(0, 3) : s[key]]);
    check(`${title}: no word and no button in a place the phone keeps, on ${all.length} screens, scrolled from top to bottom`, all.length && !wrong("bad").length, wrong("bad"));
    check(`${title}: scrolling brings every line into the clear`, !wrong("hidden").length, wrong("hidden"));
    check(`${title}: every sheet lies in the clear${path ? ", above the controls" : ""}`, !wrong("out").length, wrong("out"));
    check(`${title}: nothing is wider than the screen`, !wrong("wide").length, wrong("wide"));
    check(`${title}: the kept places are filled${top ? ", the one behind the clock with the dark bar" : ""}`, Object.keys(colours).length > 0 && Object.values(colours).every((c) => c.size && !c.has("nothing")) && (!top || [...colours.top].join() === "rgb(15, 30, 36)"), Object.fromEntries(Object.entries(colours).map(([k, v]) => [k, [...v]])));
    for (const [what, ok, detail] of extra ?? []) check(`${title}: ${what}`, ok, detail);
    check(`${title}: no page error`, !problems.length, problems.join());
    console.log(`      ${title}: ${all.map(([name]) => name).join(", ")}`);
  } catch (e) { check(title, false, `${e.message.split("\n")[0]}, after ${[...screens.keys()].join(", ")}`); }
  finally { await browser.close(); agent.close(); }
}

/** The demo plays by itself. It is watched all the time, and each new screen is paused once and swept. */
const demo = async ({ page, screen }) => {
  await page.waitForSelector("[data-player=idle]");
  await screen("cover");
  await page.evaluate(() => { window.watched = { looks: 0, bad: new Set() }; setInterval(() => { window.watched.looks++; const at = `${document.querySelector("main [data-state]")?.dataset.state}, ${document.querySelector(".player-words")?.textContent}`; for (const text of window.intruders()) window.watched.bad.add(`${at}: ${text}`); }, 100); });
  await page.locator(".player-main").tap();
  const done = new Set();
  let refused = false;
  for (;;) {
    const now = await page.evaluate(() => ({ player: document.documentElement.dataset.player, sheet: document.querySelector("dialog[open]")?.className.split(" ").pop() ?? null, state: document.querySelector("main [data-state]")?.dataset.state, stand: Boolean(document.querySelector(".demo-approval")), busy: Boolean(document.querySelector("dialog.ask [aria-disabled]")), moving: Boolean(document.querySelector("main.moving, .paper")) }));
    if (["ended", "failed", "taken"].includes(now.player)) break;
    if (now.sheet === "ask" && !now.busy) { // the device check waits for a press
      const name = `Face ID, ${now.state}`;
      if (!done.has(name)) { done.add(name); await screen(name); }
      if (!refused) { // the longest form of the sheet: after a no
        refused = true;
        await page.evaluate(() => { window.says = "no"; });
        await page.locator("dialog.ask .primary").tap();
        await page.waitForFunction(() => document.querySelector("dialog.ask .ask-ways:not([hidden])"));
        await screen("Face ID, not confirmed");
        await page.evaluate(() => { window.says = "strict"; });
      }
      const sheet = await page.$("dialog.ask");
      await page.locator("dialog.ask .primary").tap();
      await page.waitForFunction((n) => !n.isConnected, sheet);
      continue;
    }
    const name = now.stand ? "Demo approval" : now.sheet ?? now.state;
    if (name && !["ask", "cover", "last"].includes(now.sheet) && name !== "open" && (now.stand || !now.moving) && !done.has(name) && now.player === "playing") {
      done.add(name);
      if (now.stand) await page.waitForTimeout(100); // it is gone too soon for a pause. The watch sees it
      else { await page.waitForTimeout(500); await page.locator(".player-main").tap(); await screen(name); await page.locator(".player-main").tap(); }
    }
    await page.waitForTimeout(60);
  }
  await screen("last picture");
  const { looks, bad, player } = await page.evaluate(() => ({ looks: window.watched.looks, bad: [...window.watched.bad], player: document.documentElement.dataset.player }));
  await page.getByRole("button", { name: "Search What Was Sent" }).or(page.locator(".last .card-actions button").first()).first().tap();
  await screen("search, from the last picture");
  return [["it played to the end", player === "ended", player], [`nothing got into a kept place while it moved, in ${looks} looks`, looks > 100 && !bad.length, bad.slice(0, 6)]];
};

/** The app itself, through every screen, by a person's own presses. */
const own = async ({ page, state, screen }) => {
  const act = (action) => page.locator(`[data-action="${action}"]:visible`).last().tap(), on = (name) => page.waitForSelector(`.stage[data-state="${name}"]:not(:has(.moving))`, { timeout: 20_000 });
  const openAll = async () => { for (const node of await page.locator("main summary:visible").all()) await node.tap(); for (const node of await page.locator("main summary:visible").all()) if (!await node.evaluate((n) => n.parentElement.open)) await node.tap(); };
  await on("empty");
  await screen("first");
  await page.setInputFiles("#file", new URL("../../fixtures/OH-SUBJ-002-lab-report.pdf", import.meta.url).pathname);
  await on("plain");
  await screen("PDF read");
  await openAll();
  await screen("PDF read, all open");
  await act("lock");
  await on("locked");
  await screen("locked");
  await page.getByRole("button", { name: "Delete Locked Record" }).tap();
  await screen("question before deleting");
  await act("keep");
  await act("unlock");
  await on("choose");
  await screen("choose");
  await act("make-copy");
  await on("ready");
  await openAll();
  await screen("ready, all open");
  await act("send");
  await on("waiting");
  await screen("waiting");
  await act("stop");
  await screen("question before stopping");
  await act("keep");
  await on("report");
  for (const row of await page.locator(".finding-row").all()) await row.tap();
  await openAll();
  await screen("report, all open");
  await act("stop");
  await on("stopped");
  await openAll();
  await screen("stopped, all open");
  await page.setInputFiles("#file", []).catch(() => {});
  await act("done");
  await on("locked");
  await act("unlock");
  await on("choose");
  state.up = false;
  await act("make-copy");
  await on("ready");
  await act("send");
  await page.waitForSelector("[data-problem]");
  await screen("agent away");
};

const runs = [];
for (const hold of Object.values(HOLDS)) runs.push(["chromium", hold, "demo/?id", "strict", demo], ["webkit", hold, "demo/?id", undefined, demo], ["chromium", hold, "", undefined, own]);
runs.push(["webkit", HOLDS.upright, "", undefined, async ({ page, screen }) => { await page.waitForSelector("[data-state=empty]"); await screen("first"); }]);
await Promise.all(Array.from({ length: 3 }, async () => { while (runs.length) await visit(...runs.shift()); }));
await artist?.close();
app.close();
console.log(failed ? `${failed} failed` : "All passed");
process.exit(failed ? 1 : 0);
