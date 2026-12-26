import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { analyze, citationProblems } from "../../agent/analyze.mjs";
import * as core from "../../core/index.js";

const vault = JSON.parse(readFileSync(new URL("../../fixtures/OH-SUBJ-002.json", import.meta.url), "utf8"));
const groups = core.shareGroups(vault);
const ids = groups.map((g) => g.id);
const coded = (code) => (e) => e.code === code;
const withRecord = (change) => ({ ...vault, records: [...vault.records, { ...vault.records[0], ...change }] });
const groupWith = (v, name) => core.shareGroups(v).filter((g) => g.names.includes(name)).map((g) => g.id);
const subsets = Array.from({ length: 2 ** ids.length - 1 }, (_, n) => ids.filter((_, i) => (n + 1) & (1 << i)));
const noModel = { ask: async () => { throw new Error("offline"); } };

test("the sample has six groups and every entry is in exactly one", () => {
  assert.deepEqual(groups.map((g) => [g.id, g.count, g.blocked]),
    [["glucose", 50, 0], ["lipids", 30, 0], ["weight", 3, 0], ["medications", 2, 0], ["allergies", 1, 0], ["labs", 125, 0]]);
  assert.equal(groups.reduce((n, g) => n + g.count, 0), vault.records.length);
  assert.equal(new Set(groups.flatMap((g) => g.names)).size, groups.flatMap((g) => g.names).length);
});

test("every choice gives a valid packet with only the chosen entries, no identity and no trace of a gap", async () => {
  for (const choice of subsets) {
    const { packet, bytes, packetHash, records, dayZero } = await core.buildChosenPacket(vault, choice);
    await core.assertPacket(packet);
    assert.equal(packetHash, await core.sha256Hex(bytes));
    assert.ok(core.scanOutbound(bytes, vault).ok, choice.join());
    assert.equal(records.length, groups.filter((g) => choice.includes(g.id)).reduce((n, g) => n + g.count, 0));
    assert.equal(packet.leaves.length, records.length + 1);
    assert.equal(Math.min(...packet.leaves.slice(0, -1).map((l) => l.day)), 0);
    records.forEach((r, i) => {
      const day = new Date(Date.parse(dayZero) + packet.leaves[i].day * 86_400_000).toISOString().slice(0, 10);
      assert.equal(day, r.collectedAt.slice(0, 10));
      if (r.kind !== "medication") assert.deepEqual([packet.leaves[i].name, packet.leaves[i].value], [r.name, r.value]);
    });
  }
});

test("choosing everything gives today's packet, apart from the canary", async () => {
  const all = await core.buildChosenPacket(vault, new Set(ids)), today = await core.buildPacket(vault);
  assert.deepEqual(all.packet.leaves.slice(0, -1), today.packet.leaves.slice(0, -1));
  assert.deepEqual(Object.keys(all.packet), Object.keys(today.packet));
  assert.equal(all.dayZero, core.splitIdentity(vault).dayZero);
});

test("a choice of later entries starts at day 0, so it does not show that earlier ones exist", async () => {
  const late = structuredClone(vault);
  late.records = late.records.filter((r) => r.name !== "Body Weight" || !r.collectedAt.startsWith("2026-08-14"));
  const { packet, dayZero } = await core.buildChosenPacket(late, ["weight"]);
  assert.deepEqual(packet.leaves.slice(0, -1).map((l) => [l.id, l.day]), [["L001", 0], ["L002", 48]]);
  assert.equal(dayZero, "2026-10-01");
});

test("nothing chosen, identity and unknown groups are refused with a code", async () => {
  for (const none of [[], new Set(), undefined, null]) await assert.rejects(core.buildChosenPacket(vault, none), coded("nothing-chosen"));
  for (const id of ["identity", "other", "constructor", "Glucose"]) await assert.rejects(core.buildChosenPacket(vault, ["glucose", id]), coded("unknown-group"));
  await assert.rejects(core.buildChosenPacket({ ...vault, synthetic: false }, ["glucose"]), coded("not-synthetic"));
});

test("an unknown entry is visible in a group, and an unknown kind can't be sent", async () => {
  assert.deepEqual(groupWith(withRecord({ name: "Invented Marker" }), "Invented Marker"), ["other"]);
  const pulse = withRecord({ kind: "vital", name: "Resting Pulse", value: 61, unit: "/min" });
  assert.deepEqual(groupWith(pulse, "Resting Pulse"), ["other"]);
  assert.equal((await core.buildChosenPacket(pulse, ["other"])).packet.leaves.length, 2);
  for (const kind of ["note", "Medication", "session"]) {
    const odd = withRecord({ kind, name: "Something Else" });
    assert.equal(core.shareGroups(odd).find((g) => g.id === "other").blocked, 1);
    await assert.rejects(core.buildChosenPacket(odd, ["other"]), coded("no-sharing-rule"));
    await core.buildChosenPacket(odd, ["glucose"]);
  }
});

test("a name that only resembles a listed marker goes to Other, never along with a chosen group", async () => {
  for (const name of ["Chlamydia trachomatis", "Beta-2 Glycoprotein", "Antiphospholipid Antibodies", "APOE Genotype", "Low Molecular Weight Heparin", "Glycohemoglobin", "Lp(a)", "LDL Cholesterol"]) {
    const v = withRecord({ name });
    assert.deepEqual(groupWith(v, name), ["other"], name);
    const { bytes } = await core.buildChosenPacket(v, ids);
    assert.ok(!new TextDecoder().decode(bytes).includes(name), name);
  }
  assert.deepEqual(groupWith(withRecord({ name: "hba1c " }), "hba1c "), ["glucose"]);
});

test("a medication without a sharing rule stops only a choice that holds it, and the error does not name it", async () => {
  const v = withRecord({ kind: "medication", name: "Raredrugol", value: "5 mg", unit: "" });
  assert.equal(core.shareGroups(v).find((g) => g.id === "medications").blocked, 1);
  await assert.rejects(core.buildChosenPacket(v, ["medications"]), (e) => e.code === "no-sharing-rule" && !/raredrugol/i.test(e.message));
  const { bytes } = await core.buildChosenPacket(v, ["glucose"]);
  assert.ok(core.scanOutbound(bytes, v).ok);
});

test("identity hidden in an entry still fails the scan", async () => {
  const v = withRecord({ kind: "vital", name: "Note", value: vault.identity.name ?? Object.values(vault.identity)[0], unit: "" });
  assert.equal(core.scanOutbound((await core.buildChosenPacket(v, ["other"])).bytes, v).ok, false);
});

test("a packet that holds only the canary is malformed", async () => {
  const { packet } = await core.buildChosenPacket(vault, ["allergies"]);
  const leaves = [{ ...packet.leaves[1], id: "L001" }];
  await assert.rejects(core.assertPacket({ ...packet, leaves, merkleRoot: await core.merkleRoot(leaves) }), /no entries/);
});

test("the agent gives a valid report for every choice and names only markers it received", async () => {
  for (const choice of subsets) {
    const { packet, packetHash } = await core.buildChosenPacket(vault, choice);
    const { report } = await analyze(packet, packetHash, noModel);
    core.assertReport(report, packet, packetHash);
    const published = await core.redactPacket(packet);
    assert.deepEqual(citationProblems(report.findings, published), []);
    const held = groups.filter((g) => !choice.includes(g.id)).flatMap((g) => g.names);
    for (const f of report.findings) for (const name of held) assert.ok(!f.text.includes(name), `${choice}: ${name}`);
  }
});

test("weight alone is compared, and medications alone are listed without asking a model", async () => {
  const weight = await core.buildChosenPacket(vault, ["weight"]);
  const compared = await analyze(weight.packet, weight.packetHash, noModel);
  assert.deepEqual(compared.report.findings.map((f) => f.values), [[88.4, 82.6]]);

  const meds = await core.buildChosenPacket(vault, ["medications", "allergies"]);
  const { report } = await analyze(meds.packet, meds.packetHash, { ask: () => assert.fail("asked the model") });
  assert.equal(report.model, "no model");
  assert.equal(report.findings.length, 3);
  for (const f of report.findings) assert.match(f.text, /is listed on day \d+\. No comparison was possible\.$/);
});

test("one visit, or two readings in different units, is not compared", async () => {
  const oneVisit = { ...vault, records: vault.records.filter((r) => r.collectedAt.startsWith("2026-08-14")) };
  const mixed = { ...vault, records: vault.records.filter((r) => r.name === "Fasting Glucose").slice(0, 2).map((r, i) => (i ? { ...r, unit: "mmol/L", value: 5 } : r)) };
  for (const [v, count] of [[oneVisit, 6], [mixed, 1]]) {
    const { packet, packetHash } = await core.buildChosenPacket(v, ["glucose"]);
    const { report } = await analyze(packet, packetHash, noModel);
    core.assertReport(report, packet, packetHash);
    assert.equal(report.findings.length, count);
    assert.ok(report.findings.every((f) => f.leafIds.length === 1 && /No comparison was possible/.test(f.text)));
  }
});

test("a report can't name a marker the patient held back, and the patient still gets one", async () => {
  const { packet, packetHash } = await core.buildChosenPacket(vault, ["weight"]);
  const [a, , b] = packet.leaves;
  const say = (text) => core.reportProblems({ schema: core.REPORT_SCHEMA, caseHandle: packet.handle, synthetic: true, nonDiagnostic: true, model: "test", receivedSha256: packetHash,
    findings: [{ text, leafIds: [a.id, b.id], values: [a.value, b.value] }] }, packet, packetHash).join();
  assert.equal(say("body weight went from 88.4 to 82.6 kg."), "");
  assert.match(say("Fasting Glucose went from 88.4 to 82.6 kg."), /does not name its marker/);
  assert.match(say("It went from 88.4 to 82.6 kg."), /does not name its marker/);
  for (const other of ["Fasting Glucose", "ApoB", "tirzepatide", "Unheard Marker"]) assert.match(say(`Body Weight and ${other} went from 88.4 to 82.6 kg.`), /not on the list of allowed words/, other);

  const wrong = JSON.stringify({ findings: [{ text: "Fasting Glucose went from 88.4 to 82.6 kg.", leafIds: [a.id, b.id] }] });
  const { report, chat } = await analyze(packet, packetHash, { ask: async () => ({ model: "test", text: wrong }) });
  assert.equal(report.model, "no model");
  assert.match(report.findings[0].text, /^Body Weight went from/);
  assert.equal(chat.filter((c) => c.role === "validator").length, 2);
});

test("ApoB can't stand in for Triglycerides, nor Non-HDL-C for HDL-C", async () => {
  const { packet, packetHash } = await core.buildChosenPacket(vault, ["lipids"]);
  const say = (name, text) => {
    const rows = packet.leaves.filter((l) => l.name === name), cited = [rows[0], rows.at(-1)];
    return core.reportProblems({ schema: core.REPORT_SCHEMA, caseHandle: packet.handle, synthetic: true, nonDiagnostic: true, model: "test", receivedSha256: packetHash,
      findings: [{ text, leafIds: cited.map((l) => l.id), values: cited.map((l) => l.value) }] }, packet, packetHash).join();
  };
  assert.equal(say("Triglycerides", "Triglycerides went from 151 to 109 mg/dL."), "");
  assert.match(say("Triglycerides", "ApoB went from 151 to 109 mg/dL."), /does not name its marker/);
  assert.match(say("HDL-C", "Non-HDL-C went from 46 to 51 mg/dL."), /does not name its marker/);
});
