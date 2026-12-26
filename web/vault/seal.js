// Seals the record on this device and opens it again. The file format is openhealth.pqe/1.
//
//   passphrase --PBKDF2--> key that locks the two private seeds (ML-KEM-768 and ML-DSA-65)
//   ML-KEM-768 shared secret --HKDF--> key that wraps the random content key
//   content key --AES-256-GCM--> the record
//   ML-DSA-65 signs every other field, so any change to the file shows up before a key is touched
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { canonicalBytes } from "../../core/index.js";

export const FILE_FORMAT = "openhealth.pqe/1";
export const FILE_EXTENSION = ".openhealth.pqe";
export const NOTICE = "Synthetic data. Not a diagnosis or medical advice.";
export const PBKDF2_ITERATIONS = 600_000; // OWASP floor for PBKDF2-HMAC-SHA-256, checked December 2026
export const MIN_PASSPHRASE = 12;
const MAX_ITERATIONS = 10_000_000; // a crafted file must not be able to hang the page
const MAX_FILE_BYTES = 10_000_000;
const KEM_SEED = 64, DSA_SEED = 32;
const SIGN_CONTEXT = new TextEncoder().encode(FILE_FORMAT);
const FIELDS = "alg,content,contentKey,format,kdf,kemCipherText,kemPublicKey,notice,privateKeys,signature,signerPublicKey";

/** `code` is one of: passphrase, tampered, format, weak. The screen chooses its words from the code. */
export class SealError extends Error {
  constructor(code, message, options) { super(message, options); this.name = "SealError"; this.code = code; }
}

const utf8 = (text) => new TextEncoder().encode(text);
const random = (size) => crypto.getRandomValues(new Uint8Array(size));
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

export function toBase64(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}
export function fromBase64(text) {
  if (typeof text !== "string") throw new SealError("format", "A field is missing");
  try { return Uint8Array.from(atob(text), (c) => c.charCodeAt(0)); }
  catch (cause) { throw new SealError("format", "A field is not base64", { cause }); }
}

async function encrypt(key, plain, label) {
  const iv = random(12);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8(label) }, key, plain);
  return { iv: toBase64(iv), data: toBase64(new Uint8Array(data)) };
}
async function decrypt(key, box, label) {
  const params = { name: "AES-GCM", iv: fromBase64(box?.iv), additionalData: utf8(label) };
  return new Uint8Array(await crypto.subtle.decrypt(params, key, fromBase64(box?.data)));
}

async function passphraseKey(passphrase, salt, iterations) {
  const base = await crypto.subtle.importKey("raw", utf8(passphrase.normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, base,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function wrappingKey(sharedSecret) {
  const base = await crypto.subtle.importKey("raw", sharedSecret, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: utf8(`${FILE_FORMAT} content key`) }, base,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

const signedPart = ({ signature, ...rest }) => canonicalBytes(rest);

/** Encrypts `record` (plain JSON) and returns the bytes of the file. Nothing leaves the device. */
export async function sealRecord(record, passphrase, { iterations = PBKDF2_ITERATIONS } = {}) {
  if ([...passphrase].length < MIN_PASSPHRASE) throw new SealError("weak", `Use at least ${MIN_PASSPHRASE} characters`);
  const seeds = random(KEM_SEED + DSA_SEED);
  const contentKeyBytes = random(32);
  const kem = ml_kem768.keygen(seeds.subarray(0, KEM_SEED));
  const dsa = ml_dsa65.keygen(seeds.subarray(KEM_SEED));
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(kem.publicKey);
  try {
    const salt = random(16);
    const contentKey = await crypto.subtle.importKey("raw", contentKeyBytes, "AES-GCM", false, ["encrypt"]);
    const file = {
      format: FILE_FORMAT, notice: NOTICE,
      alg: { content: "AES-256-GCM", keyWrap: "ML-KEM-768 + HKDF-SHA-256 + AES-256-GCM", signature: "ML-DSA-65" },
      kdf: { name: "PBKDF2-HMAC-SHA-256", iterations, salt: toBase64(salt) },
      privateKeys: await encrypt(await passphraseKey(passphrase, salt, iterations), seeds, "private keys"),
      kemPublicKey: toBase64(kem.publicKey), kemCipherText: toBase64(cipherText), signerPublicKey: toBase64(dsa.publicKey),
      contentKey: await encrypt(await wrappingKey(sharedSecret), contentKeyBytes, "content key"),
      content: await encrypt(contentKey, canonicalBytes(record), "record"),
    };
    const signature = ml_dsa65.sign(signedPart(file), dsa.secretKey, { context: SIGN_CONTEXT });
    return canonicalBytes({ ...file, signature: toBase64(signature) });
  } finally {
    for (const secret of [seeds, contentKeyBytes, sharedSecret, kem.secretKey, dsa.secretKey]) secret.fill(0);
  }
}

function parseFile(bytes) {
  if (bytes.length > MAX_FILE_BYTES) throw new SealError("format", "The file is too large");
  let file;
  try { file = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch (cause) { throw new SealError("format", "Not an OpenHealth file", { cause }); }
  if (file?.format !== FILE_FORMAT) throw new SealError("format", "Not an OpenHealth file");
  if (Object.keys(file).sort().join() !== FIELDS) throw new SealError("tampered", "Fields were added or removed");
  return file;
}

function assertSignature(file) {
  let ok = false;
  try { ok = ml_dsa65.verify(fromBase64(file.signature), signedPart(file), fromBase64(file.signerPublicKey), { context: SIGN_CONTEXT }); }
  catch { /* a key or signature of the wrong size is a failed check */ }
  if (!ok) throw new SealError("tampered", "The signature does not match the file");
}

/** Throws if the file is not ours or was changed. Needs no passphrase. */
export const checkFile = (bytes) => assertSignature(parseFile(bytes));

/** Checks the signature, then the passphrase, then that the signing key belongs to this file. Returns the record. */
export async function openRecord(bytes, passphrase) {
  const file = parseFile(bytes);
  assertSignature(file);
  const iterations = file.kdf?.iterations;
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_ITERATIONS) throw new SealError("format", "Unsupported key settings");
  const secrets = [];
  const keep = (secret) => { secrets.push(secret); return secret; };
  try {
    const key = await passphraseKey(passphrase, fromBase64(file.kdf.salt), iterations);
    let seeds;
    try { seeds = keep(await decrypt(key, file.privateKeys, "private keys")); }
    catch (cause) { throw new SealError("passphrase", "Wrong passphrase", { cause }); }
    try {
      const kem = ml_kem768.keygen(seeds.subarray(0, KEM_SEED));
      const dsa = ml_dsa65.keygen(seeds.subarray(KEM_SEED));
      keep(kem.secretKey); keep(dsa.secretKey);
      // Anyone can sign with a key of their own. Only the holder of the passphrase knows this one.
      if (!same(dsa.publicKey, fromBase64(file.signerPublicKey)) || !same(kem.publicKey, fromBase64(file.kemPublicKey)))
        throw new Error("The file was signed with another key");
      const sharedSecret = keep(ml_kem768.decapsulate(fromBase64(file.kemCipherText), kem.secretKey));
      const contentKeyBytes = keep(await decrypt(await wrappingKey(sharedSecret), file.contentKey, "content key"));
      const contentKey = await crypto.subtle.importKey("raw", contentKeyBytes, "AES-GCM", false, ["decrypt"]);
      return JSON.parse(new TextDecoder().decode(await decrypt(contentKey, file.content, "record")));
    } catch (cause) { throw new SealError("tampered", "The file was changed after it was sealed", { cause }); }
  } finally {
    for (const secret of secrets) secret.fill(0);
  }
}
