// Runs Case #1 once, for real, and writes its evidence. All data is synthetic.
//   npm run case                      rehearsal: new packet, kept in memory only
//   npm run case -- --prepare         real case, step 1: makes the packet, prints its fingerprint, sends nothing
//   npm run case -- --keep-packet     real case, step 2, after the hire: sends exactly that packet
// A prepared packet is never replaced by accident, because without it the fingerprint on chain can never be matched:
//   --discard-prepared-packet         with --prepare or a rehearsal: throws the prepared packet away first
//   --replace-evidence                with --keep-packet: runs again although this packet already has evidence
// The unredacted packet stays in .session/, which git ignores. Its SHA-256 is what the patient puts on chain.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import {
  assertPacket, assertReport, buildPacket, canonicalBytes, canonicalJson, CANARY_LABEL, identityTerms, MANIFEST_SCHEMA, redactPacket,
  scanOutbound, sha256Hex, splitIdentity,
} from "../core/index.js";

const ROOT = new URL("../", import.meta.url);
const OUT = new URL("evidence/case-1/", ROOT);
const PACKET_FILE = new URL(".session/packet.json", ROOT);
const REVOKE_AFTER_MS = 1500;

const now = () => new Date().toISOString();
const utf8 = (text) => new TextEncoder().encode(text);
const lines = (rows) => rows.map((r) => canonicalJson(r) + "\n").join("");
function must(ok, message) { if (!ok) throw new Error(message); }

async function startAgent() {
  const child = spawn(process.execPath, ["agent/server.mjs"], { cwd: ROOT, env: { ...process.env, PORT: "0" }, stdio: ["ignore", "pipe", "inherit"] });
  for await (const line of createInterface({ input: child.stdout })) {
    const url = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (url) return { url, stop: () => child.kill() };
  }
  throw new Error("The agent did not start");
}

const analyze = (url, sessionId, body) =>
  fetch(`${url}/analyze`, { method: "POST", headers: { "Content-Type": "application/json", "X-Session-Id": sessionId }, body });
const revoke = (url, sessionId) =>
  fetch(`${url}/revoke`, { method: "POST", headers: { "Content-Type": "application/json" }, body: canonicalJson({ sessionId }) });

/** Throws if a prepared packet is waiting, unless it is to be thrown away. */
export function clearPrepared(file, discard) {
  if (!existsSync(file)) return;
  must(discard, "A prepared packet is waiting in .session/packet.json. If the patient hired with it, run: npm run case -- --keep-packet. To throw it away, add --discard-prepared-packet.");
  rmSync(file);
}
/** "wx" fails if the file appeared in the meantime. */
export function savePrepared(file, bytes) {
  mkdirSync(new URL("./", file), { recursive: true, mode: 0o700 });
  writeFileSync(file, bytes, { mode: 0o600, flag: "wx" });
}

async function loadPrepared() {
  must(existsSync(PACKET_FILE), "No prepared packet. Run: npm run case -- --prepare");
  const bytes = new Uint8Array(readFileSync(PACKET_FILE));
  const packet = JSON.parse(new TextDecoder().decode(bytes));
  await assertPacket(packet);
  return { packet, bytes, packetHash: await sha256Hex(bytes), canary: packet.leaves.at(-1).value };
}

/** Compares each vault record with the leaf that was sent, so the log states what really changed. Never repeats a value. */
export function describeChanges(records, leaves) {
  const count = (test) => records.filter((r, i) => test(r, leaves[i])).length;
  return [
    { change: "date replaced by a day number", records: count((r, l) => !("collectedAt" in l) && Number.isInteger(l.day)) },
    { change: "drug name replaced by its class", records: count((r, l) => r.kind === "medication" && r.name !== l.name) },
    { change: "other name replaced", records: count((r, l) => r.kind !== "medication" && r.name !== l.name) },
    { change: "value replaced", records: count((r, l) => r.value !== l.value) },
  ].filter((c) => c.records);
}

/** A separate session, so it cannot touch the case itself: consent ends while the agent works, and the agent must stop. */
async function revocationTest(url, vault) {
  const { bytes } = await buildPacket(vault);
  must(scanOutbound(bytes, vault).ok, "The scan found identity in the revocation test packet");
  const sessionId = randomUUID(), log = [];
  const note = (event, extra) => log.push({ at: now(), event, sessionId, ...extra });
  note("analyze sent", { sha256: await sha256Hex(bytes), bytes: bytes.length });
  const pending = analyze(url, sessionId, bytes);
  await sleep(REVOKE_AFTER_MS);
  const revoked = await revoke(url, sessionId);
  note("revoke answered", { status: revoked.status, body: await revoked.json() });
  const first = await pending;
  note("running analyze answered", { status: first.status, body: await first.json() });
  const second = await analyze(url, sessionId, bytes);
  note("new analyze answered", { status: second.status, body: await second.json() });
  must(revoked.status === 200 && first.status === 403 && second.status === 403, "The agent did not stop after revocation");
  return log;
}

function scanTranscript({ at, packetHash, scan, prompts, control }) {
  const row = (f, s, m, b) => `${f.padEnd(24)}${String(s).padStart(9)}${String(m).padStart(9)}${String(b).padStart(7)}`;
  return [
    "OpenHealth automated identity scan. Synthetic data, no real person.",
    `Time: ${at}`,
    "Method: exact text match, case ignored, against every identity value in the patient's own vault,",
    "        plus general patterns for email addresses, phone numbers and full dates.",
    "",
    "1. The packet sent to the agent",
    `   SHA-256 ${packetHash}`,
    `   ${scan.scannedBytes} bytes, ${scan.searched} searches`,
    "",
    row("Field", "Searched", "Matches", "Bytes"),
    ...scan.fields.map((f) => row(f.field, f.searched, f.matches, f.bytes)),
    "",
    `   Result: ${scan.ok ? "PASS" : "FAIL"}, ${scan.leakedBytes} B of identity found`,
    "",
    "2. The text the agent sent to the model (full text in chat.jsonl)",
    `   ${prompts.scannedBytes} bytes, ${prompts.searched} searches`,
    `   Result: ${prompts.ok ? "PASS" : "FAIL"}, ${prompts.leakedBytes} B of identity found`,
    "",
    "3. Control: the same scan on a copy of the packet with the synthetic name added. It was never sent.",
    `   Result: ${control.ok ? "PASS, so the scan is broken" : "FAIL as expected, so the scan can catch a leak"}, ${control.leakedBytes} B of identity found`,
    "",
    "Limits: the scan finds values the vault knows, written as they are. It does not find misspelled,",
    "encoded or unknown identity. The packet carries only clinical fields picked by name.",
    "",
  ].join("\n");
}

async function main() {
  const args = process.argv.slice(2);
  const known = ["--prepare", "--keep-packet", "--discard-prepared-packet", "--replace-evidence"];
  const [prepare, keep, discard, replace] = known.map((k) => args.includes(k));
  must(args.every((a) => known.includes(a)) && !(prepare && keep) && !(discard && keep) && !(replace && !keep),
    "Usage: npm run case [-- --prepare | --keep-packet] [--discard-prepared-packet | --replace-evidence]");
  must(!existsSync(new URL("signature.json", OUT)), "evidence/case-1 is already signed. Move signature.json away first if you really want a new run.");
  const vault = JSON.parse(readFileSync(new URL("fixtures/OH-SUBJ-002.json", ROOT), "utf8"));
  if (!keep) clearPrepared(PACKET_FILE, discard);
  const { packet, bytes, packetHash, canary } = await (keep ? loadPrepared() : buildPacket(vault));
  const old = new URL("manifest.json", OUT);
  must(!keep || replace || !existsSync(old) || JSON.parse(readFileSync(old, "utf8")).packetHash !== packetHash,
    "This packet already has evidence. A new run would write another report, with another hash than the one delivered on chain. If nothing is delivered yet, add --replace-evidence.");

  // The gate: nothing is sent unless the scan of these exact bytes passes.
  const scannedAt = now();
  const scan = scanOutbound(bytes, vault);
  must(scan.ok, "The scan found identity in the packet. Nothing was sent.");
  const control = scanOutbound(canonicalBytes({ ...packet, planted: vault.identity.fullName }), vault);
  must(!control.ok, "The scan missed a planted name");

  if (prepare) {
    savePrepared(PACKET_FILE, bytes);
    console.log(`Packet fingerprint for the hire step: ${packetHash}\nScan passed, nothing sent. The packet is in .session/packet.json. Never publish it.\nAfter the hire: npm run case -- --keep-packet`);
    return;
  }

  const agent = await startAgent();
  try {
    const { identity, clinical } = splitIdentity(vault);
    const published = await redactPacket(packet);
    const sessionId = randomUUID();
    const wire = [{
      at: now(), event: "held back", note: "Field names only. The identity values never left the vault.",
      identityFields: Object.keys(identity), recordFields: ["collectedAt", "author", "organization", "verification"],
      changed: describeChanges(vault.records, packet.leaves), records: clinical.length,
    }];
    wire.push({
      at: now(), event: "request", direction: "Airlock to agent", method: "POST", path: "/analyze", sessionId, sha256: packetHash, bytes: bytes.length,
      canary: `${CANARY_LABEL} (label only, the secret value is redacted)`,
      note: "sha256 and bytes describe what was sent. publishedCopy is not that text: the last leaf held a secret value when sent, and only its hash is shown here.",
      publishedCopy: published,
    });
    const res = await analyze(agent.url, sessionId, bytes);
    const answer = new Uint8Array(await res.arrayBuffer());
    must(res.status === 200, `The agent answered ${res.status}: ${new TextDecoder().decode(answer)}`);
    const { report, receipt, chat } = JSON.parse(new TextDecoder().decode(answer));
    wire.push({ at: now(), event: "response", direction: "agent to Airlock", status: res.status, sha256: await sha256Hex(answer), bytes: answer.length, contents: "report.json, receipt.json and chat.jsonl" });

    // The Airlock trusts nothing the agent says about itself.
    const reportBytes = canonicalBytes(report), reportHash = await sha256Hex(reportBytes);
    must(receipt.receivedSha256 === packetHash && receipt.receivedBytes === bytes.length, "The agent received other bytes than the Airlock sent");
    must(receipt.reportSha256 === reportHash, "The receipt names another report");
    assertReport(report, packet, packetHash);
    const sent = chat.filter((c) => c.role === "system" || c.role === "user").map((c) => c.content).join("\n");
    const prompts = scanOutbound(utf8(sent), vault);
    must(prompts.ok, "The scan found identity in the text sent to the model");
    must(!sent.includes(canary), "The canary reached the model");

    const files = {
      "wire.jsonl": utf8(lines(wire)),
      "scan.txt": utf8(scanTranscript({ at: scannedAt, packetHash, scan, prompts, control })),
      "chat.jsonl": utf8(lines(chat)),
      "report.json": reportBytes,
      "receipt.json": canonicalBytes(receipt),
      "revocation-test.jsonl": utf8(lines(await revocationTest(agent.url, vault))),
    };
    const labs = vault.records.filter((r) => r.kind === "lab");
    const manifest = {
      schema: MANIFEST_SCHEMA, case: 1, caseHandle: packet.handle, synthetic: true, createdAt: now(), packetHash, merkleRoot: packet.merkleRoot, reportHash,
      model: report.model, counts: { labs: labs.length, labDates: new Set(labs.map((r) => r.collectedAt)).size, leaves: packet.leaves.length, packetBytes: bytes.length },
      files: await Promise.all(Object.entries(files).map(async ([name, b]) => ({ name, bytes: b.length, sha256: await sha256Hex(b) }))),
    };
    files["manifest.json"] = utf8(JSON.stringify(manifest, null, 2) + "\n");

    // Last look before anything is written: no canary and no identity value in any file. The run's own timestamps are allowed.
    for (const [name, b] of Object.entries(files)) {
      const text = new TextDecoder().decode(b);
      must(!text.includes(canary), `The canary is in ${name}`);
      must(!scanOutbound(b, vault).fields.some((f) => f.matches && f.field !== "full date pattern"), `Identity found in ${name}`);
    }
    mkdirSync(OUT, { recursive: true });
    for (const [name, b] of Object.entries(files)) writeFileSync(new URL(name, OUT), b);
    console.log([
      `Packet  ${packetHash}  ${bytes.length} bytes, ${packet.leaves.length} leaves`, `Receipt ${receipt.receivedSha256}  same bytes`,
      `Report  ${reportHash}  ${report.findings.length} findings, model: ${report.model}`,
      `Scan    ${scan.searched} searches, ${identityTerms(vault).length} identity values and 3 patterns, ${scan.leakedBytes} B found`,
      keep ? "Wrote evidence/case-1 for the prepared packet. Never publish .session/packet.json." : "Wrote evidence/case-1. This was a rehearsal: its packet is not kept.",
    ].join("\n"));
  } finally {
    agent.stop();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((e) => { console.error(`FAILED: ${e.message}`); process.exitCode = 1; });
