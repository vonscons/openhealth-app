// One session, one send. Holds the rules the screens rely on; knows nothing about the page.
import { sha256Hex } from "../../core/index.js";
import { newSessionId } from "./airlock-view.js";
import { WORDS } from "./words.js";

/** Adds a finished session to the facts kept about earlier sends. `confirmed` is about the last one, `allConfirmed` about every one. */
export function addEarlier(earlier, { size, sentAt, startedAt }) {
  if (!startedAt && !sentAt) return earlier;
  const confirmed = sentAt != null;
  return { size, at: sentAt ?? startedAt, confirmed, count: (earlier?.count ?? 0) + 1, allConfirmed: confirmed && (earlier?.allConfirmed ?? true) };
}

/** What the patient keeps about one send. An upload the browser never confirmed is not called sent. */
export function receiptOf(session) {
  const send = session.sentAt
    ? { sendConfirmed: true, bytesSent: session.size, sentAt: session.sentAt.toISOString() }
    : { sendConfirmed: false, note: `${WORDS.mayHaveReached(`${session.size} bytes`)}.`, sendStartedAt: session.startedAt?.toISOString() ?? null };
  return {
    sessionId: session.id, packetFingerprint: session.packetHash, packetApprovedAt: session.approvedAt?.toISOString() ?? null, ...send, stoppedAt: session.stoppedAt?.toISOString() ?? null,
    stopConfirmed: session.status === "stopped", reportAccepted: session.report !== null, agentReceipt: session.receipt,
  };
}

/**
 * status: ready -> approving -> approved -> checking -> sending -> waiting -> reported or failed
 *         any state after sending -> stopping -> stopped or unconfirmed
 * `startedAt` is when sending began. `sentAt` stays null until the browser or the agent's receipt confirms the whole packet went out.
 * The session keeps its own copy of the packet and of the file. Those copies are what gets hashed, approved, sent and saved.
 * One approval covers both hashes. It is good for one send, and it ends when the session is abandoned.
 * `agent` is the module agent.js, or a stand-in with the same functions.
 * `approve(hashes, {signal})` asks the patient on this device and throws unless they approved exactly these two.
 */
export function createSession(air, { agent, approve, onChange = () => {} }) {
  const abort = new AbortController();
  const refuse = (code) => { throw Object.assign(new Error("Not approved"), { code }); };
  const matches = async () => {
    const { bytes } = outgoing, text = file; // held here, because abandon() may let go of both between the two hashes
    return await sha256Hex(bytes) === session.packetHash && await sha256Hex(text) === session.fileHash;
  };
  let outgoing = { packet: air.packet, packetHash: air.packetHash, scan: air.scan, bytes: air.bytes.slice() }; // let go on stop, together with the canary inside it
  let file = air.file.bytes.slice();
  const session = {
    id: newSessionId(), status: "ready", error: null, size: air.bytes.length, packetHash: air.packetHash, fileHash: air.file.hash,
    approvedAt: null, startedAt: null, sentAt: null, stoppedAt: null, report: null, receipt: null, stopRequested: false,
    isOpen: () => ["sending", "waiting", "reported", "failed"].includes(session.status),
  };
  const set = (changes) => { Object.assign(session, changes); onChange(session); };

  /** Asks once, for the packet and the file together. Both scans must be clean before the device asks. */
  session.approve = async () => {
    if (session.status !== "ready") return;
    if (!outgoing.scan.ok || !air.file.scan.ok) throw new Error("The scan found personal data, so nothing may leave");
    set({ status: "approving", error: null });
    let approvedAt;
    try {
      if (!await matches()) refuse("changed");
      if (session.status !== "approving") return; // no prompt for a copy that was thrown away
      ({ approvedAt } = await approve(`${session.packetHash}\n${session.fileHash}`, { signal: abort.signal }));
      if (session.status !== "approving") return;
      if (!(approvedAt instanceof Date) || Number.isNaN(approvedAt.getTime())) refuse("unverified");
      if (!await matches()) refuse("changed");
    } catch (e) {
      if (session.status === "approving") set({ status: "ready", error: e.code ?? "unverified" });
      return;
    }
    if (session.status === "approving") set({ status: "approved", approvedAt });
  };
  /** The approved file, or null. It answers at once, because a browser accepts a save only right after a click. */
  session.file = () => (session.status === "approved" ? file.slice() : null);

  session.send = async () => {
    if (session.status !== "approved") return;
    set({ status: "checking", error: null });
    let up = false;
    try { up = await agent.agentIsUp(); } catch { /* no answer counts as down */ }
    if (session.status !== "checking") return; // abandoned meanwhile
    if (!up) return set({ status: "approved", error: "offline" }); // nothing left the device, so the approval is still unused
    const same = await matches();
    if (session.status !== "checking") return;
    if (!same) return set({ status: "ready", error: "changed", approvedAt: null });
    set({ status: "sending", startedAt: new Date() });
    try {
      const { report, receipt } = await agent.analyze(outgoing, session.id, {
        signal: abort.signal, onSent: (at) => { if (!session.stopRequested) set({ status: "waiting", sentAt: at }); },
      });
      if (session.stopRequested) return; // too late: access is already stopped
      set({ status: "reported", report, receipt, sentAt: session.sentAt ?? new Date(receipt.receivedAt) });
    } catch (e) {
      if (session.stopRequested) return;
      if (e.code === "offline" && !e.sent) return set({ status: "ready", error: "offline", approvedAt: null, startedAt: null });
      set({ status: "failed", error: ["invalid", "repeat"].includes(e.code) ? e.code : "failed" });
    }
  };

  /** For a copy that is thrown away before it is sent. */
  session.abandon = () => { if (["ready", "approving", "approved", "checking"].includes(session.status)) { session.status = "abandoned"; abort.abort(); outgoing = file = null; } };

  /** Stops local work at once, then asks the agent to refuse the session. */
  session.stop = async () => {
    if (!session.isOpen() && session.status !== "unconfirmed") return;
    set({ status: "stopping", stopRequested: true });
    abort.abort();
    outgoing = file = null;
    try { set({ status: "stopped", stoppedAt: new Date((await agent.revoke(session.id)).revokedAt) }); }
    catch { set({ status: "unconfirmed" }); }
  };
  return session;
}
