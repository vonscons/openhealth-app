// One real run, recorded earlier, for when the agent can't answer. It passes the same checks as a live report.
import { assertReport, buildChosenPacket, merkleRoot, splitIdentity } from "../../core/index.js";
import sample from "../../fixtures/OH-SUBJ-002.json";
import saved from "./saved-run.json";

let run = saved;
/** The demo leaves parts out, so it brings a run that was recorded without them. `parts` names what was sent. */
export const useRun = (other) => { run = other; };

export async function loadSavedRun() {
  const { recordedAt, parts, packet, packetHash, report } = run;
  if (await merkleRoot(packet.leaves) !== packet.merkleRoot) throw new Error("The saved packet was changed");
  assertReport(report, packet, packetHash);
  const { records, dayZero } = parts ? await buildChosenPacket(sample, parts) : { records: sample.records, dayZero: splitIdentity(sample).dayZero };
  const rows = records.map((record, i) => ({ record, leaf: packet.leaves[i] }));
  return { recordedAt, packetHash, report, rows, dayZero, handle: packet.handle };
}
