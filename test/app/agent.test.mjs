import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, test } from "node:test";
import { createAgent } from "../../agent/server.mjs";
import { canaryOf } from "../../core/index.js";
import { AGENT_URL, analyze, revoke } from "../../web/vault/agent.js";
import { dateOf, newSessionId, prepareAirlock, prettyPacket, restoreDates, sourcesOf } from "../../web/vault/airlock-view.js";

const vault = JSON.parse(await readFile(new URL("../../fixtures/OH-SUBJ-002.json", import.meta.url)));
const air = await prepareAirlock(vault);

// The real service code on a free port, with a stub in place of the model.
let ask = async () => { throw new Error("no model in tests"); };
const server = createAgent({ ask: (...args) => ask(...args) });
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const base = `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
let rewrite = (body) => body;
globalThis.fetch = async (url, init) => {
  const response = await realFetch(url.replace(AGENT_URL, base), init);
  return new Response(rewrite(await response.text()), { status: response.status });
};
// Node has no XMLHttpRequest. This stand-in covers the parts the app uses.
globalThis.XMLHttpRequest = class {
  upload = {}; headers = {}; stop = new AbortController();
  open(method, url) { Object.assign(this, { method, url }); }
  setRequestHeader(name, value) { this.headers[name] = value; }
  abort() { this.stop.abort("abort"); }
  async send(body) {
    const timer = setTimeout(() => this.stop.abort("timeout"), this.timeout);
    try {
      const pending = fetch(this.url, { method: this.method, headers: this.headers, body, signal: this.stop.signal });
      this.upload.onload();
      const response = await pending;
      this.status = response.status;
      this.responseText = await response.text();
      this.onload();
    } catch { ({ abort: this.onabort, timeout: this.ontimeout })[this.stop.signal.reason]?.() ?? (this.stop.signal.aborted || this.onerror()); } finally { clearTimeout(timer); }
  }
};
after(() => { globalThis.fetch = realFetch; server.close(); });
const code = (expected) => (e) => e.code === expected;

test("the packet passes the scan and pairs every record with its leaf", () => {
  assert.equal(air.scan.ok, true);
  assert.equal(air.rows.length, vault.records.length);
  assert.equal(air.packet.leaves.length, vault.records.length + 1);
  for (const { record, leaf } of air.rows) assert.equal(leaf.kind, record.kind);
});
test("nothing prepared for display holds the canary", () => {
  const canary = air.packet.leaves.at(-1).value;
  assert.ok(!prettyPacket(air.shown).includes(canary));
  assert.equal(JSON.parse(prettyPacket(air.shown)).leaves.at(-1).value, "hidden");
  assert.ok(!JSON.stringify(air.rows).includes(canary));
});
test("a report comes back checked, with sources and dates", async () => {
  const { report, receipt } = await analyze(air, newSessionId());
  assert.equal(receipt.receivedSha256, air.packetHash);
  for (const f of report.findings) {
    assert.ok(sourcesOf(f, air.rows).every((r) => r?.record));
    assert.doesNotMatch(restoreDates(f.text, air.dayZero), /\bday \d/i);
  }
  assert.equal(dateOf(air.dayZero, 0), air.dayZero);
  assert.equal(restoreDates("From day 0 to day 96, over 96 days", "2026-08-14"), "From 14 Aug 2026 to 18 Nov 2026, over 96 days");
  assert.equal(restoreDates("between days 0 and 96", "2026-08-14"), "between 14 Aug 2026 and 18 Nov 2026");
});
test("a changed report or receipt is refused", async () => {
  for (const edit of [
    (a) => { a.report.findings[0].text += " 999"; },
    (a) => { a.report.findings[0].values[0] += 1; },
    (a) => { a.receipt.receivedSha256 = "0x00"; },
    (a) => { a.receipt.reportSha256 = "0x00"; },
    (a) => { a.receipt.sessionId = "another-session-000"; },
    (a) => { a.report.model = a.receipt.model = "Dr. Example, who says more"; },
    (a) => { a.receipt.note = "extra"; },
  ]) {
    rewrite = (body) => { const a = JSON.parse(body); edit(a); return JSON.stringify(a); };
    await assert.rejects(analyze(air, newSessionId()), code("invalid"));
  }
  rewrite = (body) => body;
});
test("an answer that cites or repeats the canary is refused for that reason", async () => {
  const canary = canaryOf(air.packet), leaf = air.packet.leaves.find((l) => l.kind === "session");
  assert.match(canary, /^[0-9a-f]{32}$/);
  for (const [edit, why] of [
    [(a) => { a.report.findings[0].leafIds[1] = leaf.id; a.report.findings[0].values[1] = canary; }, /L212 is not in the packet/],
    [(a) => { a.report.model = a.receipt.model = canary; }, /repeats the canary/],
  ]) {
    rewrite = (body) => { const a = JSON.parse(body); edit(a); return JSON.stringify(a); };
    await assert.rejects(analyze(air, newSessionId()), why);
  }
  rewrite = (body) => body;
});
test("stopping twice succeeds and keeps the first time", async () => {
  const id = newSessionId();
  await analyze(air, id);
  assert.deepEqual(await revoke(id), await revoke(id));
});
test("a repeated session is reported as a repeat", async () => {
  const id = newSessionId();
  await analyze(air, id);
  await assert.rejects(analyze(air, id), code("repeat"));
});
test("an entry that poses as the canary is refused", async () => {
  await assert.rejects(prepareAirlock({ ...vault, records: [...vault.records, { ...vault.records[0], kind: "session" }] }), /canary/);
});
test("revoke stops a running analysis and blocks the session", async () => {
  ask = (_s, _p, signal) => new Promise((_, no) => signal.addEventListener("abort", () => no(signal.reason)));
  const id = newSessionId();
  const running = assert.rejects(analyze(air, id), code("revoked"));
  await new Promise((r) => setTimeout(r, 100));
  assert.match((await revoke(id)).revokedAt, /^\d{4}-/);
  await running;
  await assert.rejects(analyze(air, id), code("revoked"));
});
test("a slow or stopped service gives a clear code", async () => {
  await assert.rejects(analyze(air, newSessionId(), { timeout: 100 }), code("timeout"));
  const stop = new AbortController();
  const p = assert.rejects(analyze(air, newSessionId(), { signal: stop.signal }), code("cancelled"));
  stop.abort();
  await p;
});
