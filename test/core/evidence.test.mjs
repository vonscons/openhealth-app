import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { buildPacket, canonicalBytes, manifestMessage, sha256Hex, SIGNATURE_SCHEMA } from "../../core/index.js";
import { clearPrepared, describeChanges, savePrepared } from "../../scripts/run-case.mjs";
import { verifyCase } from "../../scripts/verify-case.mjs";

const EVIDENCE = new URL("../../evidence/case-1/", import.meta.url);

/** Works on a copy, with throwaway keys made in memory. */
async function withCopy(fn) {
  const path = mkdtempSync(join(tmpdir(), "openhealth-evidence-"));
  try {
    cpSync(EVIDENCE, path, { recursive: true });
    rmSync(join(path, "signature.json"), { force: true });
    await fn(pathToFileURL(path + "/"), path);
  } finally { rmSync(path, { recursive: true, force: true }); }
}

test("the published evidence passes every check", () => verifyCase(EVIDENCE));

test("a changed log fails", () => withCopy(async (dir, path) => {
  writeFileSync(join(path, "scan.txt"), readFileSync(join(path, "scan.txt"), "utf8") + " ");
  await assert.rejects(verifyCase(dir), /scan\.txt does not match/);
}));

test("a report on the wrong readings fails, even with every hash redone", () => withCopy(async (dir, path) => {
  const load = (n) => JSON.parse(readFileSync(join(path, n), "utf8"));
  const report = load("report.json"), receipt = load("receipt.json"), manifest = load("manifest.json");
  report.findings.reverse();
  const save = async (name, bytes) => {
    writeFileSync(join(path, name), bytes);
    Object.assign(manifest.files.find((f) => f.name === name), { bytes: bytes.length, sha256: await sha256Hex(bytes) });
  };
  await save("report.json", canonicalBytes(report));
  manifest.reportHash = receipt.reportSha256 = await sha256Hex(canonicalBytes(report));
  await save("receipt.json", canonicalBytes(receipt));
  writeFileSync(join(path, "manifest.json"), JSON.stringify(manifest));
  await assert.rejects(verifyCase(dir), /finding 1: must cite/);
}));

test("a prepared packet is replaced only on request", () => withCopy(async (dir, path) => {
  const file = new URL("session/packet.json", dir);
  clearPrepared(file, false); // nothing there yet
  savePrepared(file, "first");
  assert.throws(() => clearPrepared(file, false), /prepared packet is waiting/);
  assert.throws(() => savePrepared(file, "second"), /EEXIST/);
  assert.equal(readFileSync(join(path, "session/packet.json"), "utf8"), "first");
  clearPrepared(file, true);
  savePrepared(file, "second");
}));

test("the change list comes from the data", async () => {
  const vault = JSON.parse(readFileSync(new URL("../../fixtures/OH-SUBJ-002.json", import.meta.url), "utf8"));
  const count = async (v) => Object.fromEntries(describeChanges(v.records, (await buildPacket(v)).packet.leaves).map((c) => [c.change, c.records]));
  assert.deepEqual(await count(vault), { "date replaced by a day number": 211, "drug name replaced by its class": 1, "value replaced": 1 });
  vault.records = vault.records.filter((r) => r.name !== "tirzepatide");
  assert.deepEqual(await count(vault), { "date replaced by a day number": 210 });
});

test("only the agent's signature over this manifest counts", () => withCopy(async (dir, path) => {
  const agent = privateKeyToAccount(generatePrivateKey()), stranger = privateKeyToAccount(generatePrivateKey());
  const { manifestHash } = await verifyCase(dir);
  await assert.rejects(verifyCase(dir, agent.address), /signature\.json is missing/);
  const write = async (signer, claimed, sha256 = manifestHash) => writeFileSync(join(path, "signature.json"), JSON.stringify({
    schema: SIGNATURE_SCHEMA, sha256, address: claimed.address, signature: await signer.signMessage({ message: manifestMessage(sha256) }),
  }));
  await write(agent, agent);
  await verifyCase(dir, agent.address);
  await assert.rejects(verifyCase(dir, stranger.address), /not by the agent/);
  await write(stranger, agent);
  await assert.rejects(verifyCase(dir), /not from the address/);
  await write(agent, agent, "0x" + "1".repeat(64));
  await assert.rejects(verifyCase(dir), /another manifest/);
}));
