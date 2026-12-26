// The app and its demo on a home screen: manifests, icons, policy, and no offline copy of anything.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { favicon } from "../../scripts/icons.mjs";

const file = (path) => new URL(`../../${path}`, import.meta.url);
const read = (path) => readFile(file(path), "utf8");
const PAGES = [["web/vault/index.html", "/", "OpenHealth"], ["web/vault/demo/index.html", "/demo/", "OpenHealth Demo"]];
const SITE = "https://app.example";
/** Width, height, and whether the picture can be seen through. From the first chunk of a PNG. */
const pngOf = (bytes) => { assert.equal(bytes.subarray(1, 4).toString(), "PNG"); return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), clear: [4, 6].includes(bytes[25]) }; };
/** The file behind a link on a page at `base`, as the site serves web/vault. */
const at = (href, base) => `web/vault${new URL(href, SITE + base).pathname}`;
const linkOf = (html, rel) => [...html.matchAll(/<link rel="([^"]+)" href="([^"]+)"/g)].filter(([, r]) => r === rel).map(([, , href]) => href);

test("each page has its own manifest, which opens that page again", async () => {
  const ids = [];
  for (const [path, base, name] of PAGES) {
    const html = await read(path), [link, ...more] = linkOf(html, "manifest");
    assert.equal(more.length, 0);
    const manifest = JSON.parse(await read(at(link, base)));
    assert.deepEqual([manifest.name, manifest.short_name, manifest.display, manifest.scope], [name, name, "standalone", base]);
    assert.ok(html.includes(`<meta name="apple-mobile-web-app-title" content="${name}">`) && html.includes(`<title>${name}</title>`));
    assert.ok(new URL(manifest.start_url, SITE).pathname === base);
    ids.push(new URL(manifest.id, SITE).href);
    for (const icon of manifest.icons) {
      const { width, height, clear } = pngOf(await readFile(file(at(icon.src, base))));
      assert.deepEqual([`${width}x${height}`, clear], [icon.sizes, false], icon.src);
    }
    assert.deepEqual(manifest.icons.map((i) => `${i.sizes} ${i.purpose}`), ["192x192 any", "512x512 any", "512x512 maskable"]);
  }
  assert.equal(new Set(ids).size, 2);
});

test("the demo on the home screen starts with the real device check", async () => {
  assert.equal(JSON.parse(await read("web/vault/demo/manifest.webmanifest")).start_url, "/demo/?id");
});

test("the demo's address without its last slash names the same manifest", async () => { // the site answers there too, and people type it that way
  const [link] = linkOf(await read("web/vault/demo/index.html"), "manifest");
  assert.deepEqual([at(link, "/demo"), at(link, "/demo/")], Array(2).fill("web/vault/demo/manifest.webmanifest"));
});

test("every icon that a page names is there, with the size it needs", async () => {
  for (const [path, base] of PAGES) {
    const html = await read(path), [touch] = linkOf(html, "apple-touch-icon");
    assert.deepEqual(pngOf(await readFile(file(at(touch, base)))), { width: 180, height: 180, clear: false }); // iOS cuts the corners and paints anything clear black
    const [ico, svg] = linkOf(html, "icon"), bytes = await readFile(file(at(ico, base)));
    assert.deepEqual([bytes.readUInt16LE(2), bytes[6], bytes[22]], [1, 16, 32]);
    assert.equal(await read(at(svg, base)), favicon());
  }
});

test("the policy lets the browser read the manifest, from this site only", async () => {
  const policies = [...await Promise.all(PAGES.map(async ([path]) => (await read(path)).match(/Content-Security-Policy" content="([^"]+)"/)[1])),
    JSON.parse(await read("vercel.json")).headers[0].headers.find(({ key }) => key === "Content-Security-Policy").value];
  for (const policy of policies) {
    assert.ok(policy.startsWith("default-src 'none'; "));
    assert.equal(policy.match(/manifest-src ([^;]+);/)?.[1], "'self'");
  }
});

test("a browser tab gets nothing of the phone's full screen: one script decides, and every rule waits for its class", async () => {
  for (const [path] of PAGES) {
    const html = await read(path), up = path.includes("/demo/") ? "../" : "";
    assert.ok(html.includes('<meta name="viewport" content="width=device-width, initial-scale=1">')); // installed.js adds the rest
    assert.ok(html.indexOf(`<script src="${up}installed.js"></script>`) < html.indexOf('<link rel="stylesheet"') && html.includes(`<script src="${up}installed.js"></script>`)); // before anything is drawn
    assert.doesNotMatch(html, /class="[^"]*installed/);
  }
  for (const path of ["web/vault/style.css", "web/vault/demo/demo.css"]) {
    const css = await read(path), [before, after, ...more] = css.split("/* Opened from a phone's home screen");
    assert.equal(more.length, 0);
    assert.doesNotMatch(before, /installed|--inset/);
    const rules = after.slice(after.indexOf("*/") + 2).replace(/\/\*.*?\*\//gs, "").matchAll(/([^{}]+)\{[^{}]*\}/g);
    for (const [, selectors] of rules) for (const one of selectors.trim().split(/,(?![^(]*\))/)) assert.match(one.trim(), /^\.(installed|ask)\b/, one);
  }
  assert.doesNotMatch(await read("web/player/player.css"), /installed|inset-bottom/);
});

test("installed.js: a tab stays as it is, the home screen gets the class and the whole screen", async () => {
  const code = await read("web/vault/installed.js");
  const run = (standalone, displayed) => {
    const meta = { content: "width=device-width, initial-scale=1" }, names = [];
    new Function("navigator", "matchMedia", "document", code)({ standalone }, (query) => ({ matches: query === "(display-mode: standalone)" && displayed }), { documentElement: { classList: { add: (n) => names.push(n) } }, querySelector: () => meta });
    return [names.join(), meta.content];
  };
  const tab = ["", "width=device-width, initial-scale=1"], home = ["installed", "width=device-width, initial-scale=1, viewport-fit=cover"];
  assert.deepEqual([run(undefined, false), run(false, false), run(true, false), run(undefined, true)], [tab, tab, home, home]);
});

test("nothing keeps an old copy for later: no service worker, no cache", async () => {
  for (const dir of ["web/vault", "web/player"]) for (const name of await readdir(file(dir), { recursive: true }))
    if (/\.(js|html|webmanifest)$/.test(name) && !name.startsWith("dist/")) assert.doesNotMatch(await read(`${dir}/${name}`), /serviceWorker|caches\.open|appcache/i, name);
});
