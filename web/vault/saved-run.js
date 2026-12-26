// One real run, recorded earlier, for when the agent can't answer. It passes the same checks as a live report.
import { assertReport, buildChosenPacket, merkleRoot, splitIdentity } from "../../core/index.js";
import sample from "../../fixtures/OH-SUBJ-002.json";
import saved from "./saved-run.json";

let run = saved, recordOf = async () => sample;
/** The demo leaves parts out, so it brings a run that was recorded without them. `parts` names what was sent, and `record` gives the summary it was made from. */
export const useRun = (other, record) => { run = other; recordOf = record; };

export async function loadSavedRun() {
  const { recordedAt, parts, packet, packetHash, report } = run;
  if (await merkleRoot(packet.leaves) !== packet.merkleRoot) throw new Error("The saved packet was changed");
  assertReport(report, packet, packetHash);
  const vault = await recordOf();
  const { records, dayZero } = parts ? await buildChosenPacket(vault, parts) : { records: vault.records, dayZero: splitIdentity(vault).dayZero };
  const rows = records.map((record, i) => ({ record, leaf: packet.leaves[i] }));
  return { recordedAt, packetHash, report, rows, dayZero, handle: packet.handle };
}
