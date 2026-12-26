// Talks to the agent service: on this computer, or on the page's own address in the hosted build. Every failure becomes an AgentError with a code the screens can explain.
import { assertReport, canaryOf, canonicalBytes, canonicalJson, sha256Hex } from "../../core/index.js";

/** scripts/build-web.mjs sets both names for the hosted build. Anywhere else they don't exist. The screens choose their words from these. */
export const HOSTED = typeof OPENHEALTH_HOSTED !== "undefined";
export const ONLINE_MODEL = HOSTED ? OPENHEALTH_ONLINE_MODEL : true;
export const AGENT_URL = typeof OPENHEALTH_HOSTED !== "undefined" ? "/api" : "http://127.0.0.1:8787";
export const ANALYZE_TIMEOUT_MS = 150_000; // the service may ask its model twice, one minute each
const SHORT_TIMEOUT_MS = 5_000;
const RECEIPT_KEYS = "completedAt,model,receivedAt,receivedBytes,receivedSha256,reportSha256,schema,sessionId";
/** The name is shown and saved, so it must look like a name and not like a sentence. */
const MODEL_NAME = /^(no model|[a-z0-9][\w.:+@/[\]-]{0,99})$/i;

/** `code` is one of: offline, timeout, cancelled, revoked, repeat, refused, failed, invalid. `sent` is true once any byte of a packet may have gone out. */
export class AgentError extends Error {
  constructor(code, message, options) { super(message, options); this.name = "AgentError"; this.code = code; this.sent = options?.sent === true; }
}

const codeFor = (status, message) => {
  if (status === 403) return message === "Consent revoked" ? "revoked" : "refused";
  if (status === 409) return "repeat"; // the browser may have sent the packet twice by itself
  return status < 500 ? "refused" : "failed";
};

async function call(path, init, timeout = SHORT_TIMEOUT_MS) {
  const limit = AbortSignal.timeout(timeout);
  let status, text;
  try {
    const response = await fetch(AGENT_URL + path, { ...init, signal: limit, cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" });
    status = response.status;
    text = await response.text();
  } catch (cause) {
    if (limit.aborted) throw new AgentError("timeout", "No answer in time", { cause });
    throw new AgentError("offline", "The agent service cannot be reached", { cause });
  }
  let body;
  try { body = JSON.parse(text); } catch (cause) { throw new AgentError("invalid", "The answer is not JSON", { cause }); }
  if (status !== 200) throw new AgentError(codeFor(status, body?.error), String(body?.error ?? `Status ${status}`));
  return body;
}

export async function agentIsUp() {
  try { return (await call("/health", {}, HOSTED ? 8_000 : 2_000)).ok === true; } catch { return false; }
}

/** XMLHttpRequest, because fetch cannot tell when the upload is complete. */
function upload(bytes, headers, { signal, timeout, onSent }) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let sent = false;
    const fail = (code, message) => reject(new AgentError(code, message, { sent }));
    xhr.open("POST", `${AGENT_URL}/analyze`);
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.timeout = timeout;
    xhr.upload.onprogress = () => { sent = true; };
    xhr.upload.onload = () => { sent = true; onSent?.(new Date()); };
    xhr.onload = () => {
      sent = true;
      let body;
      try { body = JSON.parse(xhr.responseText); } catch { return fail("invalid", "The answer is not JSON"); }
      if (xhr.status !== 200) return fail(codeFor(xhr.status, body?.error), String(body?.error ?? `Status ${xhr.status}`));
      resolve(body);
    };
    xhr.onerror = () => fail(sent ? "failed" : "offline", "The connection to the agent was lost");
    xhr.ontimeout = () => fail("timeout", "No answer in time");
    xhr.onabort = () => fail("cancelled", "Stopped");
    if (signal?.aborted) return fail("cancelled", "Stopped");
    signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(bytes);
  });
}

/** Sends exactly `bytes`. Returns {report, receipt} only after both are checked against the packet that was sent. */
export async function analyze({ bytes, packet, packetHash }, sessionId, { signal, timeout = ANALYZE_TIMEOUT_MS, onSent } = {}) {
  const headers = { "Content-Type": "application/json", "X-Session-Id": sessionId };
  const { report, receipt } = await upload(bytes, headers, { signal, timeout, onSent });
  await assertAnswer({ report, receipt }, { bytes, packet, packetHash }, sessionId);
  return { report, receipt };
}

export async function assertAnswer({ report, receipt }, { bytes, packet, packetHash }, sessionId) {
  const fail = (why, cause) => { throw new AgentError("invalid", why, { cause, sent: true }); };
  if (!receipt || Object.keys(receipt).sort().join() !== RECEIPT_KEYS) fail("Receipt fields");
  if (receipt.schema !== "openhealth.receipt/1" || receipt.sessionId !== sessionId) fail("The receipt is not for this session");
  if (receipt.receivedSha256 !== packetHash || receipt.receivedBytes !== bytes.length) fail("The receipt does not match what was sent");
  try { assertReport(report, packet, packetHash); } catch (cause) { fail(cause.message, cause); }
  if (!MODEL_NAME.test(report.model) || receipt.model !== report.model) fail("The model name");
  if ([receipt.receivedAt, receipt.completedAt].some((t) => typeof t !== "string" || Number.isNaN(Date.parse(t)))) fail("Receipt times");
  if (canonicalJson({ report, receipt }).includes(canaryOf(packet))) fail("The answer repeats the canary");
  if (receipt.reportSha256 !== await sha256Hex(canonicalBytes(report))) fail("The report does not match its receipt");
}

/** Resolves {revokedAt}. After this the service refuses the session. */
export async function revoke(sessionId) {
  const body = JSON.stringify({ sessionId });
  const answer = await call("/revoke", { method: "POST", headers: { "Content-Type": "application/json" }, body });
  if (answer.sessionId !== sessionId || typeof answer.revokedAt !== "string") throw new AgentError("invalid", "Unexpected answer to revoke");
  return { revokedAt: answer.revokedAt };
}

/** Best effort while the page closes. The next page load asks again and only then reports the session as ended. */
export function revokeOnExit(sessionId) {
  fetch(`${AGENT_URL}/revoke`, { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId }) }).catch(() => {});
}
