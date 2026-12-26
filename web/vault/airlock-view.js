// Turns the live packet into what the screens show. Pure functions, no page access.
import { assertPacket, buildChosenPacket, canonicalJson, redactPacket, scanOutbound, shareGroups, toHex } from "../../core/index.js";
import { prepareCopy } from "./copy-file.js";
import { WORDS } from "./words.js";

const DAY_MS = 86_400_000;

/** The parts of a record a patient can choose from, under the names on the screens. */
export const partsOf = (vault) => shareGroups(vault).map((g) => ({ ...g, label: WORDS.parts[g.id] ?? g.label }));
/** Every part starts on, because an AI that doesn't know about an allergy can give harmful advice. Only what we can't name starts off. */
export const firstChosen = (vault) => shareGroups(vault).filter((g) => g.id !== "other").map((g) => g.id);

/**
 * Builds the packet from the chosen groups, and the file from the packet. Both are checked against the whole record. `rows` pair each record on the device with the leaf read back
 * from the outgoing bytes. Null when nothing is chosen.
 */
export async function prepareAirlock(vault, groupIds = firstChosen(vault)) {
  if (vault.records.some((r) => r.kind === "session")) throw new Error("An entry poses as the canary");
  if (!groupIds.length) return null;
  const { packet, bytes, packetHash, records, dayZero } = await buildChosenPacket(vault, groupIds);
  await assertPacket(packet);
  const scan = scanOutbound(bytes, vault);
  const shown = await redactPacket(JSON.parse(new TextDecoder().decode(bytes)));
  const rows = records.map((record, i) => ({ record, leaf: shown.leaves[i] }));
  const file = await prepareCopy(bytes, vault);
  return { packet, bytes, packetHash, scan, shown, rows, dayZero, file };
}

export const newSessionId = () => toHex(crypto.getRandomValues(new Uint8Array(16)));

/** Relative day back to a calendar date. Only this device knows day zero. */
export const dateOf = (dayZero, day) => new Date(Date.parse(`${dayZero}T00:00:00Z`) + day * DAY_MS).toISOString().slice(0, 10);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-11-18T08:15:00+07:00" becomes "18 Nov 2026". */
export function formatDate(iso) {
  const [year, month, day] = iso.slice(0, 10).split("-").map(Number);
  return `${day} ${MONTHS[month - 1]} ${year}`;
}
const TIME = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Bangkok" });
const LOCAL_DAY = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Bangkok" });
export const formatTime = (date) => `${TIME.format(new Date(date))} ICT`;
export const formatDateTime = (date) => `${formatDate(LOCAL_DAY.format(new Date(date)))}, ${formatTime(date)}`;
export const formatBytes = (n) => `${n.toLocaleString("en-US")} bytes`;
/** Never says "sent" about an upload nobody confirmed. */
export const sentWords = (size, confirmed) => (confirmed ? `${formatBytes(size)} were sent` : WORDS.mayHaveReached(formatBytes(size)));
/** How far the last value is from the first, worked out from the checked values. Null when there is nothing to compare. */
export function changeOf(sources) {
  const [a, b] = [...sources].sort((x, y) => x.leaf.day - y.leaf.day).map((s) => Number(s.leaf.value));
  if (sources.length !== 2 || new Set(sources.map((s) => s.leaf.name)).size !== 1 || !Number.isFinite(a) || !Number.isFinite(b)) return null;
  if (a === b) return "No change";
  const way = b > a ? "higher" : "lower", percent = a ? Math.abs((b - a) / a) * 100 : NaN;
  if (!Number.isFinite(percent)) return `Now ${way}`;
  return `${percent < 1 ? "Under 1" : Math.round(percent)}% ${way}`;
}
export const shortHash = (hash) => `${hash.slice(2, 6)}...${hash.slice(-4)}`;

/** "day 24" and "days 0 and 96" in a finding become calendar dates. Lengths such as "96 days" stay. Called only after the report has passed validation. */
export function restoreDates(text, dayZero) {
  const date = (day) => formatDate(dateOf(dayZero, Number(day)));
  return text
    .replace(/\bdays (\d+) (and|to|through) (?:day )?(\d+)\b/gi, (_, a, word, b) => `${date(a)} ${word} ${date(b)}`)
    .replace(/\bat day (\d+)\b/gi, (_, day) => `on ${date(day)}`)
    .replace(/\bday (\d+)\b/gi, (_, day) => date(day));
}

/** The records a finding cites, each with its leaf, in the order cited. */
export const sourcesOf = (finding, rows) => finding.leafIds.map((id) => rows.find((r) => r.leaf.id === id));

/** The packet laid out for reading, one entry per line. The canary's value reads "hidden". */
export function prettyPacket(shown) {
  const { leaves, ...head } = shown;
  const lines = leaves.map((l) => `    ${canonicalJson(l.redacted ? { name: "canary", value: "hidden", leafHash: l.leafHash } : l)}`);
  return `${JSON.stringify(head, null, 2).slice(0, -2)},\n  "leaves": [\n${lines.join(",\n")}\n  ]\n}`;
}

/** Findings about single entries never went to the model, so it isn't blamed for them. */
export function authorLine({ report, recordedAt }) {
  const checked = `Numbers checked against ${recordedAt ? "the sample" : "your"} record.`;
  if (report.model !== "no model") return `${checked} Written by ${report.model}.`;
  return report.findings.every((f) => f.leafIds.length === 1)
    ? `${checked} There was nothing to compare, so fixed rules wrote this.`
    : `${checked} ${WORDS.noModel}`;
}
