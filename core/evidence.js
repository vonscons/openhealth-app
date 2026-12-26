// What the agent wallet signs. The page and the Node check share this text, so they cannot drift apart.
export const MANIFEST_SCHEMA = "openhealth.manifest/1";
export const SIGNATURE_SCHEMA = "openhealth.signature/1";

export function manifestMessage(sha256) {
  if (!/^0x[0-9a-f]{64}$/.test(sha256)) throw new Error("Not a SHA-256");
  return `OpenHealth evidence manifest\nSHA-256: ${sha256}\nI am the agent, and these are the logs of my run.`;
}
