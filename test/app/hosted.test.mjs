// The public version: what gets published, and the agent as web handlers with a shared session store.
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createHostedAgent } from "../../agent/hosted.mjs";
import { SCRIPTS } from "../../agent/store.mjs";
import { buildPacket, canonicalBytes, reportProblems } from "../../core/index.js";
import { buildWeb, SITE } from "../../scripts/build-web.mjs";
import { fakeClaude, fakeStore } from "./hosted-harness.mjs";

const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), "utf8");
const vault = JSON.parse(await read("fixtures/OH-SUBJ-002.json"));
const { packet, bytes, packetHash } = await buildPacket(vault);
const KEY = "not-a-real-key";

let store, claude, folder;
before(async () => {
  [store, claude, folder] = await Promise.all([fakeStore(), fakeClaude(), mkdtemp(join(tmpdir(), "openhealth-web-"))]);
  process.env.ANTHROPIC_BASE_URL = claude.url;
});
after(async () => { store.close(); claude.close(); await rm(folder, { recursive: true, force: true }); });

const run = Date.now().toString(36);
let id = 0;
const session = () => `hosted-${run}-${String(++id).padStart(6, "0")}`;
const post = async (agent, path, body, headers = {}) => {
  const response = await agent(new Request(`https://app.example/api${path}`, {
    method: "POST", body, headers: { Host: "app.example", Origin: "https://app.example", "Content-Type": "application/json", ...headers } }));
  return { status: response.status, body: await response.json() };
};
const analyze = (agent, s, body = bytes, headers) => post(agent, "/analyze", body, { "X-Session-Id": s, ...headers });
const revoke = (agent, s) => post(agent, "/revoke", JSON.stringify({ sessionId: s }));
const health = async (agent) => (await agent(new Request("https://app.example/api/health"))).status;
const instance = (env = {}) => createHostedAgent({ ...store.env, ...env }, { pollMs: 30 });
const until = async (done) => { while (!done()) await new Promise((r) => setTimeout(r, 5)); };

// ------------------------------------------------------------------ what gets published

test("the build holds only the public app, and no key", async () => {
  const out = join(folder, "with-key");
  const { sources } = await buildWeb({ out, env: { ANTHROPIC_API_KEY: KEY, KV_REST_API_TOKEN: "store-secret" } });
  const files = (await readdir(out, { recursive: true, withFileTypes: true })).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name).slice(out.length + 1)).sort();
  assert.deepEqual(files, [
    "apple-touch-icon.png", "demo/index.html", "demo/manifest.webmanifest", "dist/app.js", "dist/demo/demo.css", "dist/demo/demo.js", "dist/reader.js", "favicon.ico", "fonts/IBM-Plex-OFL.txt", "fonts/Plus-Jakarta-Sans-OFL.txt", "fonts/ibm-plex-mono-latin-400-normal.woff2",
    "fonts/ibm-plex-sans-latin-400-normal.woff2", "fonts/ibm-plex-sans-latin-500-normal.woff2", "fonts/ibm-plex-sans-latin-600-normal.woff2",
    "fonts/plus-jakarta-sans-latin-wght-normal.woff2", "icon-192.png", "icon-512.png", "icon-maskable-512.png", "icon.svg", "index.html", "installed.js", "manifest.webmanifest", "style.css"]);
  // The bundle is made only from the app, the core, the synthetic sample, the lock's cryptography and the PDF reader, which stays out of the page.
  assert.deepEqual(sources.filter((s) => !/^(web\/hosted\.js$|(web\/vault|web\/player|core|fixtures|node_modules\/@noble|node_modules\/pdfjs-dist)\/)/.test(s)), []);
  for (const page of ["dist/app.js", "dist/demo/demo.js"]) assert.ok(!(await readFile(join(out, page), "utf8")).includes("pdfjsWorker"), page);
  // What stands in for storage and the passkey belongs to the demo alone.
  assert.ok(!(await readFile(join(out, "dist/app.js"), "utf8")).includes("Demo approval"));
  for (const file of files.filter((f) => /\.(js|html|css)$/.test(f))) {
    const text = await readFile(join(out, file), "utf8");
    for (const secret of [KEY, "store-secret", "sk-ant", "api.anthropic.com", "sourceMappingURL", "127.0.0.1:8787"]) assert.ok(!text.includes(secret), `${file} holds ${secret}`);
  }
});

test("the main address is one setting: the build uses it, and no other code names an address", async () => {
  assert.equal(new URL(SITE).origin, SITE);
  assert.ok((await readFile(join(folder, "with-key/dist/app.js"), "utf8")).includes(JSON.stringify(SITE)));
  const named = [];
  for (const dir of ["agent", "api", "core", "scripts", "web"]) for (const file of await readdir(new URL(`../../${dir}/`, import.meta.url), { recursive: true }))
    if (/\.(m?js|json|html)$/.test(file) && !file.includes("dist/") && (await read(`${dir}/${file}`)).includes(new URL(SITE).host)) named.push(`${dir}/${file}`);
  assert.deepEqual(named, ["scripts/build-web.mjs"]);
  assert.ok(!(await read("vercel.json")).includes(new URL(SITE).host));
  assert.ok((await read("docs/deploy-vercel.md")).includes(SITE)); // a changed address must reach the doc too
});

test("the page and the server send the same policy", async () => {
  const { out } = await buildWeb({ out: join(folder, "no-key"), env: {} });
  const page = await readFile(join(out, "index.html"), "utf8");
  const headers = Object.fromEntries(JSON.parse(await read("vercel.json")).headers[0].headers.map(({ key, value }) => [key, value]));
  assert.equal(headers["Content-Security-Policy"], `${page.match(/Content-Security-Policy" content="([^"]+)"/)[1]}; frame-ancestors 'none'`);
  assert.match(page, /connect-src 'self'/);
});

test("the build tells the screens whether an online model is used", async () => {
  const value = async (env) => {
    const { build } = await import("esbuild");
    const { outputFiles } = await build({ entryPoints: ["web/vault/agent.js"], bundle: true, format: "esm", write: false, define: env });
    const { HOSTED, ONLINE_MODEL, AGENT_URL } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);
    return [HOSTED, ONLINE_MODEL, AGENT_URL];
  };
  assert.deepEqual(await value({}), [false, true, "http://127.0.0.1:8787"]);
  assert.deepEqual(await value({ OPENHEALTH_HOSTED: "true", OPENHEALTH_ONLINE_MODEL: "false" }), [true, false, "/api"]);
  assert.deepEqual(await value({ OPENHEALTH_HOSTED: "true", OPENHEALTH_ONLINE_MODEL: "true" }), [true, true, "/api"]);
});

// ------------------------------------------------------------------ the agent

test("without a store everything is refused, and the page is told before it sends", async () => {
  const agent = createHostedAgent({ ANTHROPIC_API_KEY: KEY });
  assert.equal(await health(agent), 503);
  assert.equal((await analyze(agent, session())).status, 503);
  assert.equal((await revoke(agent, session())).status, 503);
});

test("a store that is down or refuses the token means refusal too", async () => {
  for (const env of [{ KV_REST_API_URL: "http://127.0.0.1:9", KV_REST_API_TOKEN: "x" }, { ...store.env, KV_REST_API_TOKEN: "wrong" }]) {
    const agent = createHostedAgent(env);
    assert.equal(await health(agent), 503);
    assert.equal((await analyze(agent, session())).status, 503);
    assert.equal((await revoke(agent, session())).status, 503);
  }
});

test("without a key the fixed rules write the report, and nothing asks a model", async () => {
  const before = claude.state.calls.length, agent = instance();
  assert.equal(await health(agent), 200);
  const { status, body } = await analyze(agent, session());
  assert.equal(status, 200);
  assert.deepEqual([body.report.model, body.receipt.model], ["no model", "no model"]);
  assert.deepEqual(reportProblems(body.report, packet, packetHash), []);
  assert.equal(claude.state.calls.length, before);
});

test("with a key Claude writes the sentences, sees no canary, and its raw words stay on the server", async () => {
  const { status, body } = await analyze(instance({ ANTHROPIC_API_KEY: KEY }), session());
  assert.equal(status, 200);
  assert.equal(body.report.model, "claude-haiku-5-5");
  assert.deepEqual(Object.keys(body).sort(), ["receipt", "report"]);
  const call = claude.state.calls.at(-1);
  assert.deepEqual([call.url, call.key, call.body.model], ["/v1/messages", KEY, "claude-haiku-5-5"]);
  assert.ok(!JSON.stringify(call.body).includes(packet.leaves.at(-1).value));
});

test("a failing model means fixed rules, not an error", async () => {
  claude.state.status = 500;
  const { status, body } = await analyze(instance({ ANTHROPIC_API_KEY: KEY }), session());
  claude.state.status = 200;
  assert.deepEqual([status, body.report.model], [200, "no model"]);
});

test("a session is good for one packet across all instances, also at the same moment", async () => {
  const agents = Array.from({ length: 8 }, () => instance()), s = session();
  const answers = await Promise.all(agents.map((agent) => analyze(agent, s)));
  assert.deepEqual(answers.map((a) => a.status).sort(), [200, 409, 409, 409, 409, 409, 409, 409]);
  assert.equal((await analyze(instance(), s)).status, 409);
});

test("a revocation on one instance stops a running analysis on another, and holds for later requests", async () => {
  const [a, b, c] = [instance({ ANTHROPIC_API_KEY: KEY }), instance(), instance()], s = session();
  const { calls, hungUp } = claude.state, before = calls.length;
  claude.state.delay = 5_000;
  const started = Date.now(), pending = analyze(a, s);
  await until(() => calls.length > before);
  const { body: first } = await revoke(b, s);
  assert.deepEqual(await pending, { status: 403, body: { error: "Consent revoked" } });
  claude.state.delay = 0;
  assert.ok(Date.now() - started < 3_000, "it waited for the model");
  await until(() => claude.state.hungUp > hungUp); // the question to the model was cancelled too
  assert.equal((await analyze(c, s)).status, 403);
  assert.equal((await revoke(c, s)).body.revokedAt, first.revokedAt); // the first time stays
});

test("a revocation that arrives at the very end still wins, without the regular look", async () => {
  const s = session(), b = instance();
  const slow = createHostedAgent({ ...store.env }, { pollMs: 60_000, ask: async () => { await revoke(b, s); throw new Error("no model"); } });
  assert.deepEqual(await analyze(slow, s), { status: 403, body: { error: "Consent revoked" } });
});

test("a session revoked before its packet arrives stays closed", async () => {
  const s = session();
  assert.equal((await revoke(instance(), s)).status, 200);
  assert.equal((await analyze(instance(), s)).status, 403);
});

test("the store holds session IDs and states only, and sessions never expire", { skip: Boolean(process.env.STORE_URL) }, async () => {
  for (const [key, value] of store.data) {
    assert.match(key, /^openhealth:(session:[\w-]{16,64}|(model|new):\d{4}-\d\d-\d\d)$/);
    assert.match(String(value), /^(used|done|\d+|\d{4}-\d\d-\d\dT[\d:.]+Z)$/);
  }
  assert.ok(store.commands.every(([name]) => ["GET", "EVAL"].includes(name)));
  // KEYS[1] is the session. Only the daily counters in KEYS[2] and in "count" may run out.
  for (const name of ["claim", "finish", "revoke"]) assert.ok(!/EXPIRE', KEYS\[1\]|'EX'|'PX'/.test(SCRIPTS[name]), name);
});

test("after the daily limit the fixed rules write, counted across instances", async () => {
  const key = { ANTHROPIC_API_KEY: KEY };
  await analyze(instance(key), session()); // so today's count is at least 1
  const before = claude.state.calls.length;
  const { status, body } = await analyze(instance({ ...key, MODEL_CALLS_PER_DAY: "1" }), session());
  assert.deepEqual([status, body.report.model, claude.state.calls.length], [200, "no model", before]);
  const typo = await analyze(instance({ ...key, MODEL_CALLS_PER_DAY: "lots" }), session());
  assert.equal(typo.body.report.model, "claude-haiku-5-5"); // the built-in limit, which is not reached
});

test("strangers can't fill the store: after the daily limit new IDs are refused, and a claimed session can still be revoked", { skip: Boolean(process.env.STORE_URL) }, async () => {
  const small = await fakeStore(), agent = createHostedAgent(small.env, { sessionsPerDay: 2, pollMs: 30 });
  const [used, unknown] = [session(), session()];
  try {
    assert.equal((await analyze(agent, used)).status, 200);
    assert.equal(await health(agent), 200);
    assert.equal((await revoke(agent, unknown)).status, 200); // an invented ID counts as well
    const size = small.data.size;
    assert.equal(await health(agent), 503); // so the page doesn't send
    assert.equal((await analyze(agent, session())).status, 503);
    assert.equal((await revoke(agent, session())).status, 503); // refused, not confirmed
    assert.equal(small.data.size, size);
    assert.equal((await revoke(agent, used)).status, 200);
    assert.equal((await analyze(agent, used)).status, 403);
    assert.equal((await analyze(agent, unknown)).status, 403);
  } finally { small.close(); }
});

test("each function has its own entry in vercel.json, and no pattern overlaps", async () => {
  const { functions } = JSON.parse(await read("vercel.json"));
  const files = (await readdir(new URL("../../api/", import.meta.url))).map((name) => `api/${name}`);
  assert.deepEqual(Object.keys(functions).sort(), files.sort());
});

test("foreign pages, large bodies, wrong types and packets that aren't synthetic are refused", async () => {
  const agent = instance();
  for (const Origin of ["https://evil.example", "http://app.example", "https://app.example:8443", "null", ""]) assert.equal((await analyze(agent, session(), bytes, { Origin })).status, 403);
  assert.equal((await analyze(agent, session(), Buffer.alloc(100_001))).status, 413);
  assert.equal((await analyze(agent, session(), bytes, { "Content-Type": "text/plain" })).status, 415);
  assert.equal((await analyze(agent, "short")).status, 400);
  assert.equal((await analyze(agent, session(), canonicalBytes({ ...packet, synthetic: false }))).status, 400);
  assert.equal((await post(agent, "/other", "{}")).status, 404);
});

test("nothing about a request is logged", async () => {
  const lines = [], real = { ...console };
  for (const kind of ["log", "info", "warn", "error", "debug"]) console[kind] = (...args) => lines.push(args.join(" "));
  try {
    const s = session();
    await analyze(instance(), s);
    await analyze(createHostedAgent({}), s);
    await analyze(createHostedAgent(store.env, { ask: async () => ({ model: "x", text: "not json" }) }), session());
  } finally { Object.assign(console, real); }
  assert.deepEqual(lines, ["Agent error: StoreError"]);
});
