// Stands in for Vercel, Upstash and the Claude API on this computer, on free ports. Used by hosted.test.mjs and hosted-e2e.mjs.
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { SCRIPTS } from "../../agent/store.mjs";

const listen = (server) => new Promise((done) => server.listen(0, "127.0.0.1", () => done(`http://127.0.0.1:${server.address().port}`)));
const textOf = async (req) => { const chunks = []; for await (const c of req) chunks.push(c); return Buffer.concat(chunks).toString(); };

/**
 * The Upstash REST calls the agent uses, in memory. It knows the scripts by their text and does in JavaScript what they do in Redis.
 * STORE_URL and STORE_TOKEN point the same tests at a real database instead.
 */
export async function fakeStore() {
  const data = new Map(), commands = [];
  const isNew = (count, limit) => { if ((data.get(count) ?? 0) >= Number(limit)) return false; data.set(count, (data.get(count) ?? 0) + 1); return true; };
  const run = {
    claim: ([key, count], limit) => { if (data.has(key)) return data.get(key); if (!isNew(count, limit)) return "full"; data.set(key, "used"); return null; },
    finish: ([key]) => { if (["used", "done"].includes(data.get(key))) { data.set(key, "done"); return null; } return data.get(key) ?? "unknown"; },
    revoke: ([key, count], limit, at) => { if (!data.has(key) && !isNew(count, limit)) return "full"; if (!data.has(key) || ["used", "done"].includes(data.get(key))) data.set(key, at); return data.get(key); },
    count: ([key]) => { data.set(key, (data.get(key) ?? 0) + 1); return data.get(key); },
  };
  const server = createServer(async (req, res) => {
    const command = JSON.parse(await textOf(req)), [name, a, size, ...rest] = command;
    commands.push(command);
    const script = Object.keys(SCRIPTS).find((k) => SCRIPTS[k] === a);
    const answer = req.headers.authorization !== "Bearer test-token" ? { error: "WRONGPASS" }
      : { result: name === "GET" ? data.get(a) ?? null : run[script](rest.slice(0, size), ...rest.slice(size)) };
    res.writeHead(answer.error ? 401 : 200).end(JSON.stringify(answer));
  });
  const url = await listen(server), { STORE_URL, STORE_TOKEN } = process.env;
  return { data, commands, close: () => server.close(), env: { KV_REST_API_URL: STORE_URL ?? url, KV_REST_API_TOKEN: STORE_TOKEN ?? "test-token" } };
}

/** Answers like the Messages API, with one valid sentence per fact in the prompt. `state.delay` holds the answer back. */
export async function fakeClaude() {
  const state = { delay: 0, calls: [], hungUp: 0, status: 200 };
  const server = createServer(async (req, res) => {
    const body = JSON.parse(await textOf(req));
    state.calls.push({ url: req.url, key: req.headers.authorization?.replace("Bearer ", ""), body });
    res.on("close", () => { if (!res.writableEnded) state.hungUp++; });
    await new Promise((r) => setTimeout(r, state.delay));
    if (res.destroyed) return;
    const prompt = body.messages[0].content, facts = JSON.parse(prompt.slice(prompt.indexOf("["), prompt.lastIndexOf("]") + 1));
    const findings = facts.map((f) => ({ text: `${f.marker} went from ${f.first.value} to ${f.last.value}.`, leafIds: [f.first.leafId, f.last.leafId] }));
    res.writeHead(state.status, { "Content-Type": "application/json" }).end(JSON.stringify({
      id: "msg_test", type: "message", role: "assistant", model: body.model, stop_reason: "end_turn", stop_sequence: null,
      content: [{ type: "text", text: JSON.stringify({ findings }) }], usage: { input_tokens: 1, output_tokens: 1 },
    }));
  });
  return { state, url: await listen(server), close: () => { server.closeAllConnections(); server.close(); } };
}

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".txt": "text/plain", ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json" };

/** Serves `out` with the headers of vercel.json and a folder by its index.html, and /api/* through web handlers. `pick(path)` chooses the instance. */
export async function fakeVercel({ out, pick }) {
  const { headers } = JSON.parse(await readFile(new URL("../../vercel.json", import.meta.url)));
  const fixed = Object.fromEntries(headers[0].headers.map(({ key, value }) => [key, value]));
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname.startsWith("/api/")) {
      const gone = new AbortController();
      res.on("close", () => { if (!res.writableEnded) gone.abort(); });
      const hasBody = req.method === "POST";
      const response = await pick(url.pathname)(new Request(url, { method: req.method, headers: req.headers, signal: gone.signal, ...(hasBody ? { body: req, duplex: "half" } : {}) }));
      if (res.destroyed) return;
      return res.writeHead(response.status, { ...fixed, ...Object.fromEntries(response.headers) }).end(Buffer.from(await response.arrayBuffer()));
    }
    const path = normalize(extname(url.pathname) ? url.pathname : join(url.pathname, "index.html"));
    try {
      const file = await readFile(join(out, path));
      res.writeHead(200, { ...fixed, "Content-Type": TYPES[extname(path)] }).end(file);
    } catch { res.writeHead(404, fixed).end(); }
  });
  await listen(server);
  return { port: server.address().port, close: () => { server.closeAllConnections(); server.close(); } };
}
