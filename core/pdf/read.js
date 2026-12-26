// Reads the text and its place on the page out of a PDF. The file is hostile input: only text is asked for.
// Nothing is drawn, and no script, form, link, attachment or font file in it is used.
import "pdfjs-dist/legacy/build/pdf.worker.mjs"; // sets globalThis.pdfjsWorker, so pdf.js starts no worker and loads no file of its own
import { AnnotationMode, getDocument, OPS, VerbosityLevel } from "pdfjs-dist/legacy/build/pdf.mjs";
import { codedError } from "../airlock.js";
import { readLayout } from "./layout.js";
import { MAX_BYTES } from "./open.js";

/**
 * All that this layout draws. Anything else could hide a value or show one that the text doesn't hold, so the file is refused:
 * pictures, transparency, clipping, layers, stretched text, other colors or sizes, and shapes over text.
 */
const DRAWS = new Set(["dependency", "beginText", "endText", "setFont", "moveText", "showText", "setFillRGBColor", "setStrokeRGBColor", "setLineWidth", "constructPath"].map((n) => OPS[n]));
const TEXT_COLORS = new Set(["#0f1f24", "#596b73"]), MARK_COLOR = "#ffffff";
const TEXT_SIZES = new Set([9, 10, 10.5, 13, 17]);

/** Null, or the code for refusing the page. */
function drawingProblem({ fnArray, argsArray }) {
  let color = null, texts = 0;
  for (const [i, op] of fnArray.entries()) {
    const args = argsArray[i];
    if (op === OPS.setTextRenderingMode) return "hidden-text"; // the layout never sets it; mode 3 is how scans carry a text layer
    if (!DRAWS.has(op)) return "unexpected-content";
    if (op === OPS.setFillRGBColor) color = args[0];
    if (op === OPS.setFont && !TEXT_SIZES.has(args[1])) return "unexpected-content";
    if (op === OPS.setLineWidth && args[0] > 1) return "unexpected-content";
    if (op === OPS.constructPath && args[0] !== OPS.stroke && (args[0] !== OPS.fill || texts)) return "unexpected-content";
    if (op === OPS.showText) {
      // The first text is the mark, white on its band. A glyph must be drawn as the character it is read as.
      if (!TEXT_COLORS.has(color) && (texts || color !== MARK_COLOR)) return "unexpected-content";
      if (args[0].some((g) => typeof g === "object" && g && g.fontChar !== g.unicode)) return "unexpected-content";
      texts++;
    }
  }
  return null;
}
/**
 * Everything the page draws, or null if the list is not complete. When a picture or anything else on the page fails, pdf.js gives no error:
 * it returns the steps it has so far, often none. Only a complete list ends with a chunk marked as the last.
 * Don't read `lastChunk` from the result instead: after an error pdf.js sets it to true itself, without passing through _renderPageChunk.
 */
async function drawingOf(page) {
  const take = page._renderPageChunk; // if pdf.js renames it, no list counts as complete and every file is refused
  let complete = false;
  page._renderPageChunk = function (chunk, ...rest) { complete ||= chunk.lastChunk === true; return take.call(this, chunk, ...rest); };
  const drawn = await page.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
  return complete ? drawn : null;
}
/** A font inside the file can draw any shape for a character. The layout uses only Helvetica, which the viewer brings. */
async function bringsFont(page, { fnArray, argsArray }) {
  const ids = new Set(argsArray.filter((_, i) => fnArray[i] === OPS.setFont).map(([id]) => id));
  const fonts = await Promise.all([...ids].map((id) => new Promise((done) => page.commonObjs.get(id, done))));
  return fonts.some((f) => f?.missingFile !== true || f.loadedName !== "Helvetica");
}

export const LIMITS = { bytes: MAX_BYTES, pages: 10, items: 5_000, characters: 100_000 };

const refusal = (e) => {
  if (typeof e?.code === "string") return e; // ours: the errors of pdf.js carry numbers
  if (e?.name === "PasswordException") return codedError("password", "The file is locked with a password");
  return codedError("damaged", "The file is not a readable PDF");
};

/** Returns the draft of core/pdf/layout.js. Throws an error with a code. The caller must stop it after a time limit: see open.js. */
export async function readPdf(bytes) {
  if (bytes.length > LIMITS.bytes) throw codedError("too-large", "The file is too large");
  if (!new TextDecoder("latin1").decode(bytes.subarray(0, 1024)).includes("%PDF-")) throw codedError("not-a-pdf", "The file is not a PDF");
  const task = getDocument({
    data: bytes.slice(), // pdf.js takes the buffer it is given
    stopAtErrors: true, enableXfa: false, disableFontFace: true, useSystemFonts: false, useWasm: false, useWorkerFetch: false,
    isOffscreenCanvasSupported: false, isImageDecoderSupported: false, disableWorkerRendering: true, maxImageSize: 0,
    verbosity: VerbosityLevel.ERRORS,
  });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > LIMITS.pages) throw codedError("too-many-pages", "The file has too many pages");
    const pages = [];
    let items = 0, characters = 0;
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const [left, bottom, right, top] = page.view;
      const kept = [];
      for await (const chunk of page.streamTextContent()) for (const i of chunk.items) {
        items++; characters += i.str.length;
        if (items > LIMITS.items || characters > LIMITS.characters) continue; // pdf.js fails if its stream is left early
        const [a, b, c, d, x, y] = i.transform;
        const odd = b !== 0 || c !== 0 || page.rotate !== 0 || a <= 0 || a !== d || d <= 0 || x < left || y < bottom || x + i.width > right || y + i.height > top;
        kept.push({ text: i.str, x, y, width: i.width, height: i.height, odd });
      }
      if (items > LIMITS.items || characters > LIMITS.characters) throw codedError("too-much-text", "The file holds too much text");
      const drawn = await drawingOf(page);
      let problem = drawn ? drawingProblem(drawn) : "unexpected-content";
      // getAnnotations returns notes, links and form fields.
      if (!problem && (await bringsFont(page, drawn) || (await page.getAnnotations({ intent: "any" })).length)) problem = "unexpected-content";
      if (problem === "hidden-text") throw codedError(problem, "The file holds invisible text. It may be a scan");
      pages.push({ items: kept, problem });
    }
    return readLayout(pages);
  } catch (e) {
    throw refusal(e);
  } finally {
    await task.destroy().catch(() => {});
  }
}
