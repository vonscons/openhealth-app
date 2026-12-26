// Turns a lab report (PDF) into a record. The file is read in a worker on this device: it is never stored, and no request carries it.
import { vaultFromDraft } from "../../core/pdf/layout.js";
import { openLabReport } from "../../core/pdf/open.js";
import { admitRecord } from "./files.js";

const WORKER = "/dist/reader.js"; // core/pdf/worker.js, built as its own file. The app and its demo share it
/** The page allows no script address made from text. This policy knows one address and ignores what it is given. */
const policy = globalThis.trustedTypes?.createPolicy("openhealth-reader", { createScriptURL: () => WORKER });
const startWorker = () => new Worker(policy ? policy.createScriptURL("") : WORKER, { type: "module" });

export const isPdf = async (file) => (await file.slice(0, 1024).text()).includes("%PDF-");
/** The reader refused nothing here: it did not get to an answer, so another try can help. */
const NO_ANSWER = new Set(["reader-failed", "timeout"]);

/** Every value that was read goes in, and pressing Lock accepts them. `unread` are the lines nobody guessed. Codes: report, reader. */
export async function openReport(file) {
  try {
    const draft = await openLabReport(file, startWorker);
    const { vault } = await admitRecord(vaultFromDraft(draft, draft.rows.map((r) => r.id)));
    return { vault, read: draft.rows.length, unread: draft.unread };
  } catch (cause) { throw Object.assign(new Error("The report was not read", { cause }), { code: NO_ANSWER.has(cause.code) ? "reader" : "report" }); }
}
