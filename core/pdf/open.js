// The page's side: starts the worker, waits at most a fixed time, and always ends it. Holds no PDF code.
import { codedError } from "../airlock.js";

export const MAX_BYTES = 2_000_000; // checked here before the file is read into memory, and again in the worker
export const TIME_LIMIT_MS = 10_000;
const MESSAGES = {
  "too-large": "The file is too large", "not-a-pdf": "The file is not a PDF", password: "The file is locked with a password", damaged: "The file is not a readable PDF",
  "too-many-pages": "The file has too many pages", "too-much-text": "The file holds too much text", "no-text": "A page has no text. It may be a scan",
  "no-synthetic-mark": "A page is not marked as synthetic", "unknown-layout": "This is not the supported layout",
  "mixed-documents": "The pages do not belong to one report", "unexpected-content": "A page holds something this layout does not have, such as a picture, a link or a form field",
  "hidden-text": "The file holds invisible text. It may be a scan", "nothing-read": "No result could be read",
};

const isRow = (r) => r && ["id", "name", "printed", "unit", "collectedAt"].every((k) => typeof r[k] === "string") && Number.isFinite(r.value) && Number.isInteger(r.page) && Number.isInteger(r.line);
const isDraft = (d) => d && typeof d.document === "object" && d.document && Array.isArray(d.rows) && d.rows.length > 0 && d.rows.every(isRow) && Array.isArray(d.unread);

/**
 * file: a File or Blob. startWorker: a function that returns a new Worker running the built core/pdf/worker.js.
 * Resolves with the draft {document, rows, unread}. Rejects with an error with a code.
 */
export async function openLabReport(file, startWorker, { timeLimit = TIME_LIMIT_MS } = {}) {
  if (file.size > MAX_BYTES) throw codedError("too-large", MESSAGES["too-large"]);
  const failed = () => codedError("reader-failed", "The file or the reader could not be opened");
  let bytes, worker, timer, sent = false;
  try { bytes = await file.arrayBuffer(); worker = startWorker(); } catch { throw failed(); }
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(codedError("timeout", "Reading the file took too long")), timeLimit);
      worker.onerror = (e) => { e.preventDefault?.(); reject(failed()); };
      worker.onmessageerror = worker.onerror;
      worker.onmessage = ({ data }) => {
        if (data?.ready === true && !sent) { sent = true; worker.postMessage(bytes, [bytes]); }
        else if (sent && isDraft(data?.draft)) resolve(data.draft);
        else if (sent && typeof data?.code === "string" && Object.hasOwn(MESSAGES, data.code)) reject(codedError(data.code, MESSAGES[data.code]));
        else reject(failed()); // an empty, repeated or unknown message
      };
    });
  } finally {
    clearTimeout(timer);
    worker.terminate();
  }
}
