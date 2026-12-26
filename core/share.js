// The patient's choice: which groups of entries go into the packet. Identity is not an entry, so it can't be chosen.
import { buildPacket, codedError, hasSharingRule, splitIdentity } from "./airlock.js";

const names = (...list) => new Set(list.map((n) => n.toLowerCase()));
/**
 * Exact names, no patterns. "homa" is also in "Chlamydia trachomatis", so a pattern would send a result the patient never chose.
 * A name on no list goes to "Other", where the patient sees it. Another spelling of a listed marker goes there too.
 */
const LAB_GROUPS = {
  glucose: names("Fasting Glucose", "Fasting Insulin", "HbA1c", "OGTT Glucose 0 min", "OGTT Glucose 30 min", "OGTT Glucose 60 min", "OGTT Glucose 90 min",
    "OGTT Glucose 120 min", "C-Peptide", "HOMA-IR"),
  lipids: names("ApoB", "Total Cholesterol", "LDL-C", "HDL-C", "Triglycerides", "Lipoprotein(a)"),
  labs: names("hs-CRP", "Uric Acid", "ALT", "AST", "GGT", "Alkaline Phosphatase", "Total Bilirubin", "Albumin", "Total Protein", "Creatinine", "Urea Nitrogen",
    "Sodium", "Potassium", "Chloride", "Calcium", "Magnesium", "TSH", "Free T4", "Ferritin", "Vitamin D", "Vitamin B12", "Homocysteine", "Hemoglobin", "Platelets",
    "White Cell Count"),
};
const VITALS_WEIGHT = names("Body Weight");
const nameKey = (r) => r.name.trim().toLowerCase();
const lab = (id) => (r) => r.kind === "lab" && LAB_GROUPS[id].has(nameKey(r));

/** The first match wins, and the last rule takes everything, so every entry has exactly one group. */
const GROUPS = [
  { id: "glucose", label: "Glucose and Insulin", has: lab("glucose") },
  { id: "lipids", label: "Cholesterol and Lipids", has: lab("lipids") },
  { id: "weight", label: "Weight", has: (r) => r.kind === "vital" && VITALS_WEIGHT.has(nameKey(r)) },
  { id: "medications", label: "Medications", has: (r) => r.kind === "medication" },
  { id: "allergies", label: "Allergies", has: (r) => r.kind === "allergy" },
  { id: "labs", label: "Other Labs", has: lab("labs") },
  { id: "other", label: "Other", has: () => true },
];
const groupOf = (record) => GROUPS.find((g) => g.has(record)).id;

/**
 * The groups this vault has entries for, in a fixed order: [{id, label, count, names, blocked}].
 * `names` are the names on the device, before any masking. `blocked` counts entries without a sharing rule: choosing that group is refused.
 */
export function shareGroups(vault) {
  return GROUPS.flatMap(({ id, label }) => {
    const records = vault.records.filter((r) => groupOf(r) === id);
    if (!records.length) return [];
    return [{ id, label, count: records.length, names: [...new Set(records.map((r) => r.name))], blocked: records.filter((r) => !hasSharingRule(r)).length }];
  });
}

/**
 * Builds the packet from the chosen groups only. `groupIds` is a list or Set of ids from shareGroups.
 * Leaf ids and day 0 are counted from the chosen entries, so neither a gap nor a late first day shows that something was held back.
 * records[i] is the entry behind packet.leaves[i]. dayZero belongs to this packet only and stays on the device.
 * Scan the bytes against the whole vault before sending.
 */
export async function buildChosenPacket(vault, groupIds) {
  const chosen = new Set(groupIds);
  if (!chosen.size) throw codedError("nothing-chosen", "Choose at least one group to send");
  const known = new Set(vault.records.map(groupOf));
  // The message leaves the id out, because errors end up in logs.
  if ([...chosen].some((id) => !known.has(id))) throw codedError("unknown-group", "The choice names a group this record does not have");
  const records = vault.records.filter((r) => chosen.has(groupOf(r)));
  const part = { ...vault, records };
  return { ...(await buildPacket(part)), records, dayZero: splitIdentity(part).dayZero };
}
