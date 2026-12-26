// Shared by the demo checks: builds the pages, serves them on a free port and stands in for the agent, so no other server is touched.
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, webkit } from "playwright";
import { analyze } from "../../agent/analyze.mjs";
import { canonicalBytes, sha256Hex } from "../../core/index.js";

const VAULT = fileURLToPath(new URL("../../web/vault/", import.meta.url));
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json" };
const listen = (server) => new Promise((done) => server.listen(0, "127.0.0.1", () => done(server.address().port)));

/** The bundles by their path in dist, made in memory with the settings of "npm run app". */
export async function bundles() {
  const { outputFiles } = await build({ entryPoints: { app: join(VAULT, "app.js"), "demo/demo": join(VAULT, "demo/demo.js"), reader: join(VAULT, "../../core/pdf/worker.js") }, bundle: true, format: "esm", outdir: join(VAULT, "dist"), write: false, loader: { ".html": "text", ".pdf": "binary" }, logLevel: "error" });
  return Object.fromEntries(outputFiles.map((f) => [f.path.slice(join(VAULT, "dist/").length), f.text]));
}
export async function serve() {
  const built = await bundles();
  const server = createServer(async (req, res) => {
    let path = decodeURIComponent(new URL(req.url, "http://x").pathname).slice(1);
    if (!path || path.endsWith("/")) path += "index.html";
    const body = path.startsWith("dist/") ? built[path.slice(5)] : await readFile(join(VAULT, path)).catch(() => null);
    res.writeHead(body ? 200 : 404, { "Content-Type": TYPES[extname(path)] ?? "text/plain" });
    res.end(body ?? "");
  });
  return { port: await listen(server), built, close: () => server.close() };
}

/** Answers like the agent service, with the real rule-based report. `state` can change between runs. */
export async function agentStub(state) {
  const server = createServer(async (req, res) => {
    const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type, X-Session-Id" };
    const reply = (body) => { res.writeHead(200, { ...cors, "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
    if (!state.up) return req.socket.destroy();
    if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const bytes = new Uint8Array(Buffer.concat(chunks)), now = () => new Date().toISOString();
    if (req.url === "/health") return reply({ ok: true });
    if (req.url === "/revoke") { const { sessionId } = JSON.parse(new TextDecoder().decode(bytes)); state.revoked.push(sessionId); return reply({ sessionId, revokedAt: now() }); }
    state.received.push(bytes);
    const sessionId = req.headers["x-session-id"], receivedSha256 = await sha256Hex(bytes), receivedAt = now();
    const { report } = await analyze(JSON.parse(new TextDecoder().decode(bytes)), receivedSha256, { ask: async () => { throw new Error("stub"); } });
    await new Promise((r) => setTimeout(r, state.delay));
    reply({ report, chat: [], receipt: { schema: "openhealth.receipt/1", sessionId, receivedSha256, receivedBytes: bytes.length, receivedAt, completedAt: now(), reportSha256: await sha256Hex(canonicalBytes(report)), model: report.model } });
  });
  return { port: await listen(server), close: () => server.close() };
}

/** Opens a browser in which the app's usual addresses lead to our own servers. */
export function launch(name, app, agent, options = {}) {
  if (name === "webkit") return webkit.launch(options);
  return chromium.launch({ ...options, args: [`--host-resolver-rules=MAP localhost:5174 127.0.0.1:${app.port}, MAP 127.0.0.1:8787 127.0.0.1:${agent.port}`, ...options.args ?? []] });
}
/** WebKit has no such rules. There the page is opened at its real port, and calls to the agent are handed over one by one. */
export async function route(name, context, app, agent) {
  if (name !== "webkit") return "http://localhost:5174/";
  await context.route("http://127.0.0.1:8787/**", async (r) => {
    const asked = r.request();
    try { await r.fulfill({ response: await r.fetch({ url: asked.url().replace("8787", String(agent.port)) }) }); } catch { await r.abort(); }
  });
  return `http://localhost:${app.port}/`;
}
