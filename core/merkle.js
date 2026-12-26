// Merkle tree over the packet leaves. Prefix 0x00 marks a leaf and 0x01 a node, so one can never pass for the other.
import { canonicalBytes, fromHex, sha256, toHex } from "./canonical.js";

const joined = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

export async function leafHash(leaf) {
  return "0x" + toHex(await sha256(joined(Uint8Array.of(0), canonicalBytes(leaf))));
}

/** Leaves must already be in id order. A published leaf {redacted:true, leafHash} counts by its stored hash. */
export async function merkleRoot(leaves) {
  if (!leaves.length) throw new Error("No leaves");
  let level = await Promise.all(leaves.map(async (l) => fromHex(l.redacted === true ? l.leafHash : await leafHash(l))));
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2)
      next.push(sha256(joined(Uint8Array.of(1), level[i], level[i + 1] ?? level[i])));
    level = await Promise.all(next);
  }
  return "0x" + toHex(level[0]);
}
