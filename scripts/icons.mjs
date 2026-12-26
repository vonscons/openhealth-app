// Draws every icon from one mark, the person of small squares, into web/vault/:   npm run icons
// Three drawings of the same person: many squares for the home screen, few for a browser tab and the app's header, fewer still for 16 pixels.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const INK = "#0F1E24", PETROL = "#15616D", RED = "#E2674A", CANVAS = "#F4F6F5";
const OUT = fileURLToPath(new URL("../web/vault/", import.meta.url));
const n = (x) => String(Math.round(x * 100) / 100);

/** H head, B body, R the heartbeat: the part you choose. */
const LARGE = ["...HHH...", "..HHHHH..", "..HHHHH..", "..HHHHH..", "...HHH...", ".BBBBBBB.", "BBBRBBBBB", "RRRBRBRRR", "BBBBBRBBB", "BBBBBBBBB"];
const SMALL = [".HHH.", ".HHH.", "BBRBB", "RRBRR", "BBBBB"];
const TINY = [".HHH.", ".HHH.", "BBRBB", "BBBBB"];
const HEAD_LARGE = 5, HEAD_SMALL = 2;

const colours = { H: INK, B: PETROL, R: RED };
/** One path per colour. `px` is the distance from square to square, `side` its size, `apart` the extra space under the head. */
export function paths(rows, head, { left, top, px, side, apart, round = 0 }) {
  const d = { H: "", B: "", R: "" }, r = round, s = side - 2 * r;
  rows.forEach((row, j) => [...row].forEach((c, i) => {
    if (c === ".") return;
    const x = left + i * px, y = top + j * px + (j < head ? 0 : apart);
    d[c] += r ? `M${n(x + r)} ${n(y)}h${n(s)}a${r} ${r} 0 0 1 ${r} ${r}v${n(s)}a${r} ${r} 0 0 1-${r} ${r}h-${n(s)}a${r} ${r} 0 0 1-${r}-${r}v-${n(s)}a${r} ${r} 0 0 1 ${r}-${r}z` : `M${n(x)} ${n(y)}h${side}v${side}h-${side}z`;
  }));
  return Object.entries(d).map(([c, path]) => `<path fill="${colours[c]}" d="${path}"/>`).join("");
}
const tile = (size, mark) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" rx="${Math.round(size * 0.19)}" fill="${CANVAS}"/>${mark}</svg>\n`;
/** On a field of 32: squares of 4 with a gap of 1, all on whole pixels. A tab on a screen with fine pixels has just these 32. The header of web/vault/index.html shows the same paths. */
const smallMark = () => paths(SMALL, HEAD_SMALL, { left: 4, top: 3, px: 5, side: 4, apart: 2 });
export const favicon = () => tile(32, smallMark());
/** On a field of 16: squares of 2 with a gap of 1. */
const tiny = () => tile(16, paths(TINY, HEAD_SMALL, { left: 1, top: 2, px: 3, side: 2, apart: 1 }));
/** `px` in whole pixels, so every square has sharp sides. Opaque to the edge: the system cuts the corners. */
export function large(size, px) {
  const gap = Math.max(1, Math.round(px * 0.12)), apart = Math.round(px / 2);
  const middle = (squares, more) => Math.round((size - squares * px + gap - more) / 2);
  const mark = paths(LARGE, HEAD_LARGE, { left: middle(9, 0), top: middle(10, apart), px, side: px - gap, apart, round: Math.round(px * 0.125) });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" fill="${CANVAS}"/>${mark}</svg>`;
}

/** An .ico file is a list of PNG files with a small table in front. */
function ico(pictures) {
  const head = Buffer.alloc(6 + 16 * pictures.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(pictures.length, 4);
  let at = head.length;
  pictures.forEach(({ size, png }, i) => {
    const row = 6 + 16 * i;
    head.writeUInt8(size, row); head.writeUInt8(size, row + 1);
    head.writeUInt16LE(1, row + 4); head.writeUInt16LE(32, row + 6);
    head.writeUInt32LE(png.length, row + 8); head.writeUInt32LE(at, row + 12);
    at += png.length;
  });
  return Buffer.concat([head, ...pictures.map(({ png }) => png)]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch(), page = await browser.newPage();
  const png = async (svg, size) => {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
    return page.screenshot({ omitBackground: true });
  };
  await writeFile(join(OUT, "icon.svg"), favicon());
  await writeFile(join(OUT, "favicon.ico"), ico([{ size: 16, png: await png(tiny(), 16) }, { size: 32, png: await png(favicon(), 32) }]));
  // The circle that no system cuts off has a radius of 40 percent. With a distance of 29 the person stays inside it.
  for (const [name, size, px] of [["apple-touch-icon.png", 180, 14], ["icon-192.png", 192, 15], ["icon-512.png", 512, 41], ["icon-maskable-512.png", 512, 29]]) await writeFile(join(OUT, name), await png(large(size, px), size));
  await browser.close();
}
