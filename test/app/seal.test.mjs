import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { canonicalBytes } from "../../core/index.js";
import { FILE_FORMAT, openRecord, PBKDF2_ITERATIONS, sealRecord } from "../../web/vault/seal.js";

const record = JSON.parse(await readFile(new URL("../../fixtures/OH-SUBJ-002.json", import.meta.url)));
const PASS = "correct horse battery";
const sealed = await sealRecord(record, PASS);
const parse = (bytes) => JSON.parse(new TextDecoder().decode(bytes));
const code = (expected) => (e) => e.code === expected;

test("round trip returns the same record", async () => assert.deepEqual(await openRecord(sealed, PASS), record));

test("the file holds no readable part of the record", () => {
  const text = new TextDecoder().decode(sealed);
  for (const value of [...Object.values(record.identity), "Fasting Glucose", "OH-SUBJ-002"]) assert.ok(!text.includes(value));
});

test("uses the current PBKDF2 floor and fresh randomness", async () => {
  assert.ok(PBKDF2_ITERATIONS >= 600_000);
  const a = parse(sealed), b = parse(await sealRecord(record, PASS));
  assert.equal(a.kdf.iterations, PBKDF2_ITERATIONS);
  for (const pick of [(f) => f.kdf.salt, (f) => f.content.iv, (f) => f.content.data, (f) => f.kemPublicKey, (f) => f.contentKey.data])
    assert.notEqual(pick(a), pick(b));
});

test("wrong passphrase is refused", async () => assert.rejects(openRecord(sealed, "wrong horse battery"), code("passphrase")));
test("short passphrase is refused", async () => assert.rejects(sealRecord(record, "short"), code("weak")));

const flip = (b64) => { const b = Buffer.from(b64, "base64"); b[b.length >> 1] ^= 1; return b.toString("base64"); };
const EDITS = {
  content: (f) => { f.content.data = flip(f.content.data); },
  "content key": (f) => { f.contentKey.data = flip(f.contentKey.data); },
  "private keys": (f) => { f.privateKeys.data = flip(f.privateKeys.data); },
  "ML-KEM ciphertext": (f) => { f.kemCipherText = flip(f.kemCipherText); },
  signature: (f) => { f.signature = flip(f.signature); },
  iterations: (f) => { f.kdf.iterations = 1; },
  notice: (f) => { f.notice = "Real data"; },
  "added field": (f) => { f.extra = 1; },
};
for (const [name, edit] of Object.entries(EDITS)) test(`tampered file is refused: ${name}`, async () => {
  const file = parse(sealed);
  edit(file);
  await assert.rejects(openRecord(canonicalBytes(file), PASS), code("tampered"));
});

test("a file signed again with a stranger's key is refused", async () => {
  const { signature, ...file } = parse(sealed);
  const keys = ml_dsa65.keygen();
  file.notice = "Forged";
  file.signerPublicKey = Buffer.from(keys.publicKey).toString("base64");
  const forged = ml_dsa65.sign(canonicalBytes(file), keys.secretKey, { context: new TextEncoder().encode(FILE_FORMAT) });
  await assert.rejects(openRecord(canonicalBytes({ ...file, signature: Buffer.from(forged).toString("base64") }), PASS), code("tampered"));
});

test("other files are refused", async () => {
  await assert.rejects(openRecord(new TextEncoder().encode("%PDF-1.7"), PASS), code("format"));
  await assert.rejects(openRecord(new TextEncoder().encode("{}"), PASS), code("format"));
});
