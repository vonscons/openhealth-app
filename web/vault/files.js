// Decides what a chosen file is, and keeps the sealed copy in this browser. Only sealed bytes, an encrypted password and public key facts are ever stored.
import { shareGroups } from "../../core/index.js";
import { prepareAirlock } from "./airlock-view.js";
import { isDeviceKey } from "./device.js";
import { checkFile, FILE_FORMAT, SealError } from "./seal.js";

/** Where the app keeps things. Looked up on every use, and exchangeable, so that a demo can keep its own apart from the patient's. */
let storage = { get local() { return localStorage; }, get session() { return sessionStorage; } };
export const useStorage = (other) => { storage = other; };
const SEALED_KEY = "openhealth-sealed";
const DEVICE_KEY = "openhealth-device";
const PASSWORDS_KEY = "openhealth-passwords";
const SESSION_KEY = "openhealth-session";
const VAULT_SCHEMA = "openhealth.vault/1";

/** Refuses anything that is not a well-formed synthetic record. Codes: real, rule, format. Returns the record and its airlock. */
export async function admitRecord(vault) {
  if (!vault || typeof vault !== "object" || Array.isArray(vault)) throw new SealError("format", "Not an OpenHealth file");
  if (vault.synthetic !== true) throw new SealError("real", "No synthetic mark");
  if (vault.schema !== VAULT_SCHEMA) throw new SealError("format", "Not an OpenHealth file");
  try {
    if (!vault.identity || typeof vault.identity !== "object" || !vault.records.length) throw new Error("Empty");
    if (!vault.records.every((r) => typeof r.name === "string" && !Number.isNaN(Date.parse(r.collectedAt)))) throw new Error("An entry has no name or date");
    // Everything the patient could choose later has to pass now, not only the first choice.
    await prepareAirlock(vault, shareGroups(vault).map((g) => g.id));
    return { vault, air: await prepareAirlock(vault) };
  }
  catch (cause) { throw new SealError(cause.code === "no-sharing-rule" ? "rule" : "format", "The record is incomplete", { cause }); }
}

/** Returns {sealed: bytes} or {vault}. */
export async function readRecordFile(bytes) {
  let content;
  try { content = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch (cause) { throw new SealError("format", "Not an OpenHealth file", { cause }); }
  if (content?.format === FILE_FORMAT) {
    checkFile(bytes);
    return { sealed: bytes };
  }
  return { vault: (await admitRecord(content)).vault };
}

/** False when the browser blocks storage or has no room. */
export function saveSealed(bytes) {
  try { storage.local.setItem(SEALED_KEY, new TextDecoder("utf-8", { fatal: true }).decode(bytes)); return true; } catch { return false; }
}
export function loadSealed() {
  try { const text = storage.local.getItem(SEALED_KEY); return text === null ? null : new TextEncoder().encode(text); } catch { return null; }
}
export function deleteSealed() {
  try { storage.local.removeItem(SEALED_KEY); } catch { /* nothing was stored */ }
}

const readJson = (key) => { try { return JSON.parse(storage.local.getItem(key)); } catch { return null; } };

/** The passkey's ID and public key. Kept in memory too, so a browser that blocks storage can still approve until the page closes. */
let deviceKey;
export function loadDeviceKey() {
  const found = deviceKey ?? readJson(DEVICE_KEY);
  return isDeviceKey(found) ? found : null;
}
export function saveDeviceKey(key) {
  deviceKey = key;
  try { storage.local.setItem(DEVICE_KEY, JSON.stringify(key)); } catch { /* set up again next time */ }
}

/** Encrypted passwords by sealed file, so a file downloaded before another record replaced it still opens here. */
export const loadPassword = (file) => readJson(PASSWORDS_KEY)?.[file] ?? null;
/** True when something is stored there that can't be read. It is left as it is. */
export function passwordsDamaged() {
  try { if (storage.local.getItem(PASSWORDS_KEY) === null) return false; } catch { return false; }
  const all = readJson(PASSWORDS_KEY);
  return all === null || typeof all !== "object" || Array.isArray(all);
}
export function savePassword(file, box) {
  if (passwordsDamaged()) return false;
  try { storage.local.setItem(PASSWORDS_KEY, JSON.stringify({ ...readJson(PASSWORDS_KEY), [file]: box })); return true; } catch { return false; }
}
export function deletePassword(file) {
  if (passwordsDamaged()) return;
  try {
    const { [file]: gone, ...rest } = readJson(PASSWORDS_KEY) ?? {};
    if (Object.keys(rest).length) storage.local.setItem(PASSWORDS_KEY, JSON.stringify(rest)); else storage.local.removeItem(PASSWORDS_KEY);
  } catch { /* nothing was stored */ }
}

/** The marker holds a random session ID, a state and a packet fingerprint, never health data. A reloaded page uses it to say what happened. */
export function markSession(mark) {
  try { storage.session.setItem(SESSION_KEY, JSON.stringify(mark)); } catch { /* the message after a reload is then missing */ }
}
export function clearSessionMark() {
  try { storage.session.removeItem(SESSION_KEY); } catch { /* nothing was stored */ }
}
/** Held for as long as this tab lives, so a duplicated tab cannot end the session of the first one. */
export function holdSession(id) {
  navigator.locks?.request(`openhealth-${id}`, () => new Promise(() => {})).catch(() => {});
}
export async function heldElsewhere(id) {
  if (!navigator.locks) return false;
  return navigator.locks.request(`openhealth-${id}`, { ifAvailable: true }, (lock) => lock === null);
}
export function readSessionMark() {
  try { return JSON.parse(storage.session.getItem(SESSION_KEY)); } catch { return null; }
}
