// Opens lab reports in a real browser, behind the page's own Content-Security-Policy. Run: node test/core/pdf-browser.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { deflateSync } from "node:zlib";
import { build } from "esbuild";
import { chromium } from "playwright";
import { pdfFile, sampleVisits, visitPage } from "../../fixtures/generate-lab-report.mjs";

const at = (path) => new URL(`../../${path}`, import.meta.url);
const policy = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(readFileSync(at("web/vault/index.html"), "utf8"))[1];
const vault = JSON.parse(readFileSync(at("fixtures/OH-SUBJ-002.json"), "utf8"));
const bundle = async (contents, minify) => (await build({ stdin: { contents, resolveDir: at(".").pathname }, bundle: true, format: "esm", minify, write: false, logLevel: "error" })).outputFiles[0].contents;
const files = {
  "/": ["text/html", `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><script type="module" src="page.js"></script>`],
  "/page.js": ["text/javascript", await bundle(`
    import { openLabReport } from "./core/pdf/open.js";
    const urls = globalThis.trustedTypes?.createPolicy("openhealth-worker", { createScriptURL: () => "/worker.js" });
    const start = () => new Worker(urls ? urls.createScriptURL("") : "/worker.js", { type: "module" });
    globalThis.open_ = async (list, timeLimit) => {
      const began = performance.now();
      const done = (r) => ({ ...r, ms: Math.round(performance.now() - began) });
      try { return done({ draft: await openLabReport(new Blob([new Uint8Array(list)]), start, { timeLimit }) }); } catch (e) { return done({ code: e.code, message: e.message }); }
    };`)],
  "/worker.js": ["text/javascript", await bundle(`import "./core/pdf/worker.js";`, true)],
  // The same first import as the worker, and then a try at each way out.
  "/probe.js": ["text/javascript", await bundle(`import "./core/pdf/offline.js";
    const names = ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts", "Worker", "WebTransport", "indexedDB", "caches", "BroadcastChannel"];
    postMessage(names.filter((n) => globalThis[n] !== undefined));`)],
};
const requests = [];
const server = createServer((req, res) => {
  requests.push(req.url);
  const [type, body] = files[req.url] ?? ["text/plain", ""];
  res.writeHead(files[req.url] ? 200 : 404, { "Content-Type": type }).end(body);
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const errors = [], outside = [];
  const origin = `http://127.0.0.1:${server.address().port}`;
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.context().on("request", (r) => { if (!r.url().startsWith(origin)) outside.push(r.url()); });
  await page.goto(origin);
  await page.waitForFunction(() => globalThis.open_);
  const open = (buffer, limit) => page.evaluate(([list, ms]) => open_(list, ms), [[...buffer], limit]);

  const good = await open(readFileSync(at("fixtures/OH-SUBJ-002-lab-report.pdf")));
  assert.equal(good.draft?.rows.length, 36, JSON.stringify(good));
  assert.equal(good.draft.unread.length, 1);
  console.log(`opens the sample: 36 values, 1 unread line, ${good.ms} ms`);

  const pages = sampleVisits(vault).map(visitPage);
  const bait = `${origin}/stolen`;
  // Two pages take objects 6 to 9, so the actions are 10 and 11.
  const active = pdfFile(pages, { catalog: "/OpenAction 10 0 R /AA << /WC 11 0 R >> ", objects: [`<< /S /JavaScript /JS (app.launchURL\\("${bait}"\\)) >>`, `<< /S /URI /URI (${bait}) >>`] });
  const withActions = await open(active);
  assert.equal(withActions.draft?.rows.length, 36, JSON.stringify(withActions));
  console.log("a file with a script and a link action: read as text, nothing runs");

  // 300 MB of drawing commands in a small file.
  const squeezed = deflateSync(Buffer.alloc(300_000_000, "0 0 m\n"));
  const head = pdfFile([...pages.slice(0, 1), "%%BOMB%%"]).toString("latin1");
  const bomb = Buffer.from(head.replace("<< /Length 8 >>\nstream\n%%BOMB%%", () => `<< /Length ${squeezed.length} /Filter /FlateDecode >>\nstream\n${squeezed.toString("latin1")}`), "latin1");
  const heavy = await open(bomb, 3000);
  assert.equal(typeof heavy.code, "string");
  assert.ok(heavy.ms < 4500, `${heavy.ms} ms`);
  assert.equal((await open(readFileSync(at("fixtures/OH-SUBJ-002-lab-report.pdf")))).draft?.rows.length, 36);
  console.log(`a ${Math.round(bomb.length / 1000)} KB file that unpacks to 300 MB: ${heavy.code} after ${heavy.ms} ms, and the page still works`);

  const left = await page.evaluate(() => new Promise((ok) => {
    const url = trustedTypes.createPolicy("probe", { createScriptURL: (s) => s }).createScriptURL("/probe.js");
    new Worker(url, { type: "module" }).onmessage = (e) => ok(e.data);
  }));
  assert.deepEqual(left, []);
  assert.deepEqual(requests.filter((u) => !(u in files) && u !== "/favicon.ico"), []);
  assert.deepEqual([errors.filter((e) => !/favicon/.test(e)), outside], [[], []]);
  console.log("no way out is left in the worker, no other request was made, no policy error");
  console.log(`worker ${Math.round(files["/worker.js"][1].length / 1000)} KB minified, page part ${Math.round(files["/page.js"][1].length / 1000)} KB`);
} finally { await browser.close(); server.close(); }
