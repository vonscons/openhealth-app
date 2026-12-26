import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as core from "../../core/index.js";

const vault = JSON.parse(readFileSync(new URL("../../fixtures/OH-SUBJ-002.json", import.meta.url), "utf8"));
const node256 = (...parts) => createHash("sha256").update(Buffer.concat(parts.map((p) => Buffer.from(p)))).digest();
const built = await core.buildPacket(vault);

test("canonical JSON sorts keys, drops whitespace and refuses what JSON would change", () => {
  assert.equal(core.canonicalJson({ b: [1, "é"], a: { d: null, c: true } }), '{"a":{"c":true,"d":null},"b":[1,"é"]}');
  for (const v of [undefined, NaN, Infinity, { a: undefined }, new Date(), 1n]) assert.throws(() => core.canonicalJson(v));
});

test("the fixture holds 205 labs over 5 dates, and the packet 212 leaves over 96 days", () => {
  const labs = vault.records.filter((r) => r.kind === "lab");
  assert.equal(labs.length, 205);
  assert.equal(new Set(labs.map((r) => r.collectedAt)).size, 5);
  assert.equal(built.packet.leaves.length, 212);
  assert.equal(Math.max(...built.packet.leaves.map((l) => l.day)), 96);
});

test("the Merkle root matches an independent calculation, odd levels included", async () => {
  for (const n of [1, 2, 3, 5, 212]) {
    const leaves = built.packet.leaves.slice(0, n);
    let level = leaves.map((l) => node256([0], Buffer.from(JSON.stringify(l, Object.keys(l).sort()))));
    while (level.length > 1) level = level.flatMap((h, i) => (i % 2 ? [] : [node256([1], h, level[i + 1] ?? h)]));
    assert.equal(await core.merkleRoot(leaves), "0x" + level[0].toString("hex"));
  }
});

test("the packet hash is the SHA-256 of the bytes, and every packet has a new canary", async () => {
  assert.equal(built.packetHash, "0x" + node256(built.bytes).toString("hex"));
  assert.match(built.canary, /^[0-9a-f]{32}$/);
  assert.notEqual((await core.buildPacket(vault)).canary, built.canary);
  await core.assertPacket(built.packet);
});

test("the published copy hides the canary but keeps the Merkle root", async () => {
  const shown = await core.redactPacket(built.packet);
  assert.ok(!JSON.stringify(shown).includes(built.canary));
  assert.equal(await core.merkleRoot(shown.leaves), built.packet.merkleRoot);
  await assert.rejects(core.assertPacket(shown), /leaf 212/); // a redacted packet is not a real one
});

test("a changed, reordered or missing leaf breaks the packet", async () => {
  for (const edit of [(p) => { p.leaves[0].value = 1; }, (p) => { p.leaves.reverse(); }, (p) => { p.leaves.splice(3, 1); }, (p) => { p.extra = 1; }]) {
    const copy = structuredClone(built.packet);
    edit(copy);
    await assert.rejects(core.assertPacket(copy), /Invalid packet/);
  }
});

test("only synthetic records are accepted", () => assert.rejects(core.buildPacket({ ...vault, synthetic: false }), /Synthetic/));

test("a medication on neither drug list stops the packet, and the error does not name it", async () => {
  for (const name of ["Raredrugol", "constructor"]) {
    const copy = structuredClone(vault);
    copy.records.find((r) => r.kind === "medication").name = name;
    await assert.rejects(core.buildPacket(copy), (e) => /without a sharing rule/.test(e.message) && !e.message.includes(name));
    assert.equal(core.scanOutbound(core.canonicalBytes({ name }), copy).ok, false);
  }
  assert.deepEqual(built.packet.leaves.filter((l) => l.kind === "medication").map((l) => l.name), ["GLP-1/GIP agonist", "metFORMIN"]);
});

test("a published packet may redact only its last leaf, with a full hash and ids in order", async () => {
  const shown = await core.redactPacket(built.packet);
  await core.assertPublishedPacket(shown);
  await assert.rejects(core.assertPublishedPacket(built.packet), /redacted leaf/);
  const hidden = structuredClone(shown);
  hidden.leaves[4] = { redacted: true, leafHash: await core.leafHash(built.packet.leaves[4]) }; // same root, one more secret
  assert.equal(await core.merkleRoot(hidden.leaves), shown.merkleRoot);
  await assert.rejects(core.assertPublishedPacket(hidden), /leaf 5/);
  for (const edit of [(p) => { p.leaves.at(-1).leafHash = "0x12"; }, (p) => { p.leaves[3].id = "L009"; }, (p) => { p.leaves.pop(); }]) {
    const copy = structuredClone(shown);
    edit(copy);
    await assert.rejects(core.assertPublishedPacket(copy), /Invalid packet/);
  }
});

test("the real packet passes the scan", () => {
  const scan = core.scanOutbound(built.bytes, vault);
  assert.ok(scan.ok);
  assert.equal(scan.leakedBytes, 0);
  assert.equal(scan.scannedBytes, built.bytes.length);
});

test("a planted name makes the scan fail", () => {
  for (const planted of [vault.identity.fullName, "fictiva", "TESTA"]) {
    const copy = structuredClone(built.packet);
    copy.leaves[5].name = `Triglycerides ${planted}`;
    const scan = core.scanOutbound(core.canonicalBytes(copy), vault);
    assert.equal(scan.ok, false, planted);
    assert.ok(scan.leakedBytes > 0);
    assert.ok(!JSON.stringify(scan).toLowerCase().includes("fictiva"), "the scan result must not repeat the value");
  }
});

test("every identity value, date form and author makes the scan fail when planted", () => {
  for (const [field, value] of core.identityTerms(vault)) {
    const scan = core.scanOutbound(core.canonicalBytes({ note: value }), vault);
    assert.equal(scan.ok, false, field);
  }
});

const scanFor = (identity, planted, records = vault.records) => core.scanOutbound(core.canonicalBytes({ name: planted }), { ...vault, identity, records }).ok;

test("the scan finds an ID with other separators, accents in either form, invisible characters and line breaks", () => {
  for (const planted of ["MRN4829103", "MRN 482 9103", "mrn.4829103", "MRN\u20114829103"]) assert.equal(scanFor({ medicalRecordNumber: "MRN-4829103" }, planted), false, planted);
  for (const planted of ["Zo\u00eb", "Zoe\u0308", "Zoe", "Z\u200boe", "\uff3aoe", "seen by\nZoe"]) {
    assert.equal(scanFor({ fullName: "Zo\u00eb Fictiva" }, planted), false, JSON.stringify(planted));
    assert.equal(scanFor({ fullName: "Zoe\u0308 Fictiva" }, planted), false, JSON.stringify(planted));
  }
});

test("the scan searches nested identity, and a missing author does not stop it", () => {
  const nested = { name: { family: "Fictiva", given: ["Testa"] }, contacts: [{ phone: 12025550142 }], active: true, note: null };
  for (const planted of ["Fictiva", "testa", "1 202-555-0142"]) assert.equal(scanFor(nested, planted), false, planted);
  const bare = vault.records.map(({ author, organization, ...r }) => r);
  assert.equal(scanFor(vault.identity, "Ferritin", bare), true);
  assert.ok(core.scanOutbound(built.bytes, { ...vault, identity: nested, records: bare }).ok);
});

test("the looser search raises no alarm on ordinary lab entries", () => {
  for (const planted of ["Zone 7", "10^9/L", "482.9103", "4829104", "0.0482", "202 to 555", "true"]) assert.equal(scanFor({ medicalRecordNumber: "MRN-4829103", phone: "+1 202-555-0142", fullName: "Zo\u00eb Fictiva", active: true }, planted), true, planted);
});

const cite = (name) => {
  const rows = built.packet.leaves.filter((l) => l.name === name);
  return [rows[0], rows.at(-1)];
};
const makeReport = (edit = () => {}) => {
  const [a, b] = cite("HOMA-IR");
  const report = {
    schema: core.REPORT_SCHEMA, caseHandle: "OH-SUBJ-002", synthetic: true, nonDiagnostic: true, model: "test", receivedSha256: built.packetHash,
    findings: [{ text: "HOMA-IR fell from 3.33 on day 0 to 1.85 on day 96, 44% lower.", leafIds: [a.id, b.id], values: [a.value, b.value] }],
  };
  edit(report, report.findings[0]);
  return core.reportProblems(report, built.packet, built.packetHash);
};

test("a true report passes", () => assert.deepEqual(makeReport(), []));

const say = (text) => makeReport((r, f) => { f.text = text; }).join();

test("judging words are refused, direction words are not", () => {
  for (const word of ["healthy", "normal", "high", "low", "elevated", "optimal", "good", "bad", "better", "worse", "worsened", "improved", "concerning"])
    assert.match(say(`HOMA-IR of 1.85 looks ${word}.`), /judges a value/, word);
  assert.equal(say("HOMA-IR was lower on day 96, at 1.85."), "");
});

test("a marker name may hold a judging word", () => {
  const copy = structuredClone(built.packet);
  for (const l of copy.leaves) if (l.name === "HOMA-IR") l.name = "Low Test Marker";
  const rows = copy.leaves.filter((l) => l.name === "Low Test Marker"), cited = [rows[0], rows.at(-1)];
  assert.deepEqual(core.reportProblems({
    schema: core.REPORT_SCHEMA, caseHandle: "OH-SUBJ-002", synthetic: true, nonDiagnostic: true, model: "test", receivedSha256: built.packetHash,
    findings: [{ text: "Low Test Marker went from 3.33 to 1.85.", leafIds: cited.map((l) => l.id), values: cited.map((l) => l.value) }],
  }, copy, built.packetHash), []);
});

test("every way to say up, flat or swapped is refused for a fall", () => {
  for (const word of ["rose", "rise", "rising", "grew", "raised", "increased", "climbed", "went up", "was unchanged", "stayed the same"])
    assert.match(say(`HOMA-IR ${word}: 3.33, then 1.85.`), /wrong direction/, word);
  for (const word of ["fell", "reduced", "lowered", "dropped", "declined"]) assert.equal(say(`HOMA-IR ${word}: 3.33, then 1.85.`), "", word);
  assert.match(say("HOMA-IR did not fall."), /negation/);
  assert.match(say("HOMA-IR went from 1.85 to 3.33."), /swaps/);
  assert.match(say("HOMA-IR was 3.33 on day 96 and 1.85 on day 0."), /swaps/);
  assert.equal(say("HOMA-IR was 1.85 on day 96, down from 3.33 on day 0."), "");
});

test("days and ranges must match the cited readings, honest phrasings pass", async () => {
  assert.match(say("HOMA-IR went from 3.33 to 1.85 between day 0 and day 44, 44% lower."), /day 44 is not a cited day/);
  assert.match(say("Between days 0 and 44, HOMA-IR fell by 1.48."), /day 44 is not a cited day/);
  assert.match(say("HOMA-IR went from 3.33 to 1.48."), /not the first and last/);
  assert.match(say("HOMA-IR went from 1.85 to 3.33."), /not the first and last/);
  assert.match(say("HOMA-IR was 44% higher on day 96."), /wrong direction/);
  for (const text of ["HOMA-IR went from 3.33 to 1.85 index between day 0 and day 96, 44% lower.", "HOMA-IR decreased by 44% from 3.33 index on day 0 to 1.85 index on day 96.",
    "Between days 0 and 96, HOMA-IR fell by 1.48 over 96 days.", "HOMA-IR decreased from 3.33 index at day 0 to 1.85 index at day 96, a 44% change."]) assert.equal(say(text), "", text);
  const saved = JSON.parse(readFileSync(new URL("../../web/vault/saved-run.json", import.meta.url), "utf8"));
  assert.deepEqual(core.reportProblems(saved.report, saved.packet, saved.packetHash), []);
});

test("sizes in words are refused", () => {
  for (const word of ["doubled", "halved", "twice", "half", "threefold", "slightly", "forty"]) assert.match(say(`HOMA-IR ${word}, 1.85.`), /size in words/, word);
});

test("look-alike and invisible characters do not hide a word or a number", () => {
  assert.match(say("HOMA-IR is heal\u200bthy."), /judges/);
  assert.match(say("HOMA-IR is \uff48\uff45\uff41\uff4c\uff54\uff48\uff59."), /judges/);
  assert.match(say("HOMA-IR is h\u0435althy."), /another alphabet/); // Cyrillic letter
  assert.match(say("HOMA-IR is h\u00e9althy."), /another alphabet/);
  assert.match(say("HOMA-IR was \u0661."), /another alphabet/); // Arabic digit
  assert.match(say("HOMA-IR was \uff19."), /9 is not a cited value/);
});

test("a finding covers one marker", () => {
  const [a] = cite("HOMA-IR"), [b] = cite("ApoB");
  assert.match(makeReport((r, f) => Object.assign(f, { text: "Two readings.", leafIds: [a.id, b.id], values: [a.value, b.value] })).join(), /more than one marker/);
});

test("an altered value makes the report validator fail", () => {
  assert.match(makeReport((r, f) => { f.values[1] = 1.95; }).join(), /not the packet's value/);
  assert.match(makeReport((r, f) => { f.text = f.text.replace("1.85", "1.95"); }).join(), /1\.95 is not a cited value/);
});

const BAD = {
  "unknown leaf ID": [(r, f) => { f.leafIds[1] = "L999"; }, /not in the packet/],
  "citing the canary": [(r, f) => { f.leafIds[1] = "L212"; }, /not in the packet/],
  "wrong direction": [(r, f) => { f.text = "HOMA-IR rose from 3.33 to 1.85."; }, /wrong direction/],
  "diagnosis": [(r, f) => { f.text = "HOMA-IR fell, so you no longer have prediabetes."; }, /diagnostic/],
  "other packet": [(r) => { r.receivedSha256 = "0x" + "0".repeat(64); }, /receivedSha256/],
  "extra field": [(r) => { r.advice = "x"; }, /schema/],
  "no findings": [(r) => { r.findings = []; }, /no findings/],
  "not marked synthetic": [(r) => { r.synthetic = false; }, /synthetic/],
};
for (const [name, [edit, expected]] of Object.entries(BAD)) test(`report refused: ${name}`, () => assert.match(makeReport(edit).join(), expected));
