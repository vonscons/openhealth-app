import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { approvePacket, createDeviceKey, fileId, lockPassword, newPassword, openPassword, prfOutput, readPassword } from "../../web/vault/device.js";
import { openRecord, sealRecord } from "../../web/vault/seal.js";

const { subtle } = webcrypto;
const record = JSON.parse(await readFile(new URL("../../fixtures/OH-SUBJ-002.json", import.meta.url)));
const HASH = `0x${"ab".repeat(32)}`;
const code = (expected) => (e) => e.code === expected;
const random = (n) => webcrypto.getRandomValues(new Uint8Array(n));
const sha256 = async (bytes) => new Uint8Array(await subtle.digest("SHA-256", bytes));
const url64 = (bytes) => Buffer.from(bytes).toString("base64url");
const refuse = (name) => { throw new DOMException("no", name); };
function der(raw) {
  const number = (part) => { let n = [...part]; while (n.length > 1 && n[0] === 0) n = n.slice(1); if (n[0] > 127) n = [0, ...n]; return [2, n.length, ...n]; };
  const body = [...number(raw.subarray(0, 32)), ...number(raw.subarray(32))];
  return new Uint8Array([0x30, body.length, ...body]);
}

/** An authenticator in software. `edit` changes what it is about to answer; `now` is read on every call. */
function device(now = {}) {
  const keys = new Map(), env = { origin: "http://localhost:5174", rpId: "localhost" };
  const seen = [];
  const results = async (entry, salt, creating) => {
    if (!salt || now.noPrf || (creating && now.prfLater)) return creating ? { prf: { enabled: !now.noPrf } } : {};
    const output = await sha256(new Uint8Array([...entry.secret, ...salt]));
    return { prf: { ...(creating ? { enabled: true } : {}), results: { first: (now.prfEdit?.(output) ?? output).buffer } } };
  };
  const answer = async (type, challenge) => {
    const client = { type, challenge: url64(challenge), origin: env.origin, crossOrigin: false };
    const auth = new Uint8Array([...await sha256(new TextEncoder().encode(env.rpId)), 5, 0, 0, 0, 0]);
    now.edit?.(client, auth);
    return { clientDataJSON: new TextEncoder().encode(JSON.stringify(client)).buffer, authenticatorData: auth.buffer };
  };
  env.credentials = {
    async create({ publicKey: o }) {
      seen.push(o);
      if (now.refuse) refuse(now.refuse);
      const params = now.rsa ? { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" } : { name: "ECDSA", namedCurve: "P-256" };
      const pair = await subtle.generateKey(params, true, ["sign", "verify"]);
      const id = url64(random(16)), entry = { pair, secret: random(32), rsa: now.rsa };
      keys.set(id, entry);
      const spki = await subtle.exportKey("spki", pair.publicKey), said = await answer("webauthn.create", o.challenge), extensions = await results(entry, o.extensions.prf.eval?.first, true);
      return { id, getClientExtensionResults: () => extensions, response: { clientDataJSON: said.clientDataJSON, getAuthenticatorData: () => said.authenticatorData, getPublicKey: () => spki, getPublicKeyAlgorithm: () => (now.rsa ? -257 : -7) } };
    },
    async get({ publicKey: o, signal }) {
      seen.push(o);
      if (now.refuse || signal?.aborted) refuse(now.refuse ?? "AbortError");
      const id = url64(o.allowCredentials[0].id), entry = keys.get(id);
      if (!entry) refuse("NotAllowedError"); // a browser doesn't say that the passkey is gone
      const said = await answer("webauthn.get", o.challenge);
      const signed = new Uint8Array([...new Uint8Array(said.authenticatorData), ...await sha256(said.clientDataJSON)]);
      const signature = entry.rsa ? new Uint8Array(await subtle.sign("RSASSA-PKCS1-v1_5", entry.pair.privateKey, signed))
        : der(new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, entry.pair.privateKey, signed)));
      now.afterSigning?.(said, signature);
      const extensions = await results(entry, o.extensions?.prf.evalByCredential[id]?.first, false);
      return { id: now.otherId ?? id, getClientExtensionResults: () => extensions, response: { ...said, signature: signature.buffer } };
    },
  };
  return { env, keys, seen, now };
}

test("an approval passes, returns only a time, and never repeats a challenge", async () => {
  const d = device(), { key } = await createDeviceKey(d);
  for (let i = 0; i < 20; i++) assert.deepEqual(Object.keys(await approvePacket(key, HASH, d)), ["approvedAt"]); // 20 signatures of varying DER length
  const asked = d.seen.slice(1);
  assert.equal(new Set(asked.map((o) => url64(o.challenge))).size, 20);
  assert.ok(d.seen.every((o) => (o.userVerification ?? o.authenticatorSelection.userVerification) === "required"));
});
test("an RSA key works too", async () => {
  const d = device({ rsa: true }), { key } = await createDeviceKey(d);
  assert.ok((await approvePacket(key, HASH, d)).approvedAt instanceof Date);
});

const flip = (buffer, at) => { new Uint8Array(buffer)[at] ^= 1; };
let earlier;
const BAD = {
  "user not verified": { edit: (_c, a) => { a[32] = 1; } },
  "user not present": { edit: (_c, a) => { a[32] = 4; } },
  "another site": { edit: (c) => { c.origin = "http://localhost:5173"; } },
  "inside a frame": { edit: (c) => { c.crossOrigin = true; } },
  "another RP ID": { edit: (_c, a) => { a[0] ^= 1; } },
  "another challenge": { edit: (c) => { c.challenge = url64(random(32)); } },
  "a replayed approval": { edit: (c) => { earlier ??= c.challenge; c.challenge = earlier; }, twice: true },
  "another type": { edit: (c) => { c.type = "webauthn.create"; } },
  "changed signature": { afterSigning: (_s, signature) => { signature[signature.length - 1] ^= 1; } },
  "empty signature": { afterSigning: (_s, signature) => { signature.fill(0); } },
  "data changed after signing": { afterSigning: (said) => flip(said.authenticatorData, 36) },
  "another key": { otherId: "AAAA" },
};
for (const [name, { twice, ...bad }] of Object.entries(BAD)) test(`refused: ${name}`, async () => {
  const d = device(), { key } = await createDeviceKey(d);
  Object.assign(d.now, bad);
  if (twice) await approvePacket(key, HASH, d);
  await assert.rejects(approvePacket(key, HASH, d), code("unverified"));
});
test("refused: a stored public key that was swapped", async () => {
  const d = device(), { key } = await createDeviceKey(d), { key: other } = await createDeviceKey(d);
  await assert.rejects(approvePacket({ ...key, publicKey: other.publicKey }, HASH, d), code("unverified"));
});
test("cancelled, deleted, unsupported and not set up each have their code", async () => {
  const d = device(), { key } = await createDeviceKey(d);
  for (const [name, expected] of [["NotAllowedError", "cancelled"], ["AbortError", "cancelled"], ["NotSupportedError", "unsupported"], ["SecurityError", "unsupported"]]) {
    d.now.refuse = name;
    await assert.rejects(approvePacket(key, HASH, d), code(expected));
    await assert.rejects(createDeviceKey(d), code(expected));
  }
  d.now.refuse = null;
  d.keys.clear();
  await assert.rejects(approvePacket(key, HASH, d), code("cancelled"));
  for (const bad of [null, {}, { ...key, alg: -8 }, { ...key, id: "%%" }, { ...key, publicKey: "<" }]) await assert.rejects(approvePacket(bad, HASH, d), code("setup"));
});
test("a passkey made without user verification is refused", async () => {
  await assert.rejects(createDeviceKey(device({ edit: (_c, a) => { a[32] = 1; } })), code("unverified"));
});

// ------------------------------------------------------------------ the password nobody types

async function locked(d, password = newPassword(), file = HASH) {
  const salt = random(32), { key, output } = await createDeviceKey({ salt, env: d.env });
  return { password, file, key, box: await lockPassword(password, { output, salt, id: key.id, file }) };
}
test("passwords are 256 random bits and survive being typed by hand", () => {
  const made = Array.from({ length: 50 }, newPassword);
  assert.equal(new Set(made).size, 50);
  for (const p of made) {
    assert.match(p, /^([0-9A-HJKMNP-TV-Z]{4}-){12}[0-9A-HJKMNP-TV-Z]{4}$/);
    assert.equal(readPassword(` ${p.toLowerCase().replaceAll("-", " ").replaceAll("0", "o").replaceAll("1", "l")} `), p);
  }
  for (const own of ["correct horse battery", "Olli's passphrase 101"]) assert.equal(readPassword(own), own);
});
test("the stored password opens with the passkey, and holds nothing readable", async () => {
  const d = device(), { password, file, box } = await locked(d);
  assert.equal(await openPassword(box, file, d), password);
  assert.ok(!JSON.stringify(box).includes(password.slice(0, 4)));
  assert.deepEqual(Object.keys(box).sort(), ["data", "id", "iv", "salt"]);
});
test("the PRF output is erased after use", async () => {
  const output = random(32);
  await lockPassword("p", { output, salt: random(32), id: "AAAA", file: HASH });
  assert.ok(output.every((b) => b === 0));
});
test("a device that gives the PRF output only on a second prompt works", async () => {
  const d = device({ prfLater: true }), salt = random(32), { key, output } = await createDeviceKey({ salt, env: d.env });
  assert.deepEqual([key.prf, output], [true, null]);
  assert.equal((await prfOutput(key.id, salt, d)).length, 32);
});
test("wrong or missing PRF output opens nothing", async () => {
  const d = device(), { box, file } = await locked(d);
  d.now.prfEdit = (o) => { o[0] ^= 1; return o; };
  await assert.rejects(openPassword(box, file, d), code("locked"));
  d.now.prfEdit = (o) => o.slice(0, 16);
  await assert.rejects(openPassword(box, file, d), code("noprf"));
  Object.assign(d.now, { prfEdit: null, noPrf: true });
  await assert.rejects(openPassword(box, file, d), code("noprf"));
  assert.equal((await createDeviceKey(d)).key.prf, false);
});
test("an empty or odd-sized PRF output counts as no PRF", async () => {
  for (const size of [0, 16, 31]) {
    const { key, output } = await createDeviceKey({ salt: random(32), env: device({ prfEdit: (o) => o.slice(0, size) }).env });
    assert.deepEqual([key.prf, output], [false, null]);
    await assert.rejects(lockPassword("p", { output: new Uint8Array(size), salt: random(32), id: "AAAA", file: HASH }), code("noprf"));
  }
});
test("PRF output from another passkey, or without its signature, is refused", async () => {
  const d = device(), { key } = await createDeviceKey({ salt: random(32), env: d.env }), ask = (options = {}) => prfOutput(key.id, random(32), { ...d, key, ...options });
  assert.equal((await ask()).length, 32);
  d.now.otherId = "AAAA";
  await assert.rejects(ask(), code("unverified"));
  await assert.rejects(ask({ key: null }), code("unverified"));
  Object.assign(d.now, { otherId: undefined, afterSigning: (_s, signature) => { signature[signature.length - 1] ^= 1; } });
  await assert.rejects(ask(), code("unverified"));
});
test("a passkey made only for approvals gives no PRF output", async () => {
  const d = device(), { key, output } = await createDeviceKey(d);
  assert.deepEqual([output, key.prf, d.seen[0].extensions], [null, true, { prf: {} }]);
});
test("a changed stored password is refused", async () => {
  const d = device(), { box, file } = await locked(d), { key: other } = await createDeviceKey(d);
  const flipped = (text) => { const b = Buffer.from(text, "base64"); b[0] ^= 1; return b.toString("base64"); };
  for (const bad of [{ data: flipped(box.data) }, { iv: flipped(box.iv) }, { salt: flipped(box.salt) }, { id: other.id }, { data: 7 }, { salt: "%" }])
    await assert.rejects(openPassword({ ...box, ...bad }, file, d), code("locked"), JSON.stringify(bad));
  await assert.rejects(openPassword(box, `0x${"cd".repeat(32)}`, d), code("locked"), "bound to its file");
});
test("two records have different passwords, and a recovery password opens only its own file", async () => {
  const d = device(), files = [];
  for (let i = 0; i < 2; i++) {
    const password = newPassword(), sealed = await sealRecord(record, password), file = await fileId(sealed);
    files.push({ sealed, ...await locked(d, password, file) });
  }
  const [a, b] = files;
  assert.notEqual(a.password, b.password);
  assert.deepEqual(await openRecord(a.sealed, await openPassword(a.box, a.file, d)), record);
  assert.deepEqual(await openRecord(b.sealed, readPassword(b.password.toLowerCase())), record);
  await assert.rejects(openRecord(a.sealed, b.password), code("passphrase"));
  await assert.rejects(openPassword(a.box, b.file, d), code("locked"));
});
