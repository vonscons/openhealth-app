// What the agent does with a request, wherever it runs: agent/server.mjs on this computer, agent/hosted.mjs on Vercel.
import { assertPacket, canonicalBytes, sha256Hex } from "../core/index.js";
import { analyze } from "./analyze.mjs";
import { StoreError } from "./store.mjs";

const SESSION = /^[\w-]{16,64}$/;

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** `body` is a Node request or the body of a web Request. */
async function readBody(body, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const c of body ?? []) {
    size += c.length;
    if (size > maxBytes) throw new HttpError(413, "Body too large");
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}
function parseJson(bytes) {
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { throw new HttpError(400, "Body is not JSON"); }
}

/**
 * Every session ID is good for one packet. `store` keeps the used and revoked ones, see store.mjs.
 * `pollMs`: how often a running analysis looks for a revocation that reached another instance. Not needed with one instance.
 */
export function createService({ ask, store, maxBytes, pollMs }) {
  const running = new Map(); // sessionId -> AbortController, in this instance only
  const full = () => { throw new HttpError(503, "The daily session limit is reached"); };
  const refuse = (state) => {
    if (state === "full") full();
    if (state === "used") throw new HttpError(409, "This session was already used. Start a new one");
    if (state) throw new HttpError(403, "Consent revoked");
  };

  function watch(sessionId, job) {
    if (!pollMs) return () => {};
    let timer;
    const look = async () => {
      // A failed look changes nothing: finish() decides, and it refuses when the store is away.
      const state = await store.read(sessionId).catch(() => null);
      if (state && state !== "used") return job.abort();
      if (timer !== null) timer = setTimeout(look, pollMs);
    };
    timer = setTimeout(look, pollMs);
    return () => { clearTimeout(timer); timer = null; };
  }

  /** `signal` ends the work when the caller hangs up. */
  async function handleAnalyze({ sessionId, body, signal }) {
    if (!SESSION.test(sessionId ?? "")) throw new HttpError(400, "X-Session-Id missing or malformed");
    const state = await store.read(sessionId);
    if (state !== "used") refuse(state);
    if (running.has(sessionId)) throw new HttpError(409, "This session is already being analyzed");
    refuse(state);
    if (store.isFull(running.size)) throw new HttpError(503, "Session limit reached. Restart the agent");
    const job = new AbortController();
    running.set(sessionId, job);
    let stopWatching = () => {};
    try {
      const bytes = await readBody(body, maxBytes);
      const receivedAt = new Date().toISOString();
      const receivedSha256 = await sha256Hex(bytes);
      const packet = parseJson(bytes);
      try { await assertPacket(packet); } catch (e) { throw new HttpError(400, e.message); }
      if (!Buffer.from(canonicalBytes(packet)).equals(bytes)) throw new HttpError(400, "Packet is not canonical JSON");
      refuse(await store.claim(sessionId)); // from here on a repeat is refused, whatever happens to this one
      stopWatching = watch(sessionId, job);
      let result;
      try { result = await analyze(packet, receivedSha256, { ask, signal: signal ? AbortSignal.any([job.signal, signal]) : job.signal }); }
      catch (e) {
        if (await store.finish(sessionId)) throw new HttpError(403, "Consent revoked");
        throw signal?.aborted ? new HttpError(499, "The caller hung up") : e;
      }
      const { report, chat } = result;
      const receipt = {
        schema: "openhealth.receipt/1", sessionId, receivedSha256, receivedBytes: bytes.length, receivedAt,
        completedAt: new Date().toISOString(), reportSha256: await sha256Hex(canonicalBytes(report)), model: report.model,
      };
      if (await store.finish(sessionId)) throw new HttpError(403, "Consent revoked"); // last step: nothing goes out after a revocation
      return { report, receipt, chat };
    } finally {
      stopWatching();
      running.delete(sessionId);
    }
  }

  async function handleRevoke({ body }) {
    const sessionId = parseJson(await readBody(body, maxBytes))?.sessionId;
    if (typeof sessionId !== "string" || !SESSION.test(sessionId)) throw new HttpError(400, "sessionId missing or malformed");
    const revokedAt = await store.revoke(sessionId, new Date().toISOString(), running.has(sessionId));
    running.get(sessionId)?.abort();
    if (revokedAt === "full") full(); // never confirm what was not kept
    return { sessionId, revokedAt };
  }

  /** `path` is "/analyze" or "/revoke". */
  return function handle({ method, path, contentType, sessionId, body, signal }) {
    if (method !== "POST" || !["/analyze", "/revoke"].includes(path)) throw new HttpError(404, "Not found");
    if (!/^application\/json\b/.test(contentType ?? "")) throw new HttpError(415, "Send application/json");
    return path === "/analyze" ? handleAnalyze({ sessionId, body, signal }) : handleRevoke({ body });
  };
}

/** The answer for any error. Only an HttpError may say why. */
export const errorAnswer = (e) => e instanceof HttpError ? [e.status, { error: e.message }]
  : e instanceof StoreError ? [503, { error: "The agent can't confirm sessions right now" }] : [500, { error: "Internal error" }];
