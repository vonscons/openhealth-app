// The program that opens the file, away from the page. It gets the bytes and answers once with {draft} or {code}.
import "./offline.js";
import { readPdf } from "./read.js";

globalThis.onmessage = async ({ data }) => {
  globalThis.onmessage = null;
  try { postMessage({ draft: await readPdf(new Uint8Array(data)) }); }
  catch (e) { postMessage({ code: e.code ?? "damaged" }); }
};
postMessage({ ready: true });
