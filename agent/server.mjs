// The agent service on this computer. Loopback only, nothing written to disk, nothing about a request printed.
//   npm run agent            port 8787
//   PORT=0 npm run agent     any free port, printed on start
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { canonicalBytes } from "../core/index.js";
import { createService, errorAnswer, HttpError } from "./service.mjs";
import { memoryStore } from "./store.mjs";

const HOST = "127.0.0.1";
const MAX_BYTES = 1_000_000;
const ORIGINS = new Set(["http://127.0.0.1:5174", "http://localhost:5174"]);

/**
 * IDs are never dropped to save memory, since a revoked one could then work again:
 * at `maxSessions` the service refuses new sessions instead.
 */
export function createAgent({ ask, maxSessions = 10_000 } = {}) {
  const handle = createService({ ask, store: memoryStore(maxSessions), maxBytes: MAX_BYTES });

  return createServer(async (req, res) => {
    const origin = req.headers.origin;
    const reply = (status, body) => {
      res.writeHead(status, {
        "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", Vary: "Origin",
        ...(ORIGINS.has(origin) ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "GET, POST", "Access-Control-Allow-Headers": "Content-Type, X-Session-Id" } : {}),
      });
      res.end(body === undefined ? undefined : canonicalBytes(body));
    };
    try {
      // A hostile page could point its own domain at this computer, so the Host header must be ours too.
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? "")) throw new HttpError(403, "Host refused");
      if (origin !== undefined && !ORIGINS.has(origin)) throw new HttpError(403, "Origin refused");
      if (req.method === "OPTIONS") return reply(204);
      if (req.method === "GET" && req.url === "/health") return reply(200, { ok: true });
      reply(200, await handle({ method: req.method, path: req.url, contentType: req.headers["content-type"], sessionId: req.headers["x-session-id"], body: req }));
    } catch (e) {
      // Only the kind of error. A message could quote a packet.
      if (!(e instanceof HttpError)) console.error(`Agent error: ${e.name}`);
      reply(...errorAnswer(e));
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createAgent();
  server.listen(Number(process.env.PORT ?? 8787), HOST, () => console.log(`Agent on http://${HOST}:${server.address().port}`));
}
