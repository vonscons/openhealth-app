import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as core from "../../core/index.js";
import { vaultFromDraft } from "../../core/pdf/layout.js";
import { MAX_BYTES, openLabReport } from "../../core/pdf/open.js";
import { LIMITS, readPdf } from "../../core/pdf/read.js";
import { pdfFile, samplePdf, sampleVisits, text, visitPage } from "../../fixtures/generate-lab-report.mjs";

const vault = JSON.parse(readFileSync(new URL("../../fixtures/OH-SUBJ-002.json", import.meta.url), "utf8"));
const committed = readFileSync(new URL("../../fixtures/OH-SUBJ-002-lab-report.pdf", import.meta.url));
const read = (buffer) => readPdf(new Uint8Array(buffer));
const coded = (code) => (e) => e.code === code;
/** The sample with one change per page. */
const changed = (change) => pdfFile(sampleVisits(vault).map((v) => { const page = structuredClone(v); change(page); return visitPage(page); }));
const setFact = (label, value, on) => (p) => { if (!on || p.number === on) p.facts.find(([k]) => k === label)[1] = value; };
const draft = await read(committed);

test("the committed PDF is what the generator writes", () => assert.ok(samplePdf(vault).equals(committed)));

test("every value read equals the record, and the patient, dates and places are there", () => {
  assert.equal(draft.rows.length, 38);
  for (const r of draft.rows) {
    const record = vault.records.find((v) => v.name === r.name && v.collectedAt === r.collectedAt);
    assert.deepEqual([r.value, r.unit], [record.value, record.unit]);
    assert.equal(r.printed, String(record.value));
    assert.ok(r.page >= 1 && r.line > 0 && r.box.width > 0 && r.box.height > 0);
  }
  assert.equal(new Set(draft.rows.map((r) => r.id)).size, 38);
  assert.deepEqual(draft.document, { laboratory: vault.records[0].organization, patient: vault.identity.fullName, dateOfBirth: vault.identity.dateOfBirth,
    recordNumber: vault.identity.medicalRecordNumber, handle: vault.handle, orderedBy: vault.records[0].author, pages: 2 });
});

test("the line without a number is listed, not guessed", () =>
  assert.deepEqual(draft.unread.map((u) => [u.page, u.text, u.reason]), [[2, "Homocysteine  repeat sample requested", "not-in-layout"]]));

test("a value, unit, name or place that is not exact goes to the unread list", async () => {
  const cases = [
    ["value", ["Ferritin", "<10", "ng/mL"]], ["value", ["Ferritin", "1,2", "ng/mL"]], ["value", ["Ferritin", "128 H", "ng/mL"]], ["value", ["Ferritin", "-5", "ng/mL"]],
    ["value", ["Ferritin", "012", "ng/mL"]], ["value", ["Ferritin", "1e3", "ng/mL"]], ["unit", ["Ferritin", "128", "ng/ml"]], ["unit", ["Ferritin", "128", "furlongs"]],
    ["name", ["1 Ferritin", "128", "ng/mL"]], ["not-in-layout", ["Ferritin", "128", ""]],
  ];
  for (const [reason, row] of cases) {
    const { rows, unread } = await read(changed((p) => { p.rows = [["ALT", "34", "U/L"], row]; }));
    assert.deepEqual([rows.length, unread.length, unread[0].reason], [2, 2, reason], row.join());
  }
  const { rows, unread } = await read(changed((p) => { p.extra = text(200, 568, 10, "maybe"); }));
  assert.equal(rows.some((r) => r.name === "Fasting Glucose"), false);
  assert.equal(unread.filter((u) => /maybe/.test(u.text)).length, 2);
});

test("text that is off the page or printed over a value is not read as a value", async () => {
  const over = await read(changed((p) => { p.extra = text(302, 568, 10.5, "999"); }));
  assert.equal(over.rows.some((r) => r.name === "Fasting Glucose"), false);
  const outside = await read(changed((p) => { p.extra = text(700, 100, 10, "outside"); }));
  assert.equal(outside.rows.length, 38); // pdf.js drops text that lies outside the page
});

test("a date that can't be read or doesn't exist takes its page's values out", async () => {
  for (const bad of ["31 Feb 2026, 08:15 +07:00", "08/14/2026", "14 Aug 2026", "14 Aug 2026, 25:15 +07:00"]) {
    const { rows, unread } = await read(changed(setFact("Collected", bad, 1)));
    assert.equal(rows.length, 19, bad);
    assert.ok(rows.every((r) => r.page === 2));
    assert.equal(unread.filter((u) => u.reason === "date").length, 19);
  }
});

test("two results for one test at one time are both left out", async () => {
  const { rows, unread } = await read(changed((p) => { p.rows.push(["ferritin", "7", "ng/mL"]); }));
  assert.equal(rows.some((r) => /ferritin/i.test(r.name)), false);
  assert.equal(unread.filter((u) => u.reason === "duplicate").length, 4);
  for (const other of [["Ferritin", "<5", "ng/mL"], ["Ferritin", "5.9", "g/L"], ["Ferritin", "see note", ""]]) {
    const mixed = await read(changed((p) => { p.rows.push(other); }));
    assert.equal(mixed.rows.some((r) => r.name === "Ferritin"), false, other.join());
    assert.equal(mixed.unread.filter((u) => /Ferritin/.test(u.text)).length, 4);
  }
});

test("a second footer or page number is listed, not dropped", async () => {
  const { unread } = await read(changed((p) => { p.extra = text(56, 120, 10, `Page ${p.number}`); }));
  assert.equal(unread.filter((u) => /^Page \d$/.test(u.text)).length, 2);
});

test("each kind of file that can't be used is refused with its own code", async () => {
  const locked = pdfFile([visitPage(sampleVisits(vault)[0])], { trailer: `/ID [<${"00".repeat(16)}> <${"00".repeat(16)}>] /Encrypt << /Filter /Standard /V 2 /R 3 /Length 128 /P -4 /O <${"11".repeat(32)}> /U <${"22".repeat(32)}> >>` });
  const page = visitPage(sampleVisits(vault)[0]);
  const cases = {
    "too-large": Buffer.concat([committed, Buffer.alloc(MAX_BYTES)]),
    "not-a-pdf": Buffer.from("PK not a pdf"),
    damaged: Buffer.from("%PDF-1.4\nnothing else"),
    password: locked,
    "too-many-pages": pdfFile(Array(LIMITS.pages + 1).fill(page)),
    "too-much-text": pdfFile([Array(LIMITS.items + 50).fill(0).map((_, i) => text(50 + (i % 9) * 50, 800 - (i % 700), 10, "x")).join("\n")]),
    "no-text": pdfFile(["0.5 g 50 50 300 300 re f"]),
    "no-synthetic-mark": changed((p) => { p.mark = "LAB REPORT"; }),
    "unknown-layout": changed((p) => { p.layout = "Another Lab, page style 7"; }),
    "mixed-documents": changed(setFact("Patient", "Somebody E. Invented", 2)),
    "hidden-text": changed((p) => { p.extra = `3 Tr ${text(56, 100, 10, "hidden")} 0 Tr`; }),
    "nothing-read": changed((p) => { p.rows = [["Ferritin", "pending", "ng/mL"]]; }),
  };
  for (const [code, file] of Object.entries(cases)) await assert.rejects(read(file), coded(code), code);
  assert.equal(new Set(Object.keys(cases)).size, 12);
  // One unmarked or unreadable page is enough.
  await assert.rejects(read(changed((p) => { if (p.number === 2) p.mark = "LAB REPORT"; })), coded("no-synthetic-mark"));
  await assert.rejects(read(pdfFile([page, "0.5 g 50 50 300 300 re f"])), coded("no-text"));
});

test("random damage never ends in an unknown error", async () => {
  let seed = 7;
  const next = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 150; i++) {
    const copy = Buffer.from(committed);
    for (let j = 0; j < 4; j++) copy[next(copy.length)] = next(256);
    try { for (const r of (await read(copy)).rows) assert.ok(Number.isFinite(r.value) && r.collectedAt); }
    catch (e) { assert.equal(typeof e.code, "string", e.stack); assert.notEqual(e.code, "ERR_ASSERTION"); }
  }
});

test("the confirmed rows become a record that the airlock accepts", async () => {
  const chosen = draft.rows.slice(0, 20).map((r) => r.id);
  const made = vaultFromDraft(draft, chosen);
  assert.equal(made.records.length, 20);
  // The sample's weight is self-reported. In the PDF the laboratory names it, so only its source differs.
  for (const r of made.records) assert.deepEqual(r, { ...vault.records.find((v) => v.name === r.name && v.collectedAt === r.collectedAt), verification: "Lab report (synthetic)" });
  assert.deepEqual(core.shareGroups(vaultFromDraft(draft, draft.rows.map((r) => r.id))).map((g) => [g.id, g.count]), [["glucose", 8], ["lipids", 10], ["weight", 2], ["labs", 18]]);
  const { packet, bytes } = await core.buildChosenPacket(made, core.shareGroups(made).map((g) => g.id));
  await core.assertPacket(packet);
  assert.ok(core.scanOutbound(bytes, made).ok);
  assert.ok(core.scanOutbound(bytes, vault).ok);
  assert.throws(() => vaultFromDraft(draft, []), coded("nothing-confirmed"));
  assert.throws(() => vaultFromDraft(draft, ["p9-9"]), coded("unknown-row"));
});

test("the page side ends the worker after an answer, a refusal, a crash and the time limit", async () => {
  const fake = (reply) => {
    const w = { ended: 0, terminate() { this.ended++; }, postMessage() { queueMicrotask(() => reply(w)); } };
    queueMicrotask(() => w.onmessage({ data: { ready: true } }));
    return w;
  };
  // The page awaits the file first, so the worker is made inside startWorker.
  const start = async (reply, check) => { let w; await check(openLabReport(new Blob([committed]), () => (w = fake(reply)), { timeLimit: 50 })); assert.equal(w.ended, 1); };
  await start((w) => w.onmessage({ data: { draft } }), async (p) => assert.deepEqual(await p, draft));
  await start((w) => w.onmessage({ data: { code: "password" } }), (p) => assert.rejects(p, coded("password")));
  await start((w) => w.onmessage({ data: { code: "toString" } }), (p) => assert.rejects(p, coded("reader-failed")));
  for (const data of [null, undefined, "ready", { ready: true }, { code: ["password"] }, { code: 1 }, { draft: {} }, { draft: { ...draft, rows: [{ ...draft.rows[0], value: "104" }] } }])
    await start((w) => w.onmessage({ data }), (p) => assert.rejects(p, coded("reader-failed")));
  await start((w) => w.onerror({}), (p) => assert.rejects(p, coded("reader-failed")));
  await start(() => {}, (p) => assert.rejects(p, coded("timeout")));
  await assert.rejects(openLabReport(new Blob([committed]), () => { throw new Error("blocked"); }), coded("reader-failed"));
  await assert.rejects(openLabReport(new Blob([Buffer.alloc(MAX_BYTES + 1)]), () => assert.fail("started")), coded("too-large"));
});

const refusedAs = (code, extra, options) => assert.rejects(read(pdfFile(sampleVisits(vault).map((v) => visitPage({ ...v, extra })), options)), coded(code), extra);

test("a page that draws anything else than this layout is refused", async () => {
  const value = text(300, 100, 10, "9.9");
  const cases = {
    transparent: `/G1 gs ${value}`, clipped: `q 0 0 0 0 re W n ${value} Q`, tiny: text(300, 100, 0.5, "9.9"), raised: text(312, 572, 6, "3"), white: text(300, 100, 10, "9.9", { color: "1 1 1" }),
    stretched: `50 Tz ${value}`, turned: "0.06 0.12 0.14 rg BT /F1 10 Tf 0 1 -1 0 300 100 Tm (9.9) Tj ET", "covered by a shape": "1 g 290 560 100 20 re f", "covered by a line": "20 w 290 568 m 390 568 l S", "scaled down": `q 0.01 0 0 0.01 0 0 cm ${value} Q`,
  };
  for (const [what, extra] of Object.entries(cases)) {
    const file = pdfFile(sampleVisits(vault).map((v) => visitPage({ ...v, extra })));
    const ready = Buffer.from(file.toString("latin1").replaceAll("/Resources << ", "/Resources << /ExtGState << /G1 << /ca 0.01 /CA 0.01 >> >> "), "latin1");
    await assert.rejects(read(what === "transparent" ? ready : file), coded("unexpected-content"), what);
  }
  await refusedAs("hidden-text", `7 Tr ${value}`);
});

test("hidden text is not missed when something else on the page can't be drawn", async () => {
  const stream = (dict, body) => `<< /Type /XObject ${dict} /Length ${body.length} >>\nstream\n${body}\nendstream`;
  const picture = stream("/Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray", "0");
  const steps = "0.5 w 56 100 m 57 100 l S\n".repeat(1500); // pdf.js hands the list over in parts, so it can also end halfway
  const cases = {
    "a picture": ["/X1 Do", picture], "a picture after many steps": [`${steps}/X1 Do`, picture], "an inline picture": ["BI /W 1 /H 1 /BPC 8 /CS /G ID 0 EI"],
    "a picture mask": ["/X1 Do", stream("/Subtype /Image /ImageMask true /Width 1 /Height 1 /BitsPerComponent 1", "0")],
    "a broken JPEG": ["/X1 Do", stream("/Subtype /Image /Filter /DCTDecode /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray", "zz")],
    "a picture inside a form": ["/X1 Do", stream("/Subtype /Form /BBox [0 0 595 842] /Resources << /XObject << /X2 11 0 R >> >>", "/X2 Do"), picture],
    "an object of an unknown kind": ["/X1 Do", stream("/Subtype /Nope", "x")], "a missing shading": ["/S9 sh"], "a missing pattern": ["/Pattern cs /P9 scn 0 0 10 10 re f"], "a missing layer": ["/OC /L9 BDC EMC"],
  };
  for (const [what, [draw, ...objects]] of Object.entries(cases)) for (const hidden of ["", `3 Tr ${text(300, 100, 10, "9.9")} 0 Tr`]) {
    const file = pdfFile(sampleVisits(vault).map((v) => visitPage({ ...v, extra: `${draw}\n${hidden}` })), { objects }).toString("latin1");
    await assert.rejects(read(Buffer.from(file.replaceAll("/Resources << ", "/Resources << /XObject << /X1 10 0 R >> "), "latin1")), coded("unexpected-content"), what);
  }
});

test("a font that draws one character and reads as another is refused", async () => {
  const map = "/CIDInit /ProcSet findresource begin begincmap 1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfchar <39> <0031> endbfchar endcmap end";
  const file = pdfFile(sampleVisits(vault).map(visitPage), { objects: [`<< /Length ${map.length} >>\nstream\n${map}\nendstream`] });
  await assert.rejects(read(Buffer.from(file.toString("latin1").replaceAll("/BaseFont /Helvetica ", "/ToUnicode 10 0 R /BaseFont /Helvetica "), "latin1")), coded("unexpected-content"));
});

test("a font inside the file is refused", async () => {
  const font = readFileSync(new URL("../../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf", import.meta.url), "latin1");
  const objects = ["<< /Type /FontDescriptor /FontName /Helvetica /Flags 32 /FontBBox [0 0 1000 1000] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 /FontFile2 11 0 R >>",
    `<< /Length ${font.length} /Length1 ${font.length} >>\nstream\n${font}\nendstream`];
  const file = pdfFile(sampleVisits(vault).map(visitPage), { objects }).toString("latin1").replaceAll("/Subtype /Type1 /BaseFont /Helvetica ", "/Subtype /TrueType /FontDescriptor 10 0 R /BaseFont /Helvetica ");
  await assert.rejects(read(Buffer.from(file, "latin1")), coded("unexpected-content"));
});

test("links, notes and form fields are refused", async () => {
  const kinds = ["/Subtype /Link /A << /S /URI /URI (https://example.com) >>", "/Subtype /FreeText /Contents (9.9) /DA (/F1 10 Tf)", "/Subtype /Widget /FT /Tx /T (a) /V (9.9)", "/Subtype /Text /F 2 /Contents (hidden)", "/Subtype /Stamp"];
  for (const kind of kinds) {
    const file = pdfFile(sampleVisits(vault).map(visitPage)).toString("latin1").replaceAll("/MediaBox", `/Annots [<< /Type /Annot /Rect [300 560 380 580] ${kind} >>] /MediaBox`);
    await assert.rejects(read(Buffer.from(file, "latin1")), coded("unexpected-content"), kind);
  }
});

test("text in a layer that can be switched off is refused", async () => {
  const file = pdfFile(sampleVisits(vault).map((v) => visitPage({ ...v, extra: `/OC /L1 BDC ${text(300, 100, 10, "9.9")} EMC` })),
    { catalog: "/OCProperties << /OCGs [10 0 R] /D << /OFF [10 0 R] >> >> ", objects: ["<< /Type /OCG /Name (Hidden) >>"] });
  await assert.rejects(read(Buffer.from(file.toString("latin1").replaceAll("/Resources << ", "/Resources << /Properties << /L1 10 0 R >> "), "latin1")), coded("unexpected-content"));
});

test("an overprinted twin of a result takes both out", async () => {
  const twin = text(56, 130, 10.5, "Ferritin") + text(300, 130, 10.5, "128") + text(302, 130, 10.5, "999") + text(400, 130, 10.5, "ng/mL");
  const { rows, unread } = await read(changed((p) => { p.extra = twin; }));
  assert.equal(rows.some((r) => r.name === "Ferritin"), false);
  assert.deepEqual(unread.filter((u) => /Ferritin/.test(u.text)).map((u) => u.reason), ["duplicate", "position", "duplicate", "position"]);
});

test("a second date, label or table header is refused", async () => {
  const facts = [text(56, 130, 10, "Collected") + text(170, 130, 10, "18 Nov 2026, 08:15 +07:00"), text(56, 130, 10, "Collected: 18 Nov 2026"), text(56, 130, 10, "Results of 18 Nov 2026"),
    text(56, 130, 10, "Patient") + text(170, 130, 10, "Somebody Else"), text(56, 130, 10, "Test") + text(300, 130, 10, "Result") + text(400, 130, 10, "Unit")];
  for (const extra of facts) await refusedAs("unknown-layout", extra);
});

test("a fragment close to a row takes the row out", async () => {
  // Platelets stand on height 194: a raised 3, a wrapped word under it, and a fragment a little higher.
  const row = draft.rows.find((r) => r.name === "Platelets");
  for (const extra of [text(320, row.box.y + 4, 9, "3"), text(56, row.box.y - 12, 9, "estimated"), text(320, row.box.y + 1, 10, "5")]) {
    const { rows, unread } = await read(changed((p) => { p.extra = extra; }));
    assert.equal(rows.some((r) => r.name === "Platelets"), false, extra);
    assert.ok(unread.some((u) => /Platelets/.test(u.text) && u.reason === "position"));
  }
});

test("impossible time zones and birth dates are not accepted", async () => {
  for (const zone of ["+14:01", "+15:00", "-12:30", "-00:00", "+07:60"]) assert.equal((await read(changed(setFact("Collected", `14 Aug 2026, 08:15 ${zone}`, 1)))).rows.length, 19, zone);
  for (const zone of ["+14:00", "-12:00", "+05:45", "+00:00"]) assert.equal((await read(changed(setFact("Collected", `14 Aug 2026, 08:15 ${zone}`, 1)))).rows.length, 38, zone);
  for (const born of ["9 Mar 1884", "9 Mar 0084", "9 Mar 2027"]) await assert.rejects(read(changed(setFact("Date of birth", born))), coded("unknown-layout"), born);
});

test("the pdf.js files in the bundle build no code from text", () => {
  for (const name of ["pdf.mjs", "pdf.worker.mjs"]) {
    const source = readFileSync(new URL(`../../node_modules/pdfjs-dist/legacy/build/${name}`, import.meta.url), "utf8")
      .replace("(function () { return this; })() || Function('return this')();", ""); // a polyfill's last resort, never reached where globalThis exists
    assert.doesNotMatch(source, /isEvalSupported|\beval\s*\(|\bFunction\s*\(/, name);
  }
});
