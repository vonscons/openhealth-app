import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { canaryOf, identityTerms, shareGroups } from "../../core/index.js";
import { prepareAirlock } from "../../web/vault/airlock-view.js";
import { COPY_FILE, prepareCopy } from "../../web/vault/copy-file.js";
import { NOTICE } from "../../web/vault/seal.js";

const vault = JSON.parse(await readFile(new URL("../../fixtures/OH-SUBJ-002.json", import.meta.url)));
const text = (file) => new TextDecoder().decode(file.bytes);

test("the copy has the notice, every entry of the packet and no identity", async () => {
  const air = await prepareAirlock(vault), file = await prepareCopy(air.bytes, vault), all = text(file);
  assert.ok(all.includes(NOTICE));
  assert.ok(file.scan.ok);
  for (const [field, term] of identityTerms(vault)) assert.ok(!new RegExp(`(?<![\\w])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`, "i").test(all), field);
  for (const { leaf } of air.rows) assert.ok(all.includes(`${`${leaf.value} ${leaf.unit}`.trim()} (day ${leaf.day})`), leaf.id);
  assert.ok(!all.includes(canaryOf(air.packet)) && !all.includes(air.packet.handle), "neither the marker nor the share code");
  assert.ok(!/\d{4}-\d\d|\b20\d\d\b/.test(all), "no real date");
  assert.match(all, /^(.*\n){1,3}Other parts of the record may be left out\.\n/);
  assert.deepEqual(file.bytes, air.file.bytes);
});
test("the file's name gives nothing away", () => {
  for (const [, term] of identityTerms(vault)) assert.ok(!COPY_FILE.name.toLowerCase().includes(term.toLowerCase()));
  assert.ok(!COPY_FILE.name.includes(vault.handle) && !/\d/.test(COPY_FILE.name));
});
test("a group that was switched off is absent, and nothing mentions it", async () => {
  for (const { id, names } of shareGroups(vault)) {
    const rest = shareGroups(vault).map((g) => g.id).filter((other) => other !== id);
    const all = text(await prepareCopy((await prepareAirlock(vault, rest)).bytes, vault));
    for (const name of [...names, "GLP-1"].filter((n) => id === "medications" || n !== "GLP-1")) assert.ok(!all.includes(`- ${name}`), name);
    assert.ok(!/held back|hidden|omitted|not shared|removed/i.test(all));
    if (id === "allergies") assert.ok(!/allerg/i.test(all));
    if (id === "medications") assert.ok(!/medication/i.test(all));
    if (id === "weight") assert.ok(!/weight|vitals/i.test(all));
  }
});
test("the scan runs over the file's own bytes", async () => {
  const planted = structuredClone(vault);
  planted.records[0].unit = `call ${vault.identity.phone}`;
  assert.equal((await prepareAirlock(planted)).file.scan.ok, false);
});
