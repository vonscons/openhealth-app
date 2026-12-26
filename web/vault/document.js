// The document as a form. Its labels and lines always stand. What is filled in is either readable or covered by squares, never both.
// Covered means gone: the covered text is not in the page at all, so no screen reader, copy or print can find it.
// A locked form is one fixed template, the same for every record. The squares take their shades from the sealed file's own bytes.
import { shareGroups } from "../../core/index.js";
import { formatDate, partsOf } from "./airlock-view.js";
import { FADE_IN, FADE_OUT, MOTION, play } from "./motion.js";
import { el, icon } from "./ui.js";
import { WORDS } from "./words.js";

/** Every form has these groups, whatever the record holds. Anything else gets a place in the table, but only on an open form. */
const BLOCKS = [["allergies", "Allergies"], ["weight", "Weight"], ["medications", "Medications"]];
const TESTS = [["glucose", "Glucose and Insulin"], ["lipids", "Cholesterol and Lipids"], ["labs", "Other Labs"]];
export const GROUPS = [...BLOCKS, ...TESTS];
const PATIENT = ["Name", "Date of birth", "Record number", "Share code", "Ordered by", "Laboratory"];
const LINES = 2, ROWS = 5; // what a block and a table group show before the rest is opened
const ABSENT = "Not in this record"; // never "none": a missing allergy doesn't mean there is none
const SQUARE = 0.375, GAP = 0.09375; // rem, so the squares grow with the page
const MOST_PIXELS = 1920; // across one canvas, for very large screens

/** The encrypted record inside a sealed file, as bytes. */
export function squaresFrom(sealed) {
  const text = atob(JSON.parse(new TextDecoder().decode(sealed)).content.data);
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

const redraw = new WeakMap();
const sizes = new ResizeObserver((seen) => { for (const { target } of seen) redraw.get(target)?.(); });

/** One place on the form. `kind` alone decides how wide its squares are. */
function slot(kind, n) {
  const words = el("span", { className: "words" }), node = el("span", { className: `slot ${kind}` }, words);
  let canvas = null, bytes = null;
  const draw = () => {
    const { clientWidth: width, clientHeight: height } = canvas, scale = Math.min(devicePixelRatio || 1, MOST_PIXELS / width);
    if (!width || !height) return; // not on screen: it is drawn once it is
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const pen = canvas.getContext("2d"), style = getComputedStyle(canvas), shades = [1, 2, 3].map((i) => style.getPropertyValue(`--square-${i}`));
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) * scale, side = Math.max(1, Math.round(SQUARE * rem)), cell = side + Math.max(1, Math.round(GAP * rem));
    const columns = Math.floor((canvas.width + cell - side) / cell), rows = Math.floor((canvas.height + cell - side) / cell);
    for (let i = 0; i < columns * rows; i++) {
      pen.fillStyle = shades[bytes[(n * 61 + i) % bytes.length] % 3];
      pen.fillRect((i % columns) * cell, Math.floor(i / columns) * cell, side, side); // whole pixels stay crisp
    }
  };
  return {
    node, words,
    say(text) { words.textContent = text; },
    /** Draws the squares once. Afterwards only their opacity and position may move. */
    cover(from) {
      if (canvas) return canvas;
      bytes = from;
      canvas = el("canvas", { "aria-hidden": "true" });
      redraw.set(canvas, () => canvas && draw());
      node.append(canvas);
      sizes.observe(canvas);
      draw();
      return canvas;
    },
    bare() { canvas?.remove(); canvas = null; },
  };
}

const hidden = (text = "") => el("span", { className: "hidden" }, text);
const field = (name, value, mono) => el("div", {}, el("dt", {}, name), el("dd", { className: mono ? "mono" : "" }, value));
const markersOf = (entries) => [...Map.groupBy(entries, (e) => `${e.name}\0${e.unit}`).values()];
const visitsOf = (entries) => { const days = [...new Set([...entries].sort((a, b) => a.order - b.order).map((e) => e.when))]; return [days[0], days.length > 1 ? days.at(-1) : null]; };
const readings = (entries) => el("ul", { className: "all-results", role: "list" }, ...markersOf(entries).map((m) => el("li", {}, el("h4", {}, m[0].name, m[0].unit && el("small", {}, m[0].unit)),
  el("dl", {}, ...m.map((e) => field(e.id ? `${e.when}, ${e.id}` : e.when, String(e.value)))))));

/**
 * One group, as a block or as rows of the table. A part has its slots in reading order, and what they say in `words`.
 * On an open form `tail` holds the button that shows every entry. `full` is where they then appear.
 */
function groupPart(id, label, { heading, tail, slots, lines, full, shows, words }, data) {
  const spoken = hidden(), entries = data?.entries ?? [], used = Math.ceil(words.length / (slots.length / lines.length));
  heading.append(spoken);
  const shut = () => { full.replaceChildren(); full.hidden = true; };
  const settle = (covered) => {
    spoken.textContent = covered ? ", hidden" : "";
    shut();
    tail.replaceChildren();
    if (covered || !data) return;
    if (entries.length <= shows) return;
    const name = `Show All ${entries.length}`;
    const toggle = el("button", { type: "button", className: "link", "aria-expanded": "false", onclick: () => {
      const open = toggle.getAttribute("aria-expanded") !== "true";
      toggle.setAttribute("aria-expanded", String(open));
      toggle.firstChild.textContent = open ? "Show Less" : name;
      for (const line of lines) line.hidden = open;
      if (open) { full.append(el(full.tagName === "TR" ? "td" : "div", { colSpan: 4 }, readings(entries))); full.hidden = false; } else shut();
    } }, name, hidden(` in ${label}`));
    tail.replaceChildren(toggle);
  };
  /** Places the record doesn't use stay empty, so nothing below them moves. */
  const fit = (covered) => lines.forEach((line, i) => {
    line.hidden = false;
    if (covered || i >= Math.max(1, used)) line.setAttribute("aria-hidden", "true"); else line.removeAttribute("aria-hidden");
  });
  return { id, slots, words, settle, fit };
}

function blockPart(id, label, next, data) {
  const slots = Array.from({ length: LINES }, () => slot("item", next()));
  const entries = data?.entries ?? [], said = (e) => [e.name, e.typeOnly ? "drug type only" : `${e.value} ${e.unit}`.trim()].join(", ");
  // Weight is one marker, so its lines are the first and the last visit. The others list what there is.
  const ends = entries.length > 1 ? [entries[0], entries.at(-1)] : entries;
  const words = !entries.length ? [ABSENT] : id === "weight" && markersOf(entries).length === 1 ? ends.map((e) => `${e.value} ${e.unit}, ${e.when}`) : entries.slice(0, LINES).map(said);
  const lines = slots.map((s) => el("p", { className: "line" }, s.node)), heading = el("h3", {}, label), tail = el("span", { className: "tail" }), full = el("div", { hidden: true });
  return { node: el("section", { className: `block ${id}` }, el("div", { className: "group-head" }, heading, tail), ...lines, full),
    ...groupPart(id, label, { heading, tail, slots, lines, full, words, shows: words.length }, data) };
}

function rowsPart(id, label, next, data, [first, last]) {
  const cells = Array.from({ length: ROWS }, () => ["name", "value", "value", "unit"].map((kind) => slot(kind, next())));
  const markers = markersOf(data?.entries ?? []), on = (m, day) => (day ? String(m.findLast((e) => e.when === day)?.value ?? "") : "");
  const words = !markers.length ? [ABSENT] : markers.slice(0, ROWS).flatMap((m) => [m[0].name, on(m, first), on(m, last), m[0].unit]);
  const shows = markers.slice(0, ROWS).reduce((n, m) => n + m.filter((e) => e.when === first || e.when === last).length, 0);
  const inside = (s) => el("div", { className: "line" }, s.node);
  const lines = cells.map(([name, a, b, unit]) => el("tr", {}, el("th", { scope: "row" }, inside(name)), el("td", {}, inside(a)), el("td", {}, inside(b)), el("td", {}, inside(unit))));
  const heading = el("h3", {}, label), tail = el("span", { className: "tail" }), full = el("tr", { hidden: true });
  return { node: el("tbody", {}, el("tr", {}, el("th", { colSpan: 4, scope: "rowgroup" }, el("div", { className: "group-head" }, heading, tail))), ...lines, full),
    ...groupPart(id, label, { heading, tail, slots: cells.flat(), lines, full, words, shows }, data) };
}

/**
 * The form, one page. `content` comes from yourDocument or agentsCopy. Without it the form is locked, and always the same.
 * With `covered` it starts out as the locked form, and lift() takes the squares away from the top down.
 */
export function documentPage({ title, content = null, bytes = null, covered = false, tone = "yours" }) {
  let count = 0;
  const next = () => count++;
  const find = (id) => content?.groups.find((g) => g.id === id) ?? null;
  const extras = content?.groups.filter((g) => !GROUPS.some(([id]) => id === g.id)) ?? [];
  const tests = [...TESTS.map(([id, label]) => [id, label, find(id)]), ...extras.map((g) => [g.id, g.label, g])];
  const visits = visitsOf(tests.flatMap(([, , g]) => g?.entries ?? []));

  const patient = PATIENT.map(() => slot("field", next())), said = patient.map(() => hidden());
  const dates = [slot("date", next()), slot("date", next())];
  const blocks = BLOCKS.map(([id, label]) => blockPart(id, label, next, find(id)));
  const rows = tests.map(([id, label, g]) => rowsPart(id, label, next, g, visits));
  const head = { id: "patient", slots: patient, words: content?.patient ?? [], settle: (gone) => said.forEach((s, i) => { s.textContent = gone || head.words[i] === null ? "Hidden" : ""; }), fit() {} };
  const days = { id: "dates", slots: dates, words: visits, settle() {}, fit() {} };
  const parts = [head, ...blocks, days, ...rows], held = (id) => Boolean(content?.held?.has(id));

  const mark = el("p", { className: "document-mark" }), setMark = (name, text) => mark.replaceChildren(...(text ? [icon(name), text] : []));
  const node = el("article", { className: `document ${tone}`, "aria-label": title }, el("div", { className: "sheet" },
    el("header", { className: "document-head" }, el("h2", {}, tone === "agents" ? WORDS.copy : WORDS.yoursHead), mark),
    el("dl", { className: "patient" }, ...PATIENT.map((name, i) => field(name, [patient[i].node, said[i]]))),
    el("div", { className: "blocks" }, ...blocks.map((b) => b.node)),
    el("table", {}, el("thead", {}, el("tr", {}, el("th", { scope: "col" }, "Test"), ...dates.map((d, i) => el("th", { scope: "col" }, hidden(i ? "Last visit " : "First visit "), d.node)), el("th", { scope: "col" }, "Unit"))), ...rows.map((r) => r.node))));

  /** null stands for a value that never becomes readable here. */
  const isGone = (p, i) => p.covered || p.words[i] === null;
  const blank = (p, i) => p.id === "dates" && !p.covered && p.words[i] === null; // a second date that doesn't exist
  const fill = (p) => {
    p.slots.forEach((s, i) => { const gone = isGone(p, i); s.say(gone ? "" : p.words[i] ?? ""); if (gone && !blank(p, i)) s.cover(bytes); else s.bare(); });
    p.settle(p.covered);
    p.fit(p.covered);
    if (p.node && extras.some((g) => g.id === p.id)) p.node.hidden = locked;
  };
  let locked = !content || covered;
  for (const p of parts) { p.covered = locked || held(p.id); fill(p); }
  if (locked) setMark("lock", "Locked");

  /** Squares land on the words before the words go, and words stand before the squares leave. So no line is ever empty. */
  const land = (s, delay, ms) => [{ node: s.cover(bytes), frames: [{ opacity: 0, transform: "translateY(-0.25rem)" }, { opacity: 1, transform: "none" }], ms, delay, calm: FADE_IN }];
  const leave = (s, delay, ms) => [
    { node: s.words, frames: FADE_IN, ms: ms * 0.5, delay, calm: FADE_IN },
    { node: s.cover(bytes), frames: [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(-0.25rem)" }], ms: ms * 0.7, delay: delay + ms * 0.3, calm: FADE_OUT }];

  /** Locks from the top down, unlocks from the bottom up, line after line. */
  async function move(cover) {
    const list = parts.filter((p) => cover || !held(p.id));
    const finish = () => { locked = cover; for (const p of list) { p.covered = cover; fill(p); } if (!cover) setMark(); };
    if (!node.isConnected) return finish();
    if (cover) for (const p of list) { p.settle(true); p.fit(true); } // an opened list closes, and every place stands again
    const places = list.flatMap((p) => p.slots.map((s, i) => ({ s, text: p.words[i], top: Math.round(s.node.getBoundingClientRect().top) }))).filter((x) => x.text !== null);
    const lines = [...new Set(places.map((x) => x.top))].sort((a, b) => (cover ? a - b : b - a));
    const [total, ms] = cover ? [MOTION.lock, MOTION.lockLine] : [MOTION.lift, MOTION.liftLine], next = (total - ms) / Math.max(1, lines.length - 1);
    const moves = places.flatMap(({ s, text, top }) => {
      const delay = lines.indexOf(top) * next;
      if (!cover) { s.say(text ?? ""); return leave(s, delay, ms); }
      return [...land(s, delay, ms), { node: s.words, frames: [{ opacity: 1 }, { opacity: 1, offset: 0.7 }, { opacity: 0 }], ms, delay, calm: FADE_OUT, then: () => s.say("") }];
    });
    if (cover) setMark("lock", "Locked");
    moves.push({ node: mark, frames: cover ? FADE_IN : FADE_OUT, ms: MOTION.mark, delay: cover ? total - MOTION.mark : 0, calm: cover ? FADE_IN : FADE_OUT });
    const settle = await play(moves);
    finish();
    settle();
  }

  /**
   * The moves that turn what `before` showed into what this page shows. A value made less exact gets a soft tint.
   * Old words are put on this page only if they stood on a page of the same kind. So nothing from the patient's own page
   * is ever on the copy, not even for one frame: there, squares and new words stand from the start.
   */
  function changesFrom(before, { delay = 0, spread = 0, ms = MOTION.change } = {}) {
    const width = node.getBoundingClientRect(), moves = [];
    for (const p of parts) {
      const old = before.parts.find((q) => q.id === p.id);
      p.slots.forEach((s, i) => {
        const was = !old || old.covered || old.words[i] === null ? null : old.words[i] ?? "", now = isGone(p, i) ? null : p.words[i] ?? "";
        if (was === now || (blank(p, i) && !was)) return;
        const tinted = () => { const tint = el("span", { className: "tint", "aria-hidden": "true" }); s.node.append(tint); return { node: tint, frames: [{ opacity: 0 }, { opacity: 1, offset: 0.3 }, { opacity: 0 }], ms: ms + MOTION.tint, then: () => tint.remove() }; };
        if (before.tone !== tone) return now === null || was === null ? null : moves.push({ ...tinted(), delay });
        const at = delay + spread * Math.max(0, (s.node.getBoundingClientRect().left - width.left) / width.width);
        if (was === null) return moves.push(...leave(s, at, ms).map((m, j) => (j ? { ...m, then: () => s.bare() } : m)));
        // What left the copy is gone at once: its squares are there from the first frame and only settle into place.
        if (now === null) return blank(p, i) ? null : moves.push({ node: s.cover(bytes), frames: [{ transform: "translateY(-0.25rem)" }, { transform: "none" }], ms, delay: at });
        const ghost = el("span", { className: "was", "aria-hidden": "true" }, was);
        s.node.append(ghost);
        moves.push({ node: ghost, frames: FADE_OUT, ms, delay: at, calm: FADE_OUT, then: () => ghost.remove() });
        moves.push({ node: s.words, frames: FADE_IN, ms, delay: at, calm: FADE_IN }, { ...tinted(), delay: at });
      });
    }
    return moves;
  }
  return {
    node, parts, tone, changesFrom,
    lift: () => move(false),
    /** `from` are the bytes of the file that was just locked. */
    cover(from) { bytes = from; return move(true); },
  };
}

// ------------------------------------------------------------------ what the form says

const only = (list) => [...new Set(list)].join(", ");
/** The group ID of one record, from the same rules that build the packet. */
export const groupOf = (vault, record) => shareGroups({ ...vault, records: [record] })[0].id;
function grouped(vault, rows, entry) {
  const byGroup = Map.groupBy(rows, (r) => groupOf(vault, r.record));
  return partsOf(vault).map(({ id, label }) => ({ id, label, entries: (byGroup.get(id) ?? []).map(entry) }));
}

/** The patient's own document, from the record on this device. */
export function yourDocument(vault) {
  const { identity, records } = vault;
  const rows = [...records].sort((a, b) => a.collectedAt.localeCompare(b.collectedAt)).map((record) => ({ record }));
  return {
    patient: [identity.fullName, formatDate(identity.dateOfBirth), identity.medicalRecordNumber, vault.handle, only(records.map((r) => r.author)), only(records.map((r) => r.organization))],
    groups: grouped(vault, rows, ({ record: r }) => ({ name: r.name, unit: r.unit, value: r.value, when: formatDate(r.collectedAt), order: Date.parse(r.collectedAt) })),
  };
}

/**
 * The same form as the agent gets it, read back from the outgoing bytes. The record only says which group a row belongs to.
 * A group the patient holds back stays covered here. The packet itself doesn't show that anything was held back.
 */
export function agentsCopy(vault, air) {
  const rows = air ? [...air.rows].sort((a, b) => a.leaf.day - b.leaf.day) : [];
  const groups = grouped(vault, rows, ({ record, leaf }) => ({ name: leaf.name, unit: leaf.unit, value: leaf.value, typeOnly: record.kind === "medication" && record.name !== leaf.name, when: `Day ${leaf.day}`, order: leaf.day, id: leaf.id }));
  return { patient: PATIENT.map((name) => (name === "Share code" && air ? air.shown.handle : null)), groups, held: new Set(groups.filter((g) => !g.entries.length).map((g) => g.id)) };
}
