import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { admitRecord, deletePassword, loadPassword, passwordsDamaged, readRecordFile, savePassword, saveSealed, useStorage } from "../../web/vault/files.js";
import { sealRecord } from "../../web/vault/seal.js";
import { authorLine } from "../../web/vault/airlock-view.js";
import { addEarlier, createSession as newSession, receiptOf } from "../../web/vault/session.js";

const text = await readFile(new URL("../../fixtures/OH-SUBJ-002.json", import.meta.url), "utf8");
const { air } = await admitRecord(JSON.parse(text));
const bytes = (value) => new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value));
const code = (expected) => (e) => e.code === expected;
const answer = { report: { findings: [] }, receipt: { receivedAt: new Date().toISOString() } };
const agent = (over = {}) => ({
  calls: 0, agentIsUp: async () => true, revoke: async () => ({ revokedAt: "2026-12-26T03:00:00.000Z" }),
  async analyze(_air, _id, { onSent }) { this.calls++; onSent(new Date()); return answer; }, ...over,
});

const approve = async () => ({ approvedAt: new Date() });
const createSession = (packet, a, ask = approve) => newSession(packet, { agent: a, approve: ask });
const both = `${air.packetHash}\n${air.file.hash}`;
/** Make Copy, then Send. */
const go = async (s) => { await s.approve(); return s.send(); };
const approved = async (...args) => { const s = createSession(...args); await s.approve(); assert.equal(s.status, "approved"); return s; };

test("ten presses make one request, and one approval is good for one send", async () => {
  const a = agent(), s = await approved(air, a);
  await Promise.all(Array.from({ length: 10 }, () => s.send()));
  assert.equal(a.calls, 1);
  assert.equal(s.status, "reported");
  await s.send(); await s.approve();
  assert.deepEqual([a.calls, s.status, s.file()], [1, "reported", null]);
});
test("nothing goes out before the approval, not even the file", async () => {
  const a = agent(), s = createSession(air, a);
  await s.send();
  assert.deepEqual([a.calls, s.status, s.file()], [0, "ready", null]);
});
test("agent down: nothing is sent, and the approval is still good", async () => {
  let up = false, asked = 0;
  const a = agent({ agentIsUp: async () => up }), s = await approved(air, a, async () => { asked++; return approve(); });
  await s.send();
  assert.deepEqual([s.status, s.error, s.startedAt, a.calls], ["approved", "offline", null, 0]);
  up = true;
  await s.send();
  assert.deepEqual([s.status, asked, a.calls], ["reported", 1, 1]);
});
test("a copy thrown away during the check is never sent", async () => {
  let answerCheck;
  const a = agent({ agentIsUp: () => new Promise((r) => { answerCheck = r; }) }), s = await approved(air, a);
  const sending = s.send();
  s.abandon();
  answerCheck(true);
  await sending;
  assert.equal(a.calls, 0);
});
test("ten presses ask once, for the packet and the file together", async () => {
  const a = agent(), asked = [];
  let yes;
  const s = createSession(air, a, (hashes) => { asked.push(hashes); return new Promise((r) => { yes = r; }); });
  const asking = Promise.all(Array.from({ length: 10 }, () => s.approve()));
  while (!yes) await new Promise((r) => setTimeout(r));
  await new Promise((r) => setTimeout(r, 50));
  await s.send();
  assert.deepEqual([s.status, a.calls, asked, s.startedAt, s.file()], ["approving", 0, [both], null, null]);
  yes({ approvedAt: new Date() });
  await asking;
  assert.deepEqual([s.status, a.calls, asked.length, s.file()], ["approved", 0, 1, air.file.bytes]);
  await s.send();
  assert.equal(receiptOf(s).packetApprovedAt, s.approvedAt.toISOString());
});
test("no approval, no copy: every refusal fails closed and can be tried again", async () => {
  const no = (code) => async () => { throw Object.assign(new Error(code), { code }); };
  for (const [ask, error] of [[no("cancelled"), "cancelled"], [no("unverified"), "unverified"], [no("setup"), "setup"], [no(undefined), "unverified"], [async () => ({}), "unverified"], [async () => ({ approvedAt: new Date(NaN) }), "unverified"], [undefined, "unverified"]]) {
    const a = agent(), s = newSession(air, { agent: a, approve: ask });
    await go(s);
    assert.deepEqual([s.status, s.error, a.calls, s.startedAt, s.approvedAt, s.file()], ["ready", error, 0, null, null, null]);
  }
});
test("a packet or a file changed before the approval is refused, and later changes don't reach what goes out", async () => {
  const flip = (bytes) => { const out = bytes.slice(); out[100] ^= 1; return out; };
  for (const changed of [{ ...air, bytes: flip(air.bytes) }, { ...air, file: { ...air.file, bytes: flip(air.file.bytes) } }]) {
    let asked = 0;
    const s = createSession(changed, agent(), async () => { asked++; return approve(); });
    await go(s);
    assert.deepEqual([s.error, asked, s.file()], ["changed", 0, null]);
  }
  const copy = { ...air, bytes: air.bytes.slice(), file: { ...air.file, bytes: air.file.bytes.slice() } };
  let sent;
  const b = agent({ analyze: async (outgoing, _id, { onSent }) => { sent = outgoing.bytes; onSent(new Date()); return answer; } });
  const s = await approved(copy, b, async () => { copy.bytes[100] ^= 1; copy.file.bytes[100] ^= 1; return approve(); });
  const taken = s.file();
  assert.deepEqual(taken, air.file.bytes);
  taken[100] ^= 1;
  assert.deepEqual(s.file(), air.file.bytes, "nobody outside can change the session's file");
  await s.send();
  assert.deepEqual(sent, air.bytes, "the session sends its own copy, the one that was approved");
});
test("a copy thrown away while it is checked opens no prompt", async () => {
  let asked = 0;
  const s = createSession(air, agent(), async () => { asked++; return approve(); });
  const real = crypto.subtle.digest;
  crypto.subtle.digest = async function (...args) { const out = await real.apply(crypto.subtle, args); s.abandon(); return out; };
  try { await s.approve(); } finally { delete crypto.subtle.digest; }
  assert.deepEqual([s.status, asked], ["abandoned", 0]);
});
test("a copy thrown away while the device asks is worthless, and the prompt is closed", async () => {
  const a = agent();
  let signal, yes;
  const s = createSession(air, a, (_hashes, options) => { signal = options.signal; return new Promise((r) => { yes = r; }); });
  const asking = s.approve();
  while (!yes) await new Promise((r) => setTimeout(r));
  s.abandon();
  yes({ approvedAt: new Date() });
  await asking; await s.send();
  assert.deepEqual([signal.aborted, a.calls, s.file()], [true, 0, null]);
});
test("an approved copy that is thrown away can't be sent or saved", async () => {
  const a = agent(), s = await approved(air, a);
  s.abandon();
  await s.send();
  assert.deepEqual([a.calls, s.file()], [0, null]);
});
test("a health check that throws counts as down, and the approval is still good", async () => {
  const s = await approved(air, agent({ agentIsUp: async () => { throw new Error("broken"); } }));
  await s.send();
  assert.deepEqual([s.status, s.error], ["approved", "offline"]);
});
test("a copy thrown away between the two hashes of a send ends quietly", async () => {
  const a = agent(), s = await approved(air, a), real = crypto.subtle.digest;
  crypto.subtle.digest = async function (...args) { const out = await real.apply(crypto.subtle, args); s.abandon(); return out; };
  try { await s.send(); } finally { delete crypto.subtle.digest; }
  assert.deepEqual([s.status, a.calls], ["abandoned", 0]);
});
test("an agent that goes down after the send began needs a new approval", async () => {
  let asked = 0, up = false;
  const a = agent({ analyze: async (_a, _i, { onSent }) => { if (!up) throw Object.assign(new Error("down"), { code: "offline", sent: false }); onSent(new Date()); return answer; } });
  const s = createSession(air, a, async () => { asked++; return approve(); });
  await go(s);
  assert.deepEqual([s.status, s.error, s.approvedAt], ["ready", "offline", null]);
  up = true;
  await s.send();
  assert.equal(s.status, "ready");
  await go(s);
  assert.deepEqual([s.status, asked], ["reported", 2]);
});
test("a failed scan of the packet or of the file stops both ways out", async () => {
  for (const bad of [{ ...air, scan: { ok: false } }, { ...air, file: { ...air.file, scan: { ok: false } } }]) {
    const a = agent(), s = createSession(bad, a, () => assert.fail("asked"));
    await assert.rejects(s.approve());
    await s.send();
    assert.deepEqual([a.calls, s.file()], [0, null]);
  }
});
test("a report that arrives after stopping is dropped", async () => {
  let finish;
  const a = agent({ analyze: (_a, _i, { onSent }) => { onSent(new Date()); return new Promise((r) => { finish = () => r(answer); }); } });
  const s = createSession(air, a), sending = go(s);
  while (s.status !== "waiting") await new Promise((r) => setTimeout(r));
  await s.stop();
  finish();
  await sending;
  assert.deepEqual([s.status, s.report], ["stopped", null]);
});
test("a stop the agent does not confirm is never called stopped", async () => {
  let up = false;
  const a = agent({ revoke: async () => { if (!up) throw new Error("offline"); return { revokedAt: "2026-12-26T03:00:00.000Z" }; } });
  const s = createSession(air, a);
  await go(s);
  await s.stop();
  assert.deepEqual([s.status, s.stoppedAt], ["unconfirmed", null]);
  up = true;
  await s.stop();
  assert.equal(s.status, "stopped");
  assert.ok(s.report, "a report already accepted is kept");
});
test("a packet refused as a repeat ends in its own error", async () => {
  const s = createSession(air, agent({ analyze: async () => { throw Object.assign(new Error("used"), { code: "repeat", sent: true }); } }));
  await go(s);
  assert.deepEqual([s.status, s.error, s.isOpen()], ["failed", "repeat", true]);
});
test("an upload nobody confirmed is never called sent", async () => {
  for (const code of ["failed", "timeout"]) {
    const s = createSession(air, agent({ analyze: async () => { throw Object.assign(new Error("lost"), { code, sent: true }); } }));
    await go(s);
    assert.deepEqual([s.status, s.sentAt], ["failed", null]);
    assert.ok(s.startedAt);
    await s.stop();
    assert.equal(s.sentAt, null);
    const receipt = receiptOf(s);
    assert.equal(receipt.sendConfirmed, false);
    assert.ok(!("sentAt" in receipt) && !("bytesSent" in receipt));
    assert.match(receipt.note, /^Up to 17807 bytes may/);
  }
  const s = createSession(air, agent());
  await go(s);
  assert.deepEqual([receiptOf(s).sendConfirmed, receiptOf(s).bytesSent], [true, air.bytes.length]);
});
test("stopping during the upload leaves the send unconfirmed", async () => {
  const s = createSession(air, agent({ analyze: () => new Promise(() => {}) }));
  go(s);
  while (s.status !== "sending") await new Promise((r) => setTimeout(r));
  await s.stop();
  assert.deepEqual([s.status, s.sentAt, receiptOf(s).sendConfirmed], ["stopped", null, false]);
});
test("earlier sends remember what was confirmed", () => {
  const at = new Date();
  assert.equal(addEarlier(null, { size: 5, sentAt: null, startedAt: null }), null);
  const one = addEarlier(null, { size: 5, sentAt: null, startedAt: at });
  assert.deepEqual([one.confirmed, one.count], [false, 1]);
  const two = addEarlier(one, { size: 5, sentAt: at, startedAt: at });
  assert.deepEqual([two.confirmed, two.allConfirmed, two.count], [true, false, 2]);
});
test("a retry with the same packet has a new session and the same fingerprint", () => {
  const a = createSession(air, agent()), b = createSession(air, agent());
  assert.notEqual(a.id, b.id);
  assert.equal(a.packetHash, b.packetHash);
});
test("files are told apart", async () => {
  assert.equal((await readRecordFile(bytes(text))).vault.handle, "OH-SUBJ-002");
  assert.ok((await readRecordFile(await sealRecord(JSON.parse(text), "correct horse battery"))).sealed);
  await assert.rejects(readRecordFile(bytes("%PDF-1.7")), code("format"));
  await assert.rejects(readRecordFile(bytes({ resourceType: "Bundle" })), code("real"));
  await assert.rejects(readRecordFile(bytes({ synthetic: true })), code("format"));
  await assert.rejects(readRecordFile(bytes({ schema: "openhealth.vault/1", synthetic: true, records: [] })), code("format"));
});
test("storage: bytes that are not text aren't saved, and unreadable passwords are left alone", () => {
  const kept = new Map();
  useStorage({ local: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) } });
  try {
    assert.equal(saveSealed(new Uint8Array([0xff, 0xfe])), false);
    assert.equal(kept.size, 0);
    assert.equal(savePassword("a", { data: "x" }), true);
    assert.deepEqual([loadPassword("a"), passwordsDamaged()], [{ data: "x" }, false]);
    for (const bad of ["{broken", "null", "[]", "7"]) {
      kept.set("openhealth-passwords", bad);
      assert.deepEqual([passwordsDamaged(), savePassword("b", {}), loadPassword("a")], [true, false, null]);
      deletePassword("a");
      assert.equal(kept.get("openhealth-passwords"), bad);
    }
  } finally { useStorage({ get local() { return localStorage; }, get session() { return sessionStorage; } }); }
});
test("the author line blames the model only when it was asked", () => {
  const line = (model, ...sizes) => authorLine({ report: { model, findings: sizes.map((n) => ({ leafIds: Array(n).fill("L001") })) } });
  assert.match(line("no model", 1, 1), /There was nothing to compare, so fixed rules wrote this\.$/);
  assert.match(line("no model", 2, 2), /Fixed rules wrote this\.$/);
  assert.match(line("claude-haiku-5-5", 2), /Written by claude-haiku-5-5\.$/);
});
