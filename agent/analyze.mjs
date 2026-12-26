// Code picks the markers and computes every number. The model only writes the sentences and cites leaf IDs.
import { canonicalJson, REPORT_SCHEMA, reportProblems, sha256Hex } from "../core/index.js";
import { askModel } from "./model.mjs";

const MARKERS = ["HOMA-IR", "Fasting Insulin", "Fasting Glucose", "HbA1c", "ApoB", "Triglycerides"];
const NO_MODEL = "no model";
const ATTEMPTS = 2;
const SYSTEM = [
  "You write short, plain sentences about changes in synthetic lab values, to help someone prepare for a talk with a clinician.",
  "Never diagnose, name a disease or suggest treatment.",
  "Never judge a value or a change: no words such as healthy, normal, high, low, elevated, optimal, good, bad, better, worse, improved or concerning. Say only that a value is higher, lower or unchanged.",
  "Give sizes as numbers, never in words such as doubled, half or slightly. Do not use the word not. State the earlier reading before the later one.",
  "Name the marker of each fact exactly as given, and name no other marker. Around it use only plain words such as was, went, from, to, between, on, and, day, lower, higher, unchanged.",
  "Use only the numbers given, written exactly as given. Do not add ranges, targets or other numbers. If percentChange is null, leave it out.",
  "Answer with JSON only, no code fence: {\"findings\":[{\"text\":\"...\",\"leafIds\":[\"L001\",\"L002\"]}]}.",
  "Write one finding per fact, in the same order, one sentence each. Cite both leaf IDs of the fact in leafIds, not in the text.",
].join(" ");

const MAX_FACTS = 6;
/** Entries by kind and name, oldest first. The canary leaf is not an entry, in the full or the published packet. */
function seriesOf(packet) {
  const series = new Map();
  for (const l of packet.leaves) {
    if (l.redacted || l.kind === "session") continue;
    const key = `${l.kind}\0${l.name}`;
    series.set(key, [...(series.get(key) ?? []), l]);
  }
  return [...series.values()].map((rows) => rows.sort((a, b) => a.day - b.day));
}
const markerRank = ([l]) => (l.kind === "lab" && MARKERS.includes(l.name) ? MARKERS.indexOf(l.name) : MARKERS.length);
const isComparable = (rows) => rows.length > 1 && rows[0].day < rows.at(-1).day && rows.every((l) => l.unit === rows[0].unit);

/**
 * First and last reading of each marker, with the change worked out here and not by the model.
 * Without any of the main markers it takes the first other values that can be compared, such as body weight.
 */
export function computeFacts(packet) {
  const comparable = seriesOf({ leaves: packet.leaves.filter((l) => typeof l.value === "number") }).filter(isComparable)
    .sort((a, b) => markerRank(a) - markerRank(b));
  const main = comparable.filter((rows) => markerRank(rows) < MARKERS.length);
  return (main.length ? main : comparable.slice(0, MAX_FACTS)).map((rows) => {
    const first = rows[0], last = rows.at(-1);
    const change = last.value - first.value;
    return {
      marker: first.name, unit: first.unit,
      first: { leafId: first.id, day: first.day, value: first.value }, last: { leafId: last.id, day: last.day, value: last.value },
      direction: change < 0 ? "lower" : change > 0 ? "higher" : "unchanged",
      percentChange: first.value ? Math.abs(Number(((change / first.value) * 100).toFixed(0))) : null,
    };
  });
}

/** When nothing can be compared: the latest entry of each name, main markers first. */
const latestEntries = (packet) => seriesOf(packet).sort((a, b) => markerRank(a) - markerRank(b)).slice(0, MAX_FACTS).map((rows) => rows.at(-1));

/** Finding i must cite exactly the first and last reading of fact i, or the one entry it states. The evidence check uses this too, on the published leaves. */
export function citationProblems(findings, packet) {
  const facts = computeFacts(packet);
  const expected = facts.length ? facts.map((f) => [f.first.leafId, f.last.leafId, `, the first and last ${f.marker}`])
    : latestEntries(packet).map((l) => [l.id, null, `, the latest ${l.name}`]);
  if (findings.length !== expected.length) return [`expected ${expected.length} findings`];
  return expected.flatMap(([a, b, why], i) => {
    const ids = b ? [a, b] : [a];
    return findings[i].leafIds.join() === ids.join() ? [] : [`finding ${i + 1}: must cite ${ids.join(" and ")}${why}`];
  });
}

const entrySentence = (l) => `${l.name} ${typeof l.value === "number" ? `was ${`${l.value} ${l.unit}`.trim()}` : "is listed"} on day ${l.day}. No comparison was possible.`;
const ruleSentence = (f) => f.direction === "unchanged"
  ? `${f.marker} was ${f.first.value} ${f.unit} on day ${f.first.day} and the same on day ${f.last.day}.`
  : `${f.marker} went from ${f.first.value} to ${f.last.value} ${f.unit} between day ${f.first.day} and day ${f.last.day}, ${f.percentChange === null ? "" : `${f.percentChange}% `}${f.direction}.`;

function parseFindings(text) {
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  const { findings } = JSON.parse(text.slice(start, end + 1));
  if (!Array.isArray(findings)) throw new Error("No findings list");
  return findings.map((f) => ({ text: String(f.text), leafIds: Array.isArray(f.leafIds) ? f.leafIds.map(String) : [] }));
}

/** Returns {report, chat}. Every report leaves through the same validator, whoever wrote the sentences. */
export async function analyze(packet, receivedSha256, { ask = askModel, signal } = {}) {
  const facts = computeFacts(packet);
  const byId = new Map(packet.leaves.map((l) => [l.id, l.value]));
  const build = (findings, model) => ({
    schema: REPORT_SCHEMA, caseHandle: packet.handle, synthetic: true, nonDiagnostic: true, model, receivedSha256,
    findings: findings.map((f) => ({ text: f.text, leafIds: f.leafIds, values: f.leafIds.map((id) => byId.get(id) ?? null) })),
  });

  const chat = [];
  const log = async (role, model, content, extra = {}) =>
    chat.push({ at: new Date().toISOString(), role, model, sha256: await sha256Hex(new TextEncoder().encode(content)), content, ...extra });
  const byRules = async (findings, why) => {
    const report = build(findings, NO_MODEL);
    const problems = [...reportProblems(report, packet, receivedSha256), ...citationProblems(report.findings, packet)];
    if (problems.length) throw new Error(`Fallback report failed its own check: ${problems.join("; ")}`);
    await log("fallback", NO_MODEL, why);
    return { report, chat };
  };
  // Nothing to compare means nothing for a model to describe, so it isn't asked.
  if (!facts.length) return byRules(latestEntries(packet).map((l) => ({ text: entrySentence(l), leafIds: [l.id] })), "Nothing could be compared. Sentences written by fixed rules, no model.");
  const base = `Synthetic facts, already computed:\n${canonicalJson(facts)}`;
  let prompt = base;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    signal?.throwIfAborted();
    await log("system", null, SYSTEM, { attempt });
    await log("user", null, prompt, { attempt });
    let reply;
    try {
      reply = await ask(SYSTEM, prompt, signal);
    } catch (e) {
      signal?.throwIfAborted();
      await log("error", null, e.code === "ENOENT" ? "Model program not installed" : e.message, { attempt });
      break;
    }
    await log("assistant", reply.model, reply.text, { attempt });
    let problems;
    try {
      const report = build(parseFindings(reply.text), reply.model);
      problems = [...reportProblems(report, packet, receivedSha256), ...citationProblems(report.findings, packet)];
      if (!problems.length) return { report, chat };
    } catch {
      problems = ["the answer was not the requested JSON"];
    }
    await log("validator", null, `Rejected: ${problems.join("; ")}`, { attempt });
    prompt = `${base}\n\nYour last answer was rejected: ${problems.join("; ")}. Answer again.`;
  }
  return byRules(facts.map((f) => ({ text: ruleSentence(f), leafIds: [f.first.leafId, f.last.leafId] })), "Sentences written by fixed rules, no model.");
}
