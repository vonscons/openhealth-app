// The copy as a text file that any AI can read. Made only from the outgoing packet's own bytes, so it can't say more than the packet does.
import { assertPacket, scanOutbound, sha256Hex } from "../../core/index.js";
import { NOTICE } from "./seal.js";

/** The name gives nothing away: no share code, no date. */
export const COPY_FILE = { name: "Health-Summary-for-AI.txt", type: "text/plain" };

const KINDS = [["allergy", "Allergies"], ["medication", "Medications"], ["vital", "Vitals"], ["lab", "Lab results"]];

/** It always says that parts may be left out, so the sentence tells nothing about this copy. The share code and the marker stay out. */
function textOf({ leaves }) {
  const entries = leaves.filter((l) => l.kind !== "session"), value = (l) => `${l.value} ${l.unit}`.trim();
  const sections = KINDS.flatMap(([kind, title]) => {
    const own = entries.filter((l) => l.kind === kind);
    if (!own.length) return [];
    const markers = [...Map.groupBy(own, (l) => `${l.name}\0${l.unit}`).values()];
    return ["", title, ...markers.map((m) => `- ${m[0].name}: ${m.toSorted((a, b) => a.day - b.day).map((l) => `${value(l)} (day ${l.day})`).join(", ")}`)];
  });
  return ["Health summary", NOTICE, "Other parts of the record may be left out.", "Days are counted from the first entry.", ...sections, ""].join("\n");
}

/** The file, its hash, and the same scan as for sending, run over the file's own bytes. */
export async function prepareCopy(packetBytes, vault) {
  const packet = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(packetBytes));
  await assertPacket(packet);
  const bytes = new TextEncoder().encode(textOf(packet));
  return { bytes, hash: await sha256Hex(bytes), scan: scanOutbound(bytes, vault) };
}
