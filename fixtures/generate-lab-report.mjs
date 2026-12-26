// Writes the synthetic lab report OH-SUBJ-002-lab-report.pdf. Every person, place, number and result in it is invented.
// The values come from OH-SUBJ-002.json, so the document and the record can't differ.
//   node fixtures/generate-lab-report.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { LAYOUT_MARK, SYNTHETIC_MARK } from "../core/pdf/layout.js";

const VISITS = ["2026-08-14", "2026-11-18"];
const TESTS = ["Fasting Glucose", "Fasting Insulin", "HbA1c", "HOMA-IR", "Total Cholesterol", "LDL-C", "HDL-C", "Triglycerides", "ApoB", "Creatinine", "ALT", "AST",
  "TSH", "Ferritin", "Vitamin D", "Vitamin B12", "Hemoglobin", "Platelets", "Body Weight"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const longDate = (iso) => `${Number(iso.slice(8, 10))} ${MONTHS[iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}`;

/** pages: list of content streams. Plain PDF 1.4 with the two standard Helvetica fonts, nothing compressed. */
export function pdfFile(pages, { trailer = "", catalog = "", objects = [] } = {}) {
  const first = 6; // objects 1 to 5 are the catalog, the page list, two fonts and the document info
  const all = [
    `<< /Type /Catalog /Pages 2 0 R ${catalog}>>`,
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${first + i * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    `<< /Title (${SYNTHETIC_MARK}. Invented data) /Producer (OpenHealth fixture generator) >>`,
    ...pages.flatMap((content, i) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${first + i * 2 + 1} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`]),
    ...objects,
  ];
  let out = "%PDF-1.4\n";
  const offsets = all.map((body, i) => { const at = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const start = out.length;
  out += `xref\n0 ${all.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  return Buffer.from(`${out}trailer\n<< /Size ${all.length + 1} /Root 1 0 R /Info 5 0 R ${trailer} >>\nstartxref\n${start}\n%%EOF\n`, "latin1");
}
const escape = (s) => s.replace(/[\\()]/g, "\\$&");
export const text = (x, y, size, s, { bold = false, color = "0.06 0.12 0.14" } = {}) => `BT ${color} rg /F${bold ? 2 : 1} ${size} Tf ${x} ${y} Td (${escape(s)}) Tj ET`;
const rule = (y, gray) => `${gray} G 0.5 w 56 ${y} m 539 ${y} l S`;

/** One visit per page. `facts` is a list of [label, value], `rows` a list of [test, result, unit]. */
export function visitPage({ number, facts, rows, mark = SYNTHETIC_MARK, layout = LAYOUT_MARK, extra = "" }) {
  const label = { color: "0.35 0.42 0.45" };
  return [
    "0.72 0.11 0.11 rg 0 806 595 36 re f", text(56, 819, 13, mark, { bold: true, color: "1 1 1" }),
    text(56, 768, 17, layout, { bold: true }),
    ...facts.flatMap(([k, v], i) => [text(56, 736 - i * 17, 10, k, label), text(170, 736 - i * 17, 10, v)]),
    text(56, 592, 10, "Test", { bold: true }), text(300, 592, 10, "Result", { bold: true }), text(400, 592, 10, "Unit", { bold: true }), rule(584, 0.3),
    ...rows.flatMap(([name, value, unit], i) => [text(56, 568 - i * 22, 10.5, name), text(300, 568 - i * 22, 10.5, value), unit && text(400, 568 - i * 22, 10.5, unit), rule(560 - i * 22, 0.85)]),
    extra,
    text(56, 48, 9, "Invented data. No real person, laboratory or result.", label), text(500, 26, 9, `Page ${number}`, label),
  ].filter(Boolean).join("\n");
}

export function sampleVisits(vault) {
  const id = vault.identity;
  return VISITS.map((date, v) => {
    const at = vault.records.filter((r) => ["lab", "vital"].includes(r.kind) && r.collectedAt.startsWith(date));
    const rows = TESTS.map((name) => { const r = at.find((x) => x.name === name); return [name, String(r.value), r.unit]; });
    // One result that has no number yet, so the app can show what it does with a line it can't read.
    if (v === 1) rows.push(["Homocysteine", "repeat sample requested", ""]);
    const { collectedAt, organization, author } = at[0];
    return { number: v + 1, rows, facts: [["Laboratory", organization], ["Patient", id.fullName], ["Date of birth", longDate(id.dateOfBirth)],
      ["Record number", id.medicalRecordNumber], ["Test subject", vault.handle], ["Ordered by", author],
      ["Collected", `${longDate(collectedAt)}, ${collectedAt.slice(11, 16)} ${collectedAt.slice(19)}`]] };
  });
}

export const samplePdf = (vault) => pdfFile(sampleVisits(vault).map(visitPage));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const vault = JSON.parse(readFileSync(new URL("./OH-SUBJ-002.json", import.meta.url), "utf8"));
  const bytes = samplePdf(vault);
  writeFileSync(new URL("./OH-SUBJ-002-lab-report.pdf", import.meta.url), bytes);
  console.log(`${VISITS.length} visits, ${TESTS.length} results each, ${bytes.length} bytes, synthetic`);
}
