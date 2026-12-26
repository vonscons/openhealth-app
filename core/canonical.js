// Canonical JSON and SHA-256. Runs in browsers and in Node through WebCrypto.
const encoder = new TextEncoder();

function encode(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(encode).join(",")}]`;
  if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype)
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${encode(value[k])}`).join(",")}}`;
  throw new Error("Canonical JSON takes only plain JSON values");
}

/** Sorted keys, no whitespace. Refuses anything JSON would silently drop or change. */
export const canonicalJson = (value) => encode(value);
export const canonicalBytes = (value) => encoder.encode(encode(value));

export const toHex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
export const fromHex = (hex) => {
  if (!/^(0x)?([0-9a-f]{2})*$/.test(hex)) throw new Error("Not lowercase hex");
  return Uint8Array.from(hex.replace(/^0x/, "").match(/../g) ?? [], (h) => parseInt(h, 16));
};

export const sha256 = async (bytes) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
/** SHA-256 as a 0x bytes32 string, the form the contract stores. */
export const sha256Hex = async (bytes) => "0x" + toHex(await sha256(bytes));
