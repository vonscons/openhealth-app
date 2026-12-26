// What the demo puts in place of the browser's own services, before the app loads. This file is only in the demo bundle.
//   storage    in memory, so nothing a visitor has stored is read, changed or deleted
//   passkeys   a software key that answers like a device. The app still checks every answer itself. It shows "Demo approval" each time.
//   ?id        the real passkey service instead, limited to one demo passkey that is used again at every rehearsal
import { INSTALLED } from "../config.js";
import { SENSOR } from "../words.js";
import { approval } from "./approval.js";
import { startAgain, withButton } from "./ask.js";

const APP_DEVICE = "openhealth-device"; // where the app keeps its passkey's ID and public key
const STAGE_DEVICE = "openhealth-demo-device"; // the only thing the demo ever stores, and only in stage mode
const toUrl64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const sha256 = async (bytes) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));

/** Replaces one browser service for good, and refuses to go on if the browser didn't take it. */
export function replace(owner, name, value) {
  try { Object.defineProperty(owner, name, { value, enumerable: true, configurable: false, writable: false }); } catch { /* checked next */ }
  if (owner[name] !== value) throw new Error(`This browser didn't let the demo replace ${name}`);
}

function memory(first = {}, onSet = () => {}) {
  const kept = new Map(Object.entries(first));
  return Object.freeze({
    getItem: (key) => kept.get(String(key)) ?? null,
    setItem(key, value) { kept.set(String(key), String(value)); onSet(String(key), String(value)); },
    removeItem: (key) => void kept.delete(String(key)),
    clear: () => kept.clear(),
    key: (i) => [...kept.keys()][i] ?? null,
    get length() { return kept.size; },
  });
}

/** WebAuthn answers in software: a fresh P-256 key, gone with the page. */
function softwareKeys() {
  const keys = new Map(), refuse = () => { throw new DOMException("Not confirmed", "NotAllowedError"); };
  const der = (raw) => {
    const number = (part) => { let at = 0; while (at < 31 && part[at] === 0) at++; const cut = [...part.subarray(at)]; if (cut[0] > 127) cut.unshift(0); return [2, cut.length, ...cut]; };
    const body = [...number(raw.subarray(0, 32)), ...number(raw.subarray(32))];
    return new Uint8Array([0x30, body.length, ...body]);
  };
  const clientData = (type, challenge) => new TextEncoder().encode(JSON.stringify({ type, challenge: toUrl64(challenge), origin: location.origin, crossOrigin: false }));
  const authData = async () => new Uint8Array([...await sha256(new TextEncoder().encode(location.hostname)), 1 | 4, 0, 0, 0, 0]); // present and verified
  const prf = async (key, salt) => (salt ? { enabled: true, results: { first: await crypto.subtle.sign("HMAC", key.secret, salt) } } : { enabled: true });
  return Object.freeze({
    async create({ publicKey: asked }) {
      await approval();
      const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
      const key = { id: toUrl64(crypto.getRandomValues(new Uint8Array(16))), pair, secret: await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign"]) };
      keys.set(key.id, key);
      const spki = await crypto.subtle.exportKey("spki", pair.publicKey), data = await authData(), extensions = { prf: await prf(key, asked.extensions?.prf?.eval?.first) };
      return { id: key.id, type: "public-key", getClientExtensionResults: () => extensions,
        response: { clientDataJSON: clientData("webauthn.create", asked.challenge), getAuthenticatorData: () => data, getPublicKey: () => spki, getPublicKeyAlgorithm: () => -7 } };
    },
    async get({ publicKey: asked, signal }) {
      const key = asked.allowCredentials.map(({ id }) => keys.get(toUrl64(id))).find(Boolean);
      if (!key) refuse();
      await approval(signal);
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const data = await authData(), client = clientData("webauthn.get", asked.challenge);
      const raw = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.pair.privateKey, new Uint8Array([...data, ...await sha256(client)])));
      const salt = asked.extensions?.prf?.evalByCredential?.[key.id]?.first, extensions = salt ? { prf: await prf(key, salt) } : {};
      return { id: key.id, type: "public-key", getClientExtensionResults: () => extensions, response: { clientDataJSON: client, authenticatorData: data, signature: der(raw) } };
    },
  });
}

/** From the home screen, the demo's passkey has one fixed name. A new passkey takes the place of the old one, so rehearsals don't pile up. An iPhone and a Mac may share their passkeys, so each has its own. */
const holder = () => new TextEncoder().encode(`openhealth-demo/${SENSOR ? "iphone" : "other"}/app`);

/** True once a passkey was made here that can't lock a password. The demo's app would then ask for a password of the person's own, and a script can't answer that. */
export const cannotLock = () => { try { return JSON.parse(localStorage.getItem(STAGE_DEVICE)).prf === false; } catch { return false; } };

/** The real service, for the demo's own passkey only. It never asks for another one, and nothing here can delete one. */
function onlyDemoKey(real, known, forget, keep) {
  const create = (options) => real.create(options), get = (options) => real.get(options);
  const [make, use] = INSTALLED ? [withButton(create), withButton(get, { forget })] : [create, get];
  return Object.freeze({
    async create(options) {
      const { publicKey } = options, name = "OpenHealth demo";
      const made = await make({ ...options, publicKey: { ...publicKey, user: { ...publicKey.user, ...(INSTALLED && { id: holder() }), name, displayName: name } } });
      const { prf } = made.getClientExtensionResults();
      if (INSTALLED && prf?.enabled !== true && !prf?.results?.first) { // found out only now: from here on the marked stand-in plays
        keep(JSON.stringify({ id: made.id, prf: false }));
        startAgain("?standin");
        return new Promise(() => {}); // the page is on its way out
      }
      known.add(made.id);
      return made;
    },
    async get(options) {
      const asked = options.publicKey?.allowCredentials ?? [];
      if (!asked.length || !asked.every(({ id }) => known.has(toUrl64(id)))) throw new DOMException("Not the demo's passkey", "NotAllowedError");
      return use(options);
    },
  });
}

/** Puts everything in place, or throws. Until this returned, the app must not load. `sent()` gives the exact bytes the page sent. */
export function putStandInsInPlace({ stage }) {
  let first = {}, onSet, credentials;
  if (stage) {
    const real = window.localStorage, saved = real.getItem(STAGE_DEVICE), known = new Set();
    if (saved) { first = { [APP_DEVICE]: saved }; known.add(JSON.parse(saved).id); }
    onSet = (key, value) => {
      if (key !== APP_DEVICE) return;
      real.setItem(STAGE_DEVICE, value); // ID and public key, nothing secret
      if (INSTALLED && JSON.parse(value).prf === false) startAgain("?standin"); // the device promised to lock a password, then didn't
    };
    credentials = onlyDemoKey(navigator.credentials, known, () => real.removeItem(STAGE_DEVICE), (value) => real.setItem(STAGE_DEVICE, value));
  } else {
    credentials = softwareKeys();
    replace(window, "PublicKeyCredential", Object.freeze({ isUserVerifyingPlatformAuthenticatorAvailable: async () => true, getClientCapabilities: async () => ({ "extension:prf": true }) }));
  }
  replace(window, "localStorage", memory(first, onSet));
  replace(window, "sessionStorage", memory());
  replace(navigator, "credentials", credentials);

  let bytes = null;
  replace(window, "XMLHttpRequest", class extends XMLHttpRequest { // the app sends the packet with it
    send(body) { if (body instanceof Uint8Array) bytes = body.slice(); super.send(body); }
  });
  addEventListener("beforeunload", (event) => event.stopImmediatePropagation(), true); // nothing here can be lost
  return { sent: () => bytes };
}
