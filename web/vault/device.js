// Asks this device to confirm it's the patient: Touch ID, Face ID or whatever the system offers (WebAuthn, platform authenticator).
// One passkey does two jobs:
//   approve one exact packet   the passkey signs SHA-256(label, random, packetHash), and the signature is checked here
//   lock the record's password the passkey's PRF output --HKDF--> key --AES-256-GCM--> the stored password
// A web page can't tell a fingerprint from a device password. It learns only that the system verified the user.
import { sha256Hex } from "../../core/index.js";
import { fromBase64, toBase64 } from "./seal.js";

const APPROVAL = "openhealth.approval/1", PASSWORD = "openhealth.password/1";
const ES256 = -7, RS256 = -257;
const USER_PRESENT = 1, USER_VERIFIED = 4;
const PROMPT_MS = 60_000;

/** `code` is one of: unsupported, setup, cancelled, unverified, changed, noprf, locked. The screens choose their words from it. */
export class DeviceError extends Error {
  constructor(code, message, options) { super(message, options); this.name = "DeviceError"; this.code = code; }
}

const utf8 = (text) => new TextEncoder().encode(text);
const random = (size) => crypto.getRandomValues(new Uint8Array(size));
const sha256 = async (bytes) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const toUrl64 = (bytes) => toBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const fromUrl64 = (text) => fromBase64(text.replaceAll("-", "+").replaceAll("_", "/"));

const PRF_SIZE = 32;
/** The browser's side of WebAuthn. Tests pass a stand-in. */
const here = () => ({ credentials: navigator.credentials, origin: location.origin, rpId: location.hostname });

/** `verify`: this device can confirm it's the patient. `prf`: false only when the browser says it can't lock a password. */
export async function deviceSupport() {
  const none = { verify: false, prf: false };
  // A passkey belongs to a name, never to an address such as 127.0.0.1.
  if (typeof PublicKeyCredential === "undefined" || !isSecureContext || /^[\d.]+$|:/.test(location.hostname)) return none;
  try {
    const verify = await Promise.race([PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(), new Promise((r) => setTimeout(r, 3000, false))]);
    const known = await PublicKeyCredential.getClientCapabilities?.().catch(() => null);
    return { verify, prf: verify && known?.["extension:prf"] !== false };
  } catch { return none; }
}

async function ask(run) {
  let credential;
  try { credential = await run(); }
  catch (cause) {
    // The browser gives one answer for "cancelled", "timed out" and "no such passkey", to protect privacy.
    const refused = ["NotAllowedError", "AbortError"].includes(cause?.name);
    throw new DeviceError(refused ? "cancelled" : "unsupported", refused ? "Not confirmed" : "This device can't confirm the user", { cause });
  }
  if (!credential) throw new DeviceError("cancelled", "Not confirmed");
  return credential;
}

/** The PRF output, or null. An output of any other size counts as none: an empty one would give a key that anyone could make. */
const prfOf = (credential) => {
  const first = credential.getClientExtensionResults().prf?.results?.first;
  const output = first ? new Uint8Array(first) : null;
  return output?.length === PRF_SIZE ? output : null;
};

/** Everything a server would check, done here. Throws unless each part is exactly what was asked for. */
async function assertAnswer({ clientDataJSON, authenticatorData }, type, challenge, { origin, rpId }) {
  const fail = (why) => { throw new DeviceError("unverified", why); };
  let client;
  try { client = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(clientDataJSON)); } catch { fail("Client data"); }
  if (client?.type !== type) fail("Type");
  if (client.challenge !== toUrl64(challenge)) fail("Challenge");
  if (client.origin !== origin || client.crossOrigin === true) fail("Origin");
  const data = new Uint8Array(authenticatorData);
  if (data.length < 37 || !same(data.subarray(0, 32), await sha256(utf8(rpId)))) fail("RP ID");
  if (!(data[32] & USER_PRESENT)) fail("User not present");
  if (!(data[32] & USER_VERIFIED)) fail("User not verified");
  return data;
}

/** WebAuthn sends ECDSA signatures as DER. WebCrypto wants r and s, 32 bytes each. */
function rawSignature(der) {
  let at = 0;
  const next = (tag) => {
    if (der[at++] !== tag) throw new Error("DER");
    const size = der[at++];
    if (size > 127 || at + size > der.length) throw new Error("DER");
    return size;
  };
  const number = () => {
    const size = next(2);
    let part = der.subarray(at, at += size);
    while (part.length > 32 && part[0] === 0) part = part.subarray(1);
    if (!part.length || part.length > 32) throw new Error("DER");
    return part;
  };
  if (next(0x30) !== der.length - at) throw new Error("DER");
  const raw = new Uint8Array(64), r = number(), s = number();
  if (at !== der.length) throw new Error("DER");
  raw.set(r, 32 - r.length);
  raw.set(s, 64 - s.length);
  return raw;
}

async function signatureOk({ alg, publicKey }, { clientDataJSON, signature: given }, data) {
  try {
    const signature = new Uint8Array(given), signed = new Uint8Array([...data, ...await sha256(clientDataJSON)]);
    const [params, bytes] = alg === ES256
      ? [{ name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" }, rawSignature(signature)]
      : [{ name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, signature];
    const key = await crypto.subtle.importKey("spki", fromBase64(publicKey), params, false, ["verify"]);
    return await crypto.subtle.verify(params, key, bytes, signed);
  } catch { return false; }
}

/** True for a stored key this file wrote. Anything else counts as not set up. */
export const isDeviceKey = (key) => typeof key?.id === "string" && /^[\w-]+$/.test(key.id) && typeof key.publicKey === "string" && /^[A-Za-z0-9+/]+=*$/.test(key.publicKey) && [ES256, RS256].includes(key.alg) && typeof key.prf === "boolean";

/**
 * Makes a passkey on this device. Returns {key, output}: `key` holds nothing secret; `output` is the PRF result for `salt`,
 * or null where the device gives it only on a later prompt or not at all (key.prf tells which).
 * Without `salt` the passkey is for approvals: the browser only says whether it could lock a password, and gives no output.
 */
export async function createDeviceKey({ salt = null, env = here() } = {}) {
  const challenge = random(32);
  const credential = await ask(() => env.credentials.create({ publicKey: {
    challenge, timeout: PROMPT_MS, attestation: "none",
    rp: { id: env.rpId, name: "OpenHealth" },
    // A new random user each time, so a new passkey never overwrites one that still locks a record.
    user: { id: random(16), name: "OpenHealth on this device", displayName: "OpenHealth on this device" },
    pubKeyCredParams: [ES256, RS256].map((alg) => ({ type: "public-key", alg })),
    authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "required", userVerification: "required" },
    extensions: { prf: salt ? { eval: { first: salt } } : {} },
  } }));
  const { response } = credential;
  await assertAnswer({ clientDataJSON: response.clientDataJSON, authenticatorData: response.getAuthenticatorData() }, "webauthn.create", challenge, env);
  const publicKey = response.getPublicKey();
  const output = prfOf(credential), prf = credential.getClientExtensionResults().prf;
  const key = { id: credential.id, alg: response.getPublicKeyAlgorithm(), publicKey: publicKey && toBase64(new Uint8Array(publicKey)), prf: output !== null || (prf?.enabled === true && !prf.results?.first) };
  if (!isDeviceKey(key)) { output?.fill(0); throw new DeviceError("unsupported", "Unknown kind of key"); }
  return { key, output };
}

const request = (id, challenge, env, extra) => ({
  challenge, timeout: PROMPT_MS, rpId: env.rpId, userVerification: "required", hints: ["client-device"],
  allowCredentials: [{ type: "public-key", id: fromUrl64(id), transports: ["internal"] }], ...extra,
});

/** One prompt that approves exactly what these hashes stand for. Resolves {approvedAt}, or throws. Nothing it returns identifies the key. */
export async function approvePacket(key, hashes, { signal, env = here() } = {}) {
  if (!isDeviceKey(key)) throw new DeviceError("setup", "No approval key on this device");
  const challenge = await sha256(new Uint8Array([...utf8(APPROVAL), 0, ...random(32), ...utf8(hashes)]));
  const credential = await ask(() => env.credentials.get({ signal, publicKey: request(key.id, challenge, env) }));
  if (credential.id !== key.id) throw new DeviceError("unverified", "Another key answered");
  const data = await assertAnswer(credential.response, "webauthn.get", challenge, env);
  if (!await signatureOk(key, credential.response, data)) throw new DeviceError("unverified", "Signature");
  return { approvedAt: new Date() };
}

/** One prompt that returns the passkey's PRF output for `salt`. `key` is the stored public key, where this browser still has it. */
export async function prfOutput(id, salt, { key = null, env = here() } = {}) {
  const challenge = random(32);
  const credential = await ask(() => env.credentials.get({ publicKey: request(id, challenge, env, { extensions: { prf: { evalByCredential: { [id]: { first: salt } } } } }) }));
  const output = prfOf(credential);
  try {
    if (credential.id !== id) throw new DeviceError("unverified", "Another key answered");
    const data = await assertAnswer(credential.response, "webauthn.get", challenge, env);
    if (key?.id === id && !await signatureOk(key, credential.response, data)) throw new DeviceError("unverified", "Signature");
  } catch (e) { output?.fill(0); throw e; }
  if (!output) throw new DeviceError("noprf", "This device can't lock a password");
  return output;
}

// ------------------------------------------------------------------ the password nobody types

const LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford base32: no I, L, O or U to misread
const PASSWORD_CHARS = 52; // 256 bits, five to a letter

/** 256 random bits, written in groups of four so it can be copied by hand. */
export function newPassword() {
  let bits = "";
  for (const byte of random(32)) bits += byte.toString(2).padStart(8, "0");
  return bits.padEnd(PASSWORD_CHARS * 5, "0").match(/.{5}/g).map((five) => LETTERS[parseInt(five, 2)]).join("").match(/.{4}/g).join("-");
}
/** Forgives case, spaces and look-alike letters in a recovery password. Anything of another length stays as typed. */
export function readPassword(typed) {
  const plain = typed.toUpperCase().replace(/[\s-]/g, "").replaceAll("O", "0").replace(/[IL]/g, "1");
  return plain.length === PASSWORD_CHARS && [...plain].every((c) => LETTERS.includes(c)) ? plain.match(/.{4}/g).join("-") : typed;
}

/** Names the sealed file a stored password belongs to. */
export const fileId = (sealed) => sha256Hex(sealed);

async function passwordKey(output, salt) {
  let base;
  try {
    if (output?.length !== PRF_SIZE) throw new DeviceError("noprf", "This device can't lock a password");
    base = await crypto.subtle.importKey("raw", output, "HKDF", false, ["deriveKey"]);
  } finally { output?.fill(0); }
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: utf8(PASSWORD) }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
const boundTo = (file, id) => utf8(`${PASSWORD}|${file}|${id}`);

/** Encrypts `password` for this browser's storage, bound to one sealed file and one passkey. Erases `output`. */
export async function lockPassword(password, { output, salt, id, file }) {
  const iv = random(12);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: boundTo(file, id) }, await passwordKey(output, salt), utf8(password));
  return { id, salt: toBase64(salt), iv: toBase64(iv), data: toBase64(new Uint8Array(data)) };
}

/** One prompt that opens the stored password of the sealed file `file`. */
export async function openPassword(box, file, options) {
  let salt, iv, data;
  try { [salt, iv, data] = [box.salt, box.iv, box.data].map(fromBase64); fromUrl64(box.id); } catch (cause) { throw new DeviceError("locked", "The stored password was changed", { cause }); }
  const key = await passwordKey(await prfOutput(box.id, salt, options), salt);
  try { return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: boundTo(file, box.id) }, key, data)); }
  catch (cause) { throw new DeviceError("locked", "The stored password doesn't open", { cause }); }
}
