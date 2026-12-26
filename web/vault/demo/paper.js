// The first scene: a real PDF goes into the app's own file field. What lies on the screen before is drawn from the bytes of that same PDF.
import pdf from "../../../fixtures/OH-SUBJ-002-lab-report.pdf";
import { openReport } from "../reader.js";

const NAME = "lab-report.pdf", WIDTH = 595, HEIGHT = 842; // A4 in points
const RISE_MS = 900, SETTLE_MS = 1300, CALM = "cubic-bezier(0.65, 0, 0.35, 1)", LAND = "cubic-bezier(0.2, 0, 0, 1)";
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const file = () => new File([pdf], NAME, { type: "application/pdf" });

let reading = null;
/** The record this PDF gives, read by the app's own reader. The last picture and the recorded run count its entries. */
export const recordOf = () => (reading ??= openReport(file()).then((r) => r.vault));

const shape = (name, attributes, text = "") => {
  const node = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  node.textContent = text;
  return node;
};
const color = (...parts) => `rgb(${parts.map((p) => Math.round(p * 255)).join(" ")})`;
/** Our sample draws with three commands only: a text, a filled box and a line. Points count from the bottom left. */
const COMMANDS = [
  [/^BT (\S+) (\S+) (\S+) rg \/F(\d) (\S+) Tf (\S+) (\S+) Td \((.*)\) Tj ET$/, ([r, g, b, font, size, x, y], text) => shape("text", { x, y: HEIGHT - y, fill: color(r, g, b), "font-size": size, "font-weight": font === "2" ? 700 : 400 }, text.replace(/\\(.)/g, "$1"))],
  [/^(\S+) (\S+) (\S+) rg (\S+) (\S+) (\S+) (\S+) re f$/, ([r, g, b, x, y, width, height]) => shape("rect", { x, y: HEIGHT - y - height, width, height, fill: color(r, g, b) })],
  [/^(\S+) G (\S+) w (\S+) (\S+) m (\S+) (\S+) l S$/, ([gray, width, x1, y1, x2, y2]) => shape("line", { x1, y1: HEIGHT - y1, x2, y2: HEIGHT - y2, stroke: color(gray, gray, gray), "stroke-width": width })],
];
function drawn(content) {
  const page = shape("svg", { viewBox: `0 0 ${WIDTH} ${HEIGHT}` });
  for (const line of content.split("\n")) for (const [form, draw] of COMMANDS) {
    const [found, ...parts] = form.exec(line) ?? [];
    if (found) page.append(draw(parts, parts.at(-1)));
  }
  return page;
}
const pagesOf = (bytes) => [...new TextDecoder("latin1").decode(bytes).matchAll(/\nstream\n([^]*?)\nendstream/g)].map(([, content]) => drawn(content));

let paper = null, answer = null;
/** Also gives the file window back: a person who takes over before the script pressed gets the real one. */
export function removePaper() { paper?.remove(); paper = null; answer?.abort(); answer = null; }
const move = async (node, frames, options) => { if (!reduced()) await node.animate(frames, { fill: "both", ...options }).finished.catch(() => {}); };

/** The app's button asks the browser for a file. Here the demo answers instead of the computer's own window, once. */
export function answerFileWindow() {
  answer?.abort();
  answer = new AbortController();
  document.getElementById("file").addEventListener("click", (event) => event.preventDefault(), { once: true, signal: answer.signal });
}
/** The report comes in and lies on the empty page. */
export async function showPaper() {
  removePaper();
  const [first, second] = pagesOf(pdf);
  paper = document.createElement("div");
  paper.className = "paper";
  paper.dataset.demo = "paper";
  paper.setAttribute("role", "img");
  paper.setAttribute("aria-label", "A lab report, page 1 of 2");
  paper.append(second, first);
  document.body.append(paper);
  // Where the summary will stand. On a phone: between the title and the button, both of which stay readable.
  const box = (css) => document.querySelector(css).getBoundingClientRect(), place = box("main .no-page"), title = box("main h1"), rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const wide = matchMedia("(min-width: 77.5rem)").matches, top = wide ? place.top : title.bottom + rem, height = wide ? 42 * rem : Math.min(box("main .dock").top - top - 2 * rem, innerWidth * 0.8 * HEIGHT / WIDTH);
  Object.assign(paper.style, { top: `${top}px`, height: `${height}px`, left: `${(wide ? place.left + place.width / 2 : innerWidth / 2) - height * WIDTH / HEIGHT / 2}px` });
  await move(paper, [{ opacity: 0, transform: "translateY(3rem)" }, { opacity: 1, transform: "none" }], { duration: RISE_MS, easing: LAND });
}
/** Gives the file to the app, as if a person had picked it. From here on the app does everything itself. */
export function giveFile() {
  const field = document.getElementById("file"), given = new DataTransfer();
  given.items.add(file());
  field.files = given.files;
  field.dispatchEvent(new Event("change", { bubbles: true }));
}
/** The paper turns into the summary that was read from it. */
export async function settlePaper() {
  const page = document.querySelector("main .document .sheet"), node = paper;
  if (!node) return;
  if (page) {
    const a = node.getBoundingClientRect(), b = page.getBoundingClientRect(), time = { duration: SETTLE_MS, easing: CALM };
    await Promise.all([
      move(node, [{ transform: "none" }, { transform: `translate(${b.left - a.left}px, ${b.top - a.top}px) scale(${b.width / a.width})` }], time),
      move(node, [{ opacity: 1 }, { opacity: 1, offset: 0.45 }, { opacity: 0 }], time),
    ]);
  }
  removePaper();
}
