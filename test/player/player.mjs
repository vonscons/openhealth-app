// Browser checks of the player on a small page of its own, under a strict CSP.   node test/player/player.mjs   (BROWSER=webkit for Safari's engine)
import { createServer } from "node:http";
import axe from "axe-core";
import { build } from "esbuild";
import { chromium, webkit } from "playwright";

const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'; require-trusted-types-for 'script'";
const HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Player test</title><link rel="stylesheet" href="page.css"></head><body><main>
<h1>Ready</h1><button id="go" data-action="open">Open</button><div class="tall"></div>
<label><input type="checkbox" id="box" checked> Weight</label><label>Name <input id="name"></label>
<label>Size <select id="size"><option value="s">Small</option><option value="l">Large</option></select></label><p id="log"></p>
<dialog aria-label="Sure?"><p>Sure?</p><button id="no">No</button><button id="yes">Yes</button></dialog></main><script type="module" src="page.js"></script></body></html>`;
const PAGE = `
import { createPlayer } from "./web/player/player.js";
import "./web/player/player.css";
const $ = (s) => document.querySelector(s), log = (t) => { $("#log").textContent += t + " "; };
$("#go").onclick = () => { log("open"); setTimeout(() => $("dialog").showModal(), 300); };
$("#no").onclick = () => $("dialog").close();
$("#yes").onclick = () => { $("dialog").close(); $("h1").textContent = "Opened"; };
$("#box").onchange = () => log("box:" + $("#box").checked);
$("#name").oninput = () => log($("#name").value);
$("#size").onchange = () => log($("#size").value);
const role = (role, name) => ({ role, name });
const steps = {
  whole: [
    { say: "Open it", press: { data: "action=open" } }, { press: role("button", "Yes") }, { until: () => $("h1").textContent === "Opened", what: "the page to open" },
    { flip: { data: "group=weight" }, to: false, optional: true }, { flip: role("checkbox", "Weight"), to: false }, { flip: role("checkbox", "Weight"), to: false },
    { say: "", type: role("textbox", /^Name/), text: "Mali" }, { pick: role("combobox", /^Size/), value: "l" },
    { when: () => false, press: role("button", "Never") }, { steps: () => [{ run: ({ sleep }) => sleep(50) }, { say: "Done", point: { css: "h1" }, for: 100 }] },
  ],
  missing: [{ press: { data: "action=nowhere" }, limit: 600 }],
  never: [{ until: () => false, limit: 600, what: "the report" }],
}[new URLSearchParams(location.search).get("steps") ?? "whole"];
window.player = createPlayer({ steps, rest: 200, restart: () => { window.restarted = true; } });
`;
const css = "body{font:16px sans-serif;margin:20px}.tall{height:1600px}button,input,select{min-height:48px}";
const { outputFiles } = await build({ stdin: { contents: PAGE, resolveDir: new URL("../../", import.meta.url).pathname, sourcefile: "page.js" }, bundle: true, format: "esm", write: false, outdir: "/out", entryNames: "page" });
const text = (end) => outputFiles.find((f) => f.path.endsWith(end)).text;
const files = { "/": ["text/html", HTML], "/page.css": ["text/css", css + text("css")], "/page.js": ["text/javascript", text("js")] };
const server = createServer((req, res) => {
  const [type, body] = files[new URL(req.url, "http://x").pathname] ?? ["text/plain", ""];
  res.writeHead(200, { "Content-Type": type, "Content-Security-Policy": CSP });
  res.end(body);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const HOME = `http://127.0.0.1:${server.address().port}/`;

let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `: ${detail}`}`); };
const browser = await (process.env.BROWSER === "webkit" ? webkit : chromium).launch();
async function open({ query = "", width = 1000, height = 700, ...rest } = {}) {
  const page = await browser.newPage({ viewport: { width, height }, ...rest });
  page.problems = [];
  page.on("pageerror", (e) => page.problems.push(e.message));
  page.on("console", (m) => { if (["error", "warning"].includes(m.type())) page.problems.push(m.text()); });
  await page.goto(HOME + query);
  await page.waitForFunction(() => window.player);
  return page;
}
const state = (page) => page.evaluate(() => window.player.state);
async function reach(page, wanted, timeout = 60_000) {
  const words = await page.waitForFunction((s) => [s, "failed", "taken"].includes(window.player.state) && (window.player.state === s || document.querySelector(".player-words").textContent), wanted, { timeout });
  if (await words.jsonValue() !== true) throw new Error(await words.jsonValue());
}
const log = (page) => page.locator("#log").textContent();
const caption = (page) => page.locator(".player-words").innerText();
const button = (page, name) => page.locator(".player-bar button", { hasText: name });
const isOpen = (page) => page.waitForFunction(() => document.querySelector("dialog").open);

for (const [name, how, dot] of [["laptop", {}, 28], ["phone", { width: 402, hasTouch: true, isMobile: true }, 36], ["reduced motion", { reducedMotion: "reduce" }, 0]]) {
  const page = await open(how);
  await page.evaluate(axe.source);
  const idle = await page.evaluate(() => axe.run());
  await button(page, "Play").click();
  await page.waitForFunction(() => document.querySelector(".player-ring.shown"));
  const size = await page.evaluate(() => { const p = document.querySelector(".player-hand"); return p.checkVisibility() ? p.offsetWidth : 0; });
  await isOpen(page);
  const nested = await page.evaluate(() => Boolean(document.querySelector("dialog .player-bar")));
  const busy = await page.evaluate(() => axe.run());
  await reach(page, "ended");
  check(`${name}: the whole script plays on the page's own controls`, await log(page) === `open box:false ${how.reducedMotion ? "" : "M Ma Mal "}Mali l ` && await page.locator("h1").innerText() === "Opened", await log(page));
  check(`${name}: the pointer fits the device`, size === dot, size);
  check(`${name}: the controls stay usable while a dialog is open`, nested);
  check(`${name}: it ends clearly`, await caption(page) === "Done" && await button(page, "Play Again").isVisible());
  check(`${name}: axe finds nothing`, !idle.violations.length && !busy.violations.length, JSON.stringify([...idle.violations, ...busy.violations].map((v) => [v.id, v.nodes[0].html])));
  check(`${name}: nothing breaks the CSP or logs an error`, !page.problems.length, page.problems.join("; "));
  await page.close();
}
{
  const page = await open();
  await page.keyboard.press("Space");
  check("Space plays", await state(page) === "playing");
  await page.waitForTimeout(300);
  await page.keyboard.press("Space");
  const still = () => page.evaluate(() => getComputedStyle(document.querySelector(".player-pointer")).transform);
  await page.waitForTimeout(100);
  const before = await still();
  await page.waitForTimeout(900);
  check("Space pauses, with the pointer on its way", await state(page) === "paused" && before === await still() && await log(page) === "", `${await state(page)} ${await log(page)}`);
  await page.keyboard.press("ArrowRight");
  await isOpen(page);
  await page.waitForTimeout(3000);
  check("Right plays one step and waits again", await state(page) === "paused" && await page.locator("h1").innerText() === "Ready");
  await button(page, "Resume").click();
  await page.waitForFunction(() => document.querySelector("h1").textContent === "Opened");
  check("Resume works inside a dialog", true);
  await page.keyboard.press("ArrowLeft");
  check("Left starts again", await page.evaluate(() => window.restarted));
}
{
  const page = await open();
  await button(page, "Play").click();
  await isOpen(page);
  await page.locator("#no").click();
  await page.waitForTimeout(2500);
  check("a person's click takes over at once and still does its own work", await state(page) === "taken" && await page.locator("h1").innerText() === "Ready" && !await page.evaluate(() => document.querySelector("dialog").open));
  await button(page, "Play Again").click();
  check("Play Again restarts", await page.evaluate(() => window.restarted));
}
{
  const page = await open();
  await button(page, "Play").click();
  await page.waitForFunction(() => document.querySelector("#log").textContent.includes("box"));
  await page.locator("#name").focus();
  await page.keyboard.type("x");
  await page.waitForTimeout(1500);
  check("typing takes over, and the letter lands", await state(page) === "taken" && await page.locator("#name").inputValue() === "x");
}
{
  const page = await open();
  await button(page, "Play").click();
  await page.waitForTimeout(300);
  await button(page, "Take Over").click();
  await page.waitForTimeout(1500);
  check("Take Over stops the script where it is", await state(page) === "taken" && await log(page) === "" && await caption(page) === "It's yours now");
}
{
  const page = await open();
  await page.locator("#box").click();
  await button(page, "Play").click();
  check("Play on a page that was already used starts from a clean one", await page.evaluate(() => window.restarted) && await state(page) === "idle");
}
for (const [query, words] of [["?steps=missing", "action=nowhere"], ["?steps=never", "the report"]]) {
  const page = await open({ query });
  await button(page, "Play").click();
  await reach(page, "failed", 5000);
  check(`it fails with a clear message: ${words}`, (await caption(page)).includes(words), await caption(page));
}
await browser.close();
server.close();
console.log(failed ? `${failed} failed` : "All passed");
process.exit(failed ? 1 : 0);
