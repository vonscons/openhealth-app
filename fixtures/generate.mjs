// Writes the synthetic vault record OH-SUBJ-002. Every person, place, number and result in it is invented.
//   node fixtures/generate.mjs
import { writeFileSync } from "node:fs";

const DATES = ["2026-08-14", "2026-09-07", "2026-10-01", "2026-10-25", "2026-11-18"];
const LAB = "Bangkok Lab Diagnostics (fictional)";
const AUTHOR = "Dr. Samplia Placeholder";

// [name, unit, first value, last value, decimals]
const LABS = [
  ["Fasting Glucose", "mg/dL", 104, 92, 0], ["Fasting Insulin", "uIU/mL", 12.97, 8.14, 2], ["HbA1c", "%", 5.8, 5.4, 1],
  ["ApoB", "mg/dL", 69.5, 69.5, 1], ["Total Cholesterol", "mg/dL", 168, 161, 0], ["LDL-C", "mg/dL", 92, 88, 0],
  ["HDL-C", "mg/dL", 46, 51, 0], ["Triglycerides", "mg/dL", 151, 109, 0], ["Lipoprotein(a)", "nmol/L", 22, 21, 0],
  ["OGTT Glucose 0 min", "mg/dL", 104, 92, 0], ["OGTT Glucose 30 min", "mg/dL", 172, 149, 0], ["OGTT Glucose 60 min", "mg/dL", 181, 146, 0],
  ["OGTT Glucose 90 min", "mg/dL", 158, 124, 0], ["OGTT Glucose 120 min", "mg/dL", 139, 107, 0],
  ["C-Peptide", "ng/mL", 2.9, 2.1, 1], ["hs-CRP", "mg/L", 1.9, 1.1, 1], ["Uric Acid", "mg/dL", 6.4, 5.8, 1],
  ["ALT", "U/L", 34, 25, 0], ["AST", "U/L", 27, 22, 0], ["GGT", "U/L", 31, 22, 0], ["Alkaline Phosphatase", "U/L", 71, 68, 0],
  ["Total Bilirubin", "mg/dL", 0.7, 0.8, 1], ["Albumin", "g/dL", 4.5, 4.6, 1], ["Total Protein", "g/dL", 7.1, 7.2, 1],
  ["Creatinine", "mg/dL", 0.94, 0.92, 2], ["Urea Nitrogen", "mg/dL", 15, 14, 0], ["Sodium", "mmol/L", 140, 141, 0],
  ["Potassium", "mmol/L", 4.3, 4.2, 1], ["Chloride", "mmol/L", 102, 103, 0], ["Calcium", "mg/dL", 9.5, 9.4, 1],
  ["Magnesium", "mg/dL", 2.0, 2.1, 1], ["TSH", "mIU/L", 2.1, 1.9, 1], ["Free T4", "ng/dL", 1.2, 1.2, 1],
  ["Ferritin", "ng/mL", 128, 117, 0], ["Vitamin D", "ng/mL", 29, 41, 0], ["Vitamin B12", "pg/mL", 455, 498, 0],
  ["Homocysteine", "umol/L", 10.2, 9.1, 1], ["Hemoglobin", "g/dL", 14.8, 14.9, 1], ["Platelets", "10^9/L", 243, 238, 0],
  ["White Cell Count", "10^9/L", 6.1, 5.7, 1],
];

const fixed = (n, places) => Number(n.toFixed(places));
const records = [];
const add = (kind, name, value, unit, date, verification = "Lab report (synthetic)") =>
  records.push({ kind, name, value, unit, collectedAt: `${date}T08:15:00+07:00`, author: AUTHOR, organization: LAB, verification });

DATES.forEach((date, i) => {
  const at = Object.fromEntries(LABS.map(([name, , first, last, places]) => [name, fixed(first + ((last - first) * i) / (DATES.length - 1), places)]));
  for (const [name, unit] of LABS) add("lab", name, at[name], unit, date);
  add("lab", "HOMA-IR", fixed((at["Fasting Glucose"] * at["Fasting Insulin"]) / 405, 2), "index", date); // the standard mg/dL formula
});
add("medication", "tirzepatide", "2.5 mg weekly", "", DATES[0], "Self-reported (synthetic)");
add("medication", "metFORMIN", "500 mg", "", DATES[0], "Self-reported (synthetic)");
add("allergy", "Penicillin", "reported", "", DATES[0], "Self-reported (synthetic)");
[88.4, 85.1, 82.6].forEach((kg, i) => add("vital", "Body Weight", kg, "kg", DATES[i * 2], "Self-reported (synthetic)"));

const vault = {
  schema: "openhealth.vault/1", synthetic: true, notice: "Invented test data. No real person, clinic or result.", handle: "OH-SUBJ-002",
  identity: {
    fullName: "Testa Q. Fictiva", dateOfBirth: "1984-03-09", streetAddress: "12 Example Lane", city: "Sampleville", postalCode: "00000-0002",
    phone: "+1 202-555-0142", fax: "+1 202-555-0143", email: "testa.fictiva@example.com", socialSecurityNumber: "000-00-0002",
    medicalRecordNumber: "MRN-TEST-000214", healthPlanNumber: "HPN-TEST-55501", accountNumber: "ACCT-TEST-9917", licenseNumber: "LIC-TEST-4410",
    vehiclePlate: "TEST-PLT-7", deviceSerial: "DEV-TEST-3391", website: "https://testa.example.com", ipAddress: "192.0.2.14",
    clinicName: "Fictional Longevity Clinic", clinicianName: "Samplia Placeholder",
  },
  records,
};
const file = new URL("./OH-SUBJ-002.json", import.meta.url);
writeFileSync(file, JSON.stringify(vault, null, 1) + "\n");
console.log(`${records.filter((r) => r.kind === "lab").length} labs, ${DATES.length} dates, ${records.length} records, synthetic`);
