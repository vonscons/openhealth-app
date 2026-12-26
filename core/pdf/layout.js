// Turns the text of a lab report into a draft for the patient to check. Pure code: no PDF library, no page access.
// It reads one layout, described in core/README.md. Whatever does not fit exactly becomes an unread line. Nothing is guessed.
import { codedError } from "../airlock.js";

export const SYNTHETIC_MARK = "SYNTHETIC TEST DOCUMENT";
export const LAYOUT_MARK = "OpenHealth Sample Lab Report, layout 1";
const FOOTER = "Invented data. No real person, laboratory or result.";
const LABELS = new Map([["Laboratory", "laboratory"], ["Patient", "patient"], ["Date of birth", "dateOfBirth"], ["Record number", "recordNumber"],
  ["Test subject", "handle"], ["Ordered by", "orderedBy"], ["Collected", "collected"]]);
const SAME_ON_EVERY_PAGE = ["laboratory", "patient", "dateOfBirth", "recordNumber", "handle", "orderedBy"];
/** A line that looks like a label, a date or a table header, but not in its one place. It could change what the rows below it mean. */
const MISPLACED = new RegExp(`^(${[...LABELS.keys()].join("|")}|Test\\s+Result)\\b|\\b\\d{1,2} [A-Z][a-z]{2} \\d{4}\\b`, "i");
const COLUMNS = ["Test", "Result", "Unit"];
/** The spellings this layout prints. Another spelling could mean another scale, so it isn't read. */
const UNITS = new Set(["%", "index", "mg/dL", "g/dL", "ng/dL", "ng/mL", "pg/mL", "mg/L", "uIU/mL", "mIU/L", "U/L", "nmol/L", "umol/L", "mmol/L", "10^9/L", "kg"]);
const VITALS = new Set(["Body Weight"]); // measured on the patient, not in the laboratory
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const SAME_LINE = 0.5, SAME_COLUMN = 3, SAME_CELL = 6, LINE_GAP = 6; // points; one point is 1/72 inch

/** "14 Aug 2026" becomes "2026-08-14". Null for any other form and for days that don't exist. */
function readDate(text) {
  const [, d, m, y] = /^(\d{1,2}) ([A-Z][a-z]{2}) (\d{4})$/.exec(text) ?? [];
  const month = MONTHS.indexOf(m) + 1;
  if (!month) return null;
  const iso = `${y}-${String(month).padStart(2, "0")}-${d.padStart(2, "0")}`;
  const date = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(iso) ? iso : null;
}
/** "14 Aug 2026, 08:15 +07:00" becomes "2026-08-14T08:15:00+07:00". */
function readMoment(text = "") {
  const [, day, time, sign, hours, minutes] = /^(.+), ((?:[01]\d|2[0-3]):[0-5]\d) ([+-])(\d\d):([0-5]\d)$/.exec(text) ?? [];
  const date = day && readDate(day);
  const offset = Number(hours) * 60 + Number(minutes);
  // Zones run from -12:00 to +14:00, and "-00:00" means that the zone is unknown.
  const zone = sign === "-" ? offset > 0 && offset <= 720 : offset <= 840;
  return date && zone ? `${date}T${time}:00${sign}${hours}:${minutes}` : null;
}

/** Pieces of text on one height form a line. Pieces that nearly touch form a cell. */
function linesOf({ items }) {
  const lines = [];
  for (const item of items.filter((i) => i.text.trim()).sort((a, b) => b.y - a.y || a.x - b.x)) {
    const line = lines.at(-1);
    if (line && Math.abs(line.y - item.y) <= SAME_LINE) line.items.push(item);
    else lines.push({ y: item.y, items: [item] });
  }
  return lines.map(({ items: parts }, i) => {
    const cells = [];
    for (const p of parts.sort((a, b) => a.x - b.x)) {
      const cell = cells.at(-1), gap = cell ? p.x - cell.end : Infinity;
      if (cell && gap < SAME_CELL) Object.assign(cell, { text: cell.text + (gap > 1 && !/\s$/.test(cell.text) ? " " : "") + p.text, end: Math.max(cell.end, p.x + p.width), odd: cell.odd || p.odd || gap < -1 });
      else cells.push({ text: p.text, x: p.x, end: p.x + p.width, odd: p.odd });
    }
    for (const c of cells) c.text = c.text.trim();
    const x = cells[0].x, bottom = Math.min(...parts.map((p) => p.y)), top = Math.max(...parts.map((p) => p.y + p.height));
    return { line: i + 1, cells, text: cells.map((c) => c.text).join("  "), odd: cells.some((c) => c.odd),
      box: { x, y: bottom, width: Math.max(...cells.map((c) => c.end)) - x, height: top - bottom } };
  });
}

const sameName = (name) => name.toLowerCase().replace(/\s+/g, " ");
function readPage(page, number) {
  const facts = {}, rows = [], unread = [], names = [];
  const expected = new Set([SYNTHETIC_MARK, LAYOUT_MARK, FOOTER, `Page ${number}`]); // each may appear once; a second one is listed
  const skip = ({ line, text, box }, reason) => unread.push({ page: number, line, text, reason, box });
  let columns = null;
  const lines = linesOf(page);
  const tooClose = ({ box }) => lines.some((o) => o.box !== box && o.box.y < box.y + box.height + LINE_GAP && box.y < o.box.y + o.box.height + LINE_GAP);
  for (const l of lines) {
    const [first, second, ...rest] = l.cells;
    if (l.odd) { names.push(sameName(first.text)); skip(l, "position"); }
    else if (expected.delete(l.text)) continue;
    else if (!columns && LABELS.has(first.text) && second && !rest.length) {
      const key = LABELS.get(first.text);
      if (key in facts) throw codedError("unknown-layout", "A label appears twice on one page");
      facts[key] = second.text;
    } else if (!columns && l.cells.map((c) => c.text).join() === COLUMNS.join()) columns = l.cells.map((c) => c.x);
    else if (MISPLACED.test(l.text)) throw codedError("unknown-layout", "A label, date or table header is out of place");
    else if (!columns) skip(l, "not-in-layout");
    else {
      names.push(sameName(first.text));
      const inPlace = l.cells.length === 3 && l.cells.every((c, i) => Math.abs(c.x - columns[i]) <= SAME_COLUMN);
      const [name, value, unit] = l.cells.map((c) => c.text);
      if (!inPlace) skip(l, "not-in-layout");
      // A raised "3" next to "10", or a wrapped word, belongs to the value. Without it the value would be wrong.
      else if (tooClose(l)) skip(l, "position");
      else if (!/^[A-Za-z][\x20-\x7e]{0,59}$/.test(name)) skip(l, "name");
      else if (!/^(0|[1-9]\d{0,5})(\.\d{1,4})?$/.test(value)) skip(l, "value");
      else if (!UNITS.has(unit)) skip(l, "unit");
      else rows.push({ name, value: Number(value), printed: value, unit, page: number, line: l.line, text: l.text, box: l.box });
    }
  }
  return { facts, columns, rows, unread, names, skip };
}

/**
 * pages: [{items: [{text, x, y, width, height, odd}]}], in points from the bottom left. `odd` marks text that is turned or off the page.
 * `problem` is a code that refuses the page. Returns {document, rows, unread}. Throws an error with a code when the file as a whole is refused.
 */
export function readLayout(pages) {
  if (!pages.length || pages.some((p) => !p.items.some((i) => i.text.trim()))) throw codedError("no-text", "A page has no text. It may be a scan");
  const texts = pages.map((p) => linesOf(p).filter((l) => !l.odd).map((l) => l.text));
  if (!texts.every((t) => t.includes(SYNTHETIC_MARK))) throw codedError("no-synthetic-mark", "A page is not marked as synthetic");
  if (!texts.every((t) => t.includes(LAYOUT_MARK))) throw codedError("unknown-layout", "This is not the supported layout");
  const refused = pages.find((p) => p.problem);
  if (refused) throw codedError(refused.problem, "A page holds something this layout does not have, such as a picture, a link or a form field");

  const read = pages.map((p, i) => readPage(p, i + 1));
  if (read.some((p) => !p.columns || SAME_ON_EVERY_PAGE.some((k) => !p.facts[k]))) throw codedError("unknown-layout", "A label or the table is missing");
  const { collected: _, ...facts } = read[0].facts;
  if (read.some((p) => SAME_ON_EVERY_PAGE.some((k) => p.facts[k] !== facts[k]))) throw codedError("mixed-documents", "The pages do not belong to one report");
  const dateOfBirth = readDate(facts.dateOfBirth);
  const born = Date.parse(dateOfBirth);
  const plausible = dateOfBirth >= "1900" && read.every((p) => !readMoment(p.facts.collected) || born <= Date.parse(readMoment(p.facts.collected)));
  if (!dateOfBirth || !plausible || !/^OH-SUBJ-\d{3}$/.test(facts.handle)) throw codedError("unknown-layout", "The patient block can't be read");

  // Counts every line of the table, also those that could not be read: "32" next to an unreadable "<5" is still two results.
  const seen = new Map();
  const keyOf = (p, name) => `${sameName(name)}\0${Date.parse(p.collectedAt)}`;
  for (const p of read) {
    p.collectedAt = readMoment(p.facts.collected);
    if (p.collectedAt) for (const name of p.names) seen.set(keyOf(p, name), (seen.get(keyOf(p, name)) ?? 0) + 1);
  }
  const rows = [];
  for (const p of read) for (const r of p.rows) {
    // Two results for one test at one time: the document doesn't say which one counts, so neither is taken.
    if (!p.collectedAt) p.skip(r, "date");
    else if (seen.get(keyOf(p, r.name)) > 1) p.skip(r, "duplicate");
    else rows.push({ id: `p${r.page}-${r.line}`, name: r.name, value: r.value, printed: r.printed, unit: r.unit, collectedAt: p.collectedAt, page: r.page, line: r.line, box: r.box });
  }
  const unread = read.flatMap((p) => p.unread).sort((a, b) => a.page - b.page || a.line - b.line);
  if (!rows.length) throw codedError("nothing-read", "No result could be read");
  return { document: { ...facts, dateOfBirth, pages: pages.length }, rows, unread };
}

/** The record to seal, made from the rows the patient confirmed. Pass every row kept, unchanged. */
export function vaultFromDraft({ document: d, rows }, confirmedIds) {
  const confirmed = new Set(confirmedIds);
  const kept = rows.filter((r) => confirmed.has(r.id));
  if (!confirmed.size) throw codedError("nothing-confirmed", "Confirm at least one value");
  if (kept.length !== confirmed.size) throw codedError("unknown-row", "A confirmed row is not in the draft");
  return {
    schema: "openhealth.vault/1", synthetic: true, notice: "Invented test data. No real person, clinic or result.", handle: d.handle,
    identity: { fullName: d.patient, dateOfBirth: d.dateOfBirth, medicalRecordNumber: d.recordNumber, clinicianName: d.orderedBy },
    records: kept.map(({ name, value, unit, collectedAt }) => ({ kind: VITALS.has(name) ? "vital" : "lab", name, value, unit, collectedAt, author: d.orderedBy, organization: d.laboratory, verification: "Lab report (synthetic)" })),
  };
}
