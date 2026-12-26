import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { after, before, test } from "node:test";
import { analyze as runAgent, citationProblems, computeFacts } from "../../agent/analyze.mjs";
import { createAgent } from "../../agent/server.mjs";
import { buildPacket, canonicalBytes, reportProblems, sha256Hex } from "../../core/index.js";

const vault = JSON.parse(readFileSync(new URL("../../fixtures/OH-SUBJ-002.json", import.meta.url), "utf8"));
const { packet, bytes, packetHash, canary } = await buildPacket(vault);
const good = JSON.stringify({ findings: computeFacts(packet).map((f) => ({ text: `${f.marker} was ${f.first.value}, then ${f.last.value}.`, leafIds: [f.first.leafId, f.last.leafId] })) });

let ask, url, id = 0;
const server = createAgent({ ask: (...args) => ask(...args) }); // stands in for the model only
before(async () => { await new Promise((r) => server.listen(0, "127.0.0.1", r)); url = `http://127.0.0.1:${server.address().port}`; });
after(() => server.close());
const session = () => `test-session-${String(++id).padStart(6, "0")}`;
const post = async (path, body, headers = {}) => {
  const res = await fetch(url + path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body });
  return { status: res.status, body: await res.json() };
};
const analyze = (s, body = bytes, headers = {}) => post("/analyze", body, { "X-Session-Id": s, ...headers });

test("the receipt hash is the hash of the bytes sent, and the canary never reaches the model", async () => {
  const seen = [];
  ask = async (system, prompt) => { seen.push(system, prompt); return { model: "test-model", text: good }; };
  const { status, body } = await analyze(session());
  assert.equal(status, 200);
  assert.equal(body.receipt.receivedSha256, packetHash);
  assert.equal(body.receipt.receivedBytes, bytes.length);
  assert.equal(body.receipt.reportSha256, await sha256Hex(canonicalBytes(body.report)));
  assert.equal(body.report.model, "test-model");
  assert.ok(!(seen.join() + JSON.stringify(body)).includes(canary));
});

test("without a model the rules write the report, labelled \"no model\"", async () => {
  ask = async () => { throw Object.assign(new Error("spawn"), { code: "ENOENT" }); };
  const { status, body } = await analyze(session());
  assert.equal(status, 200);
  assert.equal(body.report.model, "no model");
  assert.equal(body.receipt.model, "no model");
  assert.deepEqual(reportProblems(body.report, packet, packetHash), []);
  assert.equal(body.chat.at(-1).role, "fallback");
});

test("an invented number is rejected, logged and never reaches the report", async () => {
  ask = async () => ({ model: "test-model", text: good.replace("1.85", "1.11") });
  const { body } = await analyze(session());
  assert.equal(body.report.model, "no model");
  assert.ok(!JSON.stringify(body.report).includes("1.11"));
  assert.equal(body.chat.filter((c) => c.role === "validator").length, 2);
});

test("a finding that cites another pair of readings is rejected", async () => {
  const middle = packet.leaves.filter((l) => l.name === "HOMA-IR")[2], findings = JSON.parse(good).findings;
  findings[0] = { text: `HOMA-IR was 3.33, then ${middle.value}.`, leafIds: [findings[0].leafIds[0], middle.id] };
  assert.match(citationProblems(findings, packet).join(), /finding 1: must cite/);
  ask = async () => ({ model: "test-model", text: JSON.stringify({ findings }) });
  const { body } = await analyze(session());
  assert.equal(body.report.model, "no model");
  assert.match(body.chat.find((c) => c.role === "validator").content, /must cite/);
});

test("a wrong day is sent back to the model, and the second answer is used", async () => {
  const bad = JSON.parse(good);
  bad.findings[0].text = "HOMA-IR was 3.33 on day 0, then 1.85 on day 44.";
  const answers = [JSON.stringify(bad), good];
  ask = async () => ({ model: "test-model", text: answers.shift() });
  const { body } = await analyze(session());
  assert.equal(body.report.model, "test-model");
  assert.match(body.chat.find((c) => c.role === "validator").content, /day 44 is not a cited day/);
});

test("a session is good for one packet, and a refused packet does not use it up", async () => {
  ask = async () => ({ model: "test-model", text: good });
  const s = session();
  assert.equal((await analyze(s, "{}")).status, 400);
  assert.equal((await analyze(s)).status, 200);
  assert.deepEqual(await analyze(s), { status: 409, body: { error: "This session was already used. Start a new one" } });
});

test("at the session limit new sessions are refused and revoked ones stay revoked", async () => {
  const small = createAgent({ ask: async () => ({ model: "test-model", text: good }), maxSessions: 2 });
  await new Promise((r) => small.listen(0, "127.0.0.1", r));
  const full = url;
  url = `http://127.0.0.1:${small.address().port}`;
  try {
    const [a, b, c] = [session(), session(), session()];
    const revoke = (s) => post("/revoke", JSON.stringify({ sessionId: s }));
    assert.equal((await revoke(a)).status, 200);
    assert.equal((await analyze(b)).status, 200);
    assert.equal((await analyze(c)).status, 503);
    assert.equal((await revoke(b)).status, 200);
    assert.equal((await revoke(c)).status, 200);
    assert.deepEqual([(await analyze(a)).status, (await analyze(b)).status, (await analyze(c)).status], [403, 403, 503]);
  } finally { url = full; small.close(); }
});

test("a first value of 0 gives no percentage", async () => {
  const copy = structuredClone(packet);
  copy.leaves.find((l) => l.name === "HOMA-IR").value = 0;
  const { report } = await runAgent(copy, packetHash, { ask: async () => { throw new Error("off"); } });
  assert.equal(report.findings[0].text, "HOMA-IR went from 0 to 1.85 index between day 0 and day 96, higher.");
});

test("revoke stops a running analysis and blocks the session for good", async () => {
  let stopped = false, begun;
  const started = new Promise((r) => { begun = r; });
  ask = (system, prompt, signal) => new Promise((_, reject) => {
    begun();
    signal.addEventListener("abort", () => { stopped = true; reject(new Error("aborted")); });
  });
  const s = session(), running = analyze(s);
  await started;
  assert.equal((await analyze(s)).status, 409);
  assert.equal((await post("/revoke", JSON.stringify({ sessionId: s }))).status, 200);
  assert.deepEqual(await running, { status: 403, body: { error: "Consent revoked" } });
  assert.ok(stopped);
  ask = async () => assert.fail("the model was asked after revocation");
  assert.equal((await analyze(s)).status, 403);
});

test("bad packets, sessions, origins and hosts are refused", async () => {
  ask = async () => assert.fail("the model was asked");
  const changed = structuredClone(packet);
  changed.leaves[0].value = 1;
  assert.equal((await analyze(session(), canonicalBytes(changed))).status, 400);
  assert.equal((await analyze(session(), JSON.stringify(packet, null, 1))).status, 400);
  assert.equal((await analyze(session(), "{")).status, 400);
  assert.equal((await analyze("short")).status, 400);
  assert.equal((await analyze(session(), bytes, { Origin: "https://evil.example" })).status, 403);
  assert.equal((await analyze(session(), bytes, { "Content-Type": "text/plain" })).status, 415);
  assert.equal((await analyze(session(), Buffer.alloc(1_000_001))).status, 413);
  const status = await new Promise((resolve, reject) => // fetch cannot set Host
    request(url + "/health", { headers: { Host: "evil.example" } }, (r) => { r.resume(); resolve(r.statusCode); }).on("error", reject).end());
  assert.equal(status, 403);
});

test("an unexpected error is logged by its name only, never with words from the packet", async () => {
  const vaultWithLongName = structuredClone(vault);
  const long = `Marker ${"x".repeat(700)}`; // too long for a sentence, so even the fixed rules can't write one
  vaultWithLongName.records = vaultWithLongName.records.filter((r) => r.name === "HOMA-IR").map((r) => ({ ...r, name: long }));
  const lines = [], real = console.error;
  console.error = (...args) => lines.push(args.join(" "));
  ask = async () => { throw new Error("off"); };
  try { assert.equal((await analyze(session(), (await buildPacket(vaultWithLongName)).bytes)).status, 500); } finally { console.error = real; }
  assert.deepEqual(lines, ["Agent error: Error"]);
});
