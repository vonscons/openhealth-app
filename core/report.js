// The report format and the check that stops an agent from citing or stating anything the packet does not hold.
export const REPORT_SCHEMA = "openhealth.report/1";
const REPORT_KEYS = "caseHandle,findings,model,nonDiagnostic,receivedSha256,schema,synthetic";
const DIAGNOSTIC = /\b(diagnos\w*|diabet\w*|prediabet\w*|disease|syndrome|disorder|you have|suffers?|treat(ment|ed|ing)?|prescri\w*|cure[ds]?|abnormal|unhealthy|dangerous|should (take|start|stop|increase|reduce))\b/i;

// Prose rules. They block known wording and cannot understand meaning, so a human still reads the report.
/** Words that judge a value. "Higher" and "lower" stay allowed: they state a direction, which is checked below. */
const JUDGING = /\b((un)?healthy|(ab)?normal\w*|high|highest|low|lowest|elevated|(sub)?optimal|ideal|good|great|excellent|best|better|bad|poor|worse\w*|worst|improv\w*|concern\w*|worr\w*|alarming|(un)?favou?rabl[ey]|risk\w*|safe|target|(in|within|out of|outside) (the )?range)\b/i;
/** Sizes in words, which the number check cannot verify. */
const SIZE_WORDS = /\b(doubl\w*|halv\w*|half|twice|thrice|tripl\w*|quadrupl\w*|quarter\w*|thirds?|\w*fold|two|three|four|five|six|seven|eight|nine|ten|\w+teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred\w*|sharp\w*|dramatic\w*|significant\w*|substantial\w*|slight\w*|marked(ly)?|large\w*|small\w*|huge\w*|big\w*)\b/i;
const UP = /\b(rose|ris(e|es|en|ing)|increas\w*|higher|climb\w*|gr[eo]w\w*|rais\w*|gain\w*|up|upwards?)\b/i;
const DOWN = /\b(fell|fall(s|en|ing)?|decreas\w*|declin\w*|lower\w*|drop\w*|reduc\w*|shr[aiu]nk\w*|dip(s|ped|ping)?|sank|down|downwards?)\b/i;
const FLAT = /\b(unchanged|stable|steady|constant|the same|no change|(did|does) not change)\b/i;

/** After its own marker name and unit, a sentence may use only these words. So it can't name another marker, listed or not. */
const SENTENCE_WORDS = new Set(`a an and the of on at in by to from for with between over after then than until through across as it its which that this these there both
  was were is are be been has had stood measured recorded read reading readings value values result results marker level levels day days
  first last earlier later initial initially final finally starting start end ending change changed changes changing difference percent total
  went go going moved came remained remains stayed stay showed shows compared dropping
  rose rise rises risen rising increase increased increases increasing higher climbed climb grew raised gained gain up upward upwards
  fell fall falls fallen falling decrease decreased decreases decreasing decline declined declining lower lowered dropped drop reduced reduction down downward downwards
  unchanged stable steady constant same no did does not`.split(/\s+/));
/** Only where one entry is cited, so there is nothing to compare. */
const SINGLE_WORDS = new Set(["listed", "comparison", "possible"]);

const NUMBER = /\d+(?:,\d{3})*(?:\.\d+)?/g;
const DAY_SPAN = /\bdays (\d+) (?:and|to|through) (?:day )?(\d+)/gi;
const toNumber = (n) => Number(n.replaceAll(",", ""));
/** One spelling for every look-alike: full-width letters become plain, invisible characters go. */
const plain = (s) => s.normalize("NFKC").replace(/\p{Cf}/gu, "");
/** The text as a whole word, in any case. A hyphen counts as part of a word: "HDL-C" is not in "Non-HDL-C". */
const wholeWord = (s) => new RegExp(`(?<![\\p{L}\\p{N}-])${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}-])`, "giu");
const round = (n, places) => Number(n.toFixed(places));

/** Numbers a sentence may state: cited values and days, plus change and percent change between two cited values of one marker. */
function allowedNumbers(leaves) {
  const ok = new Set();
  for (const a of leaves) {
    ok.add(a.day);
    if (typeof a.value === "number") ok.add(a.value);
    else for (const n of a.value.match(/\d+(\.\d+)?/g) ?? []) ok.add(Number(n));
    for (const b of leaves) {
      if (a === b || a.name !== b.name || typeof a.value !== "number" || typeof b.value !== "number") continue;
      ok.add(round(Math.abs(b.value - a.value), 2));
      if (a.day < b.day && a.value !== 0) for (const p of [0, 1]) ok.add(round(Math.abs((b.value - a.value) / a.value) * 100, p));
      ok.add(Math.abs(b.day - a.day));
    }
  }
  return ok;
}

/** Problems with what a sentence says about change. Every cited reading must be of one marker. */
function changeProblems(prose, leaves) {
  const problems = [];
  const statedDays = [...prose.matchAll(/\bday (\d+)/gi), ...prose.matchAll(DAY_SPAN)].flatMap(([, ...days]) => days.map(Number));
  for (const day of new Set(statedDays)) if (!leaves.some((l) => l.day === day)) problems.push(`day ${day} is not a cited day`);

  const rows = leaves.filter((l) => typeof l.value === "number").sort((a, b) => a.day - b.day);
  const first = rows[0], last = rows.at(-1);
  const move = rows.length > 1 ? Math.sign(last.value - first.value) : null;
  if ((UP.test(prose) && move !== 1) || (DOWN.test(prose) && move !== -1) || (FLAT.test(prose) && move !== 0)) problems.push("states the wrong direction of change");
  if (/\b(not|never|without)\b|n['\u2019]t\b/i.test(prose.replace(FLAT, " "))) problems.push("uses a negation the check cannot verify");
  const range = move !== null && prose.match(/\bfrom (\d[\d,]*(?:\.\d+)?).*?\bto (\d[\d,]*(?:\.\d+)?)/i);
  if (range && (toNumber(range[1]) !== first.value || toNumber(range[2]) !== last.value)) problems.push("\"from\" and \"to\" are not the first and last cited value");
  if (move) {
    // "3.33 on day 96 and 1.85 on day 0" holds only cited numbers but swaps them. Values and days must come in the same order.
    const days = [...prose.matchAll(/\bday (\d+)/gi)].map((m) => Number(m[1]));
    const values = (prose.replace(DAY_SPAN, " ").replace(/\bday \d+/gi, " ").match(NUMBER) ?? []).map(toNumber);
    const order = (list, a, b) => (list.includes(a) && list.includes(b) ? Math.sign(list.indexOf(b) - list.indexOf(a)) : 0);
    const byValue = order(values, first.value, last.value);
    if (byValue && byValue !== (order(days, first.day, last.day) || 1)) problems.push("swaps the first and last value");
  }
  return problems;
}

/**
 * Returns a list of problems; empty means valid.
 * values[i] is the exact packet value of leafIds[i].
 */
export function reportProblems(report, packet, packetHash) {
  const problems = [];
  const bad = (p) => problems.push(p);
  if (!report || typeof report !== "object" || Array.isArray(report)) return ["report is not an object"];
  if (Object.keys(report).sort().join() !== REPORT_KEYS) bad("report fields do not match the schema");
  if (report.schema !== REPORT_SCHEMA) bad("schema");
  if (report.caseHandle !== packet.handle) bad("caseHandle is not the packet's handle");
  if (report.synthetic !== true) bad("synthetic must be true");
  if (report.nonDiagnostic !== true) bad("nonDiagnostic must be true");
  if (typeof report.model !== "string" || !report.model) bad("model missing");
  if (report.receivedSha256 !== packetHash) bad("receivedSha256 is not the packet hash");
  if (!Array.isArray(report.findings) || !report.findings.length) return [...problems, "no findings"];

  const byId = new Map(packet.leaves.filter((l) => l.kind !== "session").map((l) => [l.id, l]));
  report.findings.forEach((f, i) => {
    const at = `finding ${i + 1}`;
    if (!f || Object.keys(f).sort().join() !== "leafIds,text,values") return bad(`${at}: fields`);
    if (typeof f.text !== "string" || !f.text.trim() || f.text.length > 600) return bad(`${at}: text`);
    if (!Array.isArray(f.leafIds) || !f.leafIds.length || new Set(f.leafIds).size !== f.leafIds.length) return bad(`${at}: leafIds`);
    if (!Array.isArray(f.values) || f.values.length !== f.leafIds.length) return bad(`${at}: one value per leaf ID`);
    const leaves = f.leafIds.map((id) => byId.get(id));
    f.leafIds.forEach((id, j) => {
      if (!leaves[j]) bad(`${at}: ${String(id)} is not in the packet`);
      else if (f.values[j] !== leaves[j].value) bad(`${at}: value for ${id} is not the packet's value`);
    });
    if (leaves.includes(undefined)) return;

    if (new Set(leaves.map((l) => l.name)).size > 1) return bad(`${at}: more than one marker`);

    let prose = plain(f.text);
    for (const id of prose.match(/\bL\d+\b/g) ?? []) if (!f.leafIds.includes(id)) bad(`${at}: text names ${id} without citing it`);
    prose = prose.replace(/\bL\d+\b/g, " ");
    // Names and units hold digits and words that are not claims, such as HbA1c or 10^9/L.
    const { name, unit } = leaves[0];
    const named = prose.replace(wholeWord(plain(name).trim()), " ");
    if (named === prose) bad(`${at}: does not name its marker`);
    prose = named;
    const withoutUnit = unit.trim() ? prose.replace(wholeWord(plain(unit).trim()), " ") : prose;
    if (/[^\x20-\x7e]|\d/.test(unit)) prose = withoutUnit;
    for (const word of new Set(withoutUnit.match(/[A-Za-z]+/g) ?? []))
      if (!SENTENCE_WORDS.has(word.toLowerCase()) && !(leaves.length === 1 && SINGLE_WORDS.has(word.toLowerCase()))) bad(`${at}: the word "${word}" is not on the list of allowed words`);
    if (/(?![A-Za-z])[\p{L}\p{M}]|(?![0-9])\p{N}/u.test(prose)) bad(`${at}: letters or digits from another alphabet`);
    const allowed = allowedNumbers(leaves);
    for (const n of prose.match(NUMBER) ?? []) if (!allowed.has(toNumber(n))) bad(`${at}: the number ${n} is not a cited value`);
    for (const p of changeProblems(prose, leaves)) bad(`${at}: ${p}`);
    if (SIZE_WORDS.test(prose)) bad(`${at}: a size in words`);
    if (JUDGING.test(prose)) bad(`${at}: judges a value`);
    if (DIAGNOSTIC.test(prose)) bad(`${at}: diagnostic or treatment wording`);
  });
  return problems;
}

export function assertReport(report, packet, packetHash) {
  const problems = reportProblems(report, packet, packetHash);
  if (problems.length) throw new Error(`Invalid report: ${problems.join("; ")}`);
}
