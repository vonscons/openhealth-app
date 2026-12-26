// The Airlock: takes a vault record, leaves identity behind, and builds the exact bytes that go out.
import { canonicalBytes, sha256Hex, toHex } from "./canonical.js";
import { leafHash, merkleRoot } from "./merkle.js";

export const PACKET_SCHEMA = "openhealth.packet/1";
export const CANARY_LABEL = "CANARY-OH-002-7F3A"; // display only, never the secret value
const DAY_MS = 86_400_000;
const LEAF_KEYS = "day,id,kind,name,unit,value";

/** A rare drug name can identify a patient, so tier 1 sends only the class. A drug on neither list stops the packet. */
const DRUG_CLASS = new Map([["tirzepatide", "GLP-1/GIP agonist"]]);
const DRUG_AS_IS = new Set(["metformin"]);
const drugKey = (r) => r.name.trim().toLowerCase();
/** The kinds a packet may hold. Any other kind has no rule yet, so it stops the packet too. */
const SHARED_KINDS = new Set(["lab", "vital", "allergy", "medication"]);
/** False for an entry that stops the packet: a drug on neither list, or an unknown kind. */
export const hasSharingRule = (r) => SHARED_KINDS.has(r.kind) && (r.kind !== "medication" || DRUG_CLASS.has(drugKey(r)) || DRUG_AS_IS.has(drugKey(r)));

export const codedError = (code, message) => Object.assign(new Error(message), { code });

const dayNumber = (iso) => {
  const t = Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(t)) throw new Error("A record has no valid date");
  return t / DAY_MS;
};
const leafId = (i) => `L${String(i + 1).padStart(3, "0")}`;

/** What stays (identity, dates, authors) and what may go (clinical fields on relative days). Picks fields by name, so a new field stays home. */
export function splitIdentity(vault) {
  const days = vault.records.map((r) => dayNumber(r.collectedAt));
  const dayZero = Math.min(...days);
  const clinical = vault.records.map((r, i) => {
    // The message leaves the name out, because errors end up in logs.
    if (!hasSharingRule(r)) {
      const what = r.kind === "medication" ? "a medication" : r.kind === "session" ? "an entry posing as the canary" : "an entry of unknown kind";
      throw codedError("no-sharing-rule", `Record ${i + 1} is ${what} without a sharing rule. Add it to a list in core/airlock.js first.`);
    }
    const masked = r.kind === "medication" && DRUG_CLASS.get(drugKey(r));
    return {
      kind: r.kind, name: masked || r.name, value: masked ? "class only" : r.value, unit: masked ? "" : r.unit,
      day: days[i] - dayZero,
    };
  });
  return { identity: vault.identity, dayZero: new Date(dayZero * DAY_MS).toISOString().slice(0, 10), clinical };
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function dateForms(iso) {
  const [y, m, d] = iso.slice(0, 10).split("-");
  const month = MONTHS[m - 1], short = month.slice(0, 3), day = String(Number(d));
  return [`${y}-${m}-${d}`, `${y}/${m}/${d}`, `${y}${m}${d}`, `${d}/${m}/${y}`, `${m}/${d}/${y}`, `${d}.${m}.${y}`, `${d}-${m}-${y}`,
    `${month} ${day}, ${y}`, `${short} ${day}, ${y}`, `${day} ${month} ${y}`, `${day} ${short} ${y}`];
}

/** Every value the vault knows to be identifying: [field, text]. Names also count part by part. */
export function identityTerms(vault) {
  const terms = [];
  const add = (field, text) => { if (String(text).trim().length >= 3) terms.push([field, String(text).trim()]); };
  const addValue = (field, value) => {
    // true, false and null are no identity, and the packet holds such words itself.
    if (value === null || value === undefined || typeof value === "boolean") return;
    if (Array.isArray(value)) return value.forEach((v) => addValue(field, v));
    if (typeof value === "object") return Object.entries(value).forEach(([key, v]) => addValue(`${field} ${key}`, v));
    const text = String(value);
    if (/^\d{4}-\d{2}-\d{2}/.test(text)) return dateForms(text).forEach((d) => add(field, d));
    add(field, text);
    if (/name|clinician|author/i.test(field)) text.split(/[\s,.]+/).forEach((part) => add(field, part));
    const digits = text.replace(/\D/g, "");
    if (digits.length >= 7) add(field, digits);
  };
  for (const [field, value] of Object.entries(vault.identity)) addValue(field, value);
  for (const r of vault.records) {
    addValue("record date", r.collectedAt);
    addValue("record author", r.author);
    if (r.organization) add("record organization", r.organization);
    if (r.kind === "medication" && !DRUG_AS_IS.has(drugKey(r))) add("masked drug", r.name);
  }
  return [...new Map(terms.map((t) => [t.join("\0").toLowerCase(), t])).values()];
}

const PATTERNS = [
  ["email pattern", /[\w.+-]+@[\w-]+\.[a-z]{2,}/gi],
  ["full date pattern", /\b(19|20)\d{2}-\d{2}-\d{2}\b/g],
  ["phone pattern", /\+\d{1,3}[ .-]?\d{1,4}([ .-]\d{2,4}){2,4}/g],
];
/** One spelling for the search: accents and invisible characters go, look-alike forms such as full-width letters become plain. */
const fold = (s) => s.normalize("NFKD").replace(/[\p{M}\p{Cf}]/gu, "");
/** An ID or number of 7 or more characters is found with any separators: "MRN-4829103", "MRN 482 9103" and "MRN4829103" are one. */
const SEPARATORS = "[\\s\\p{Pd}.,_/()+#:]{0,3}";
function searchFor(term) {
  const characters = term.match(/[\p{L}\p{N}]/gu) ?? [];
  if (/\p{N}/u.test(term) && characters.length >= 7) return characters.join(SEPARATORS);
  // JSON escapes quotes and backslashes, so search for the text as it would appear on the wire.
  return escapeRegExp(JSON.stringify(term).slice(1, -1));
}
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Searches the outbound bytes for the vault's own identity values. Case, accents and invisible characters are ignored; a match must stand alone, not sit inside a longer word.
 * Returns field names and counts only, never the values. It cannot find identity the vault does not know about.
 */
export function scanOutbound(bytes, vault) {
  // JSON writes a line break as \\n. Left in, its "n" would join the next word and hide it.
  const text = fold(new TextDecoder("utf-8", { fatal: true }).decode(bytes)).replace(/\\(?:[bfnrt]|u[0-9a-f]{4})/gi, " ");
  const size = (s) => new TextEncoder().encode(s).length;
  const fields = new Map();
  const count = (field, matches) => {
    const f = fields.get(field) ?? { field, searched: 0, matches: 0, bytes: 0 };
    f.searched += 1; f.matches += matches.length; f.bytes += matches.reduce((n, m) => n + size(m[0]), 0);
    fields.set(field, f);
  };
  for (const [field, term] of identityTerms(vault)) {
    count(field, [...text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${searchFor(fold(term))}(?![\\p{L}\\p{N}])`, "giu"))]
      .filter(([m]) => !/^\d+[.,]\d+$/.test(m))); // a plain decimal such as 482.9103 is a lab value
  }
  for (const [name, re] of PATTERNS) count(name, [...text.matchAll(re)]);
  const rows = [...fields.values()];
  const leakedBytes = rows.reduce((n, r) => n + r.bytes, 0);
  return { ok: rows.every((r) => r.matches === 0), scannedBytes: bytes.length, searched: rows.reduce((n, r) => n + r.searched, 0), leakedBytes, fields: rows };
}

/** Builds the packet. The canary is 16 fresh random bytes: keep it in memory or in .session/, never in a log. */
export async function buildPacket(vault) {
  if (vault.synthetic !== true) throw codedError("not-synthetic", "Synthetic records only");
  const { clinical } = splitIdentity(vault);
  const canary = toHex(crypto.getRandomValues(new Uint8Array(16)));
  const leaves = [...clinical, { kind: "session", name: "canary", value: canary, unit: "", day: 0 }]
    .map((l, i) => ({ id: leafId(i), ...l }));
  const packet = { schema: PACKET_SCHEMA, handle: vault.handle, synthetic: true, tier: 1, merkleRoot: await merkleRoot(leaves), leaves };
  const bytes = canonicalBytes(packet);
  return { packet, bytes, packetHash: await sha256Hex(bytes), canary };
}

/** The secret value of a packet that passed assertPacket. */
export const canaryOf = (packet) => packet.leaves.find((l) => l.kind === "session").value;

/** The copy that may be published: the canary leaf keeps only its hash. */
export async function redactPacket(packet) {
  return { ...packet, leaves: await Promise.all(packet.leaves.map(async (l) =>
    l.kind === "session" ? { redacted: true, leafHash: await leafHash(l) } : l)) };
}

/** Throws unless this is a well-formed, complete packet whose Merkle root matches its leaves. */
export const assertPacket = (packet) => checkPacket(packet, false);
/** The same for a published copy: the last leaf, and only that one, must be redacted to its hash. */
export const assertPublishedPacket = (packet) => checkPacket(packet, true);

async function checkPacket(packet, published) {
  const fail = (why) => { throw new Error(`Invalid packet: ${why}`); };
  if (packet?.schema !== PACKET_SCHEMA) fail("schema");
  if (packet.synthetic !== true) fail("synthetic must be true");
  if (packet.tier !== 1) fail("tier");
  if (typeof packet.handle !== "string" || !/^OH-SUBJ-\d{3}$/.test(packet.handle)) fail("handle");
  if (Object.keys(packet).sort().join() !== "handle,leaves,merkleRoot,schema,synthetic,tier") fail("fields");
  if (!Array.isArray(packet.leaves) || !packet.leaves.length || packet.leaves.length > 999) fail("leaves");
  if (packet.leaves.length < 2) fail("no entries");
  const full = published ? packet.leaves.slice(0, -1) : packet.leaves;
  full.forEach((l, i) => {
    if (!l || Object.keys(l).sort().join() !== LEAF_KEYS) fail(`leaf ${i + 1} fields`);
    if (l.id !== leafId(i)) fail(`leaf ${i + 1} id`);
    if (![l.kind, l.name, l.unit].every((s) => typeof s === "string")) fail(`${l.id} text`);
    if (typeof l.value !== "string" && !Number.isFinite(l.value)) fail(`${l.id} value`);
    if (!Number.isInteger(l.day) || l.day < 0) fail(`${l.id} day`);
  });
  const last = packet.leaves.at(-1);
  if (full.some((l) => l.kind === "session" && l !== last)) fail("canary leaf");
  if (published) {
    if (!last || Object.keys(last).sort().join() !== "leafHash,redacted" || last.redacted !== true || !/^0x[0-9a-f]{64}$/.test(last.leafHash)) fail("redacted leaf");
  } else if (last.kind !== "session" || !/^[0-9a-f]{32}$/.test(last.value)) fail("canary leaf");
  if ((await merkleRoot(packet.leaves)) !== packet.merkleRoot) fail("Merkle root");
}
