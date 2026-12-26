// The moment that needs a finger. No script may press a real sensor, so the demo says plainly that this one is its own.
const SVG = "http://www.w3.org/2000/svg", TIMES = { in: 260, pulse: 900, out: 260 };
const LINES = ["M7 19.5c-1.3-2.1-2-4.5-2-7a7 7 0 0 1 14 0c0 1.4-.1 2.7-.4 4", "M10 20.5c-1.3-2.3-2-5-2-8a4 4 0 0 1 8 0c0 2.6-.4 5-1.3 7.3", "M12 12.5c0 3 .3 5.3-.4 8.5", "M5.5 6.5A9.8 9.8 0 0 1 12 4c2.5 0 4.8.9 6.5 2.5"];

export async function approval(signal) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  for (const d of LINES) { const path = document.createElementNS(SVG, "path"); path.setAttribute("d", d); svg.append(path); }
  const card = document.createElement("div"), words = document.createElement("p");
  card.className = "demo-approval";
  card.popover = "manual";
  card.setAttribute("role", "status");
  words.textContent = "Demo approval";
  card.append(svg, words);
  document.body.append(card);
  card.showPopover();
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches, over = (move) => move.finished.catch(() => {});
  const from = { opacity: 0, transform: still ? "none" : "translateY(0.5rem) scale(0.98)" }, to = { opacity: 1, transform: "none" }, easing = "cubic-bezier(0.2, 0, 0, 1)";
  await over(card.animate([from, to], { duration: TIMES.in, easing, fill: "both" }));
  if (!signal?.aborted) await over(svg.animate(still ? [{ opacity: 1 }, { opacity: 1 }] : [{ opacity: 0.45, transform: "scale(1)" }, { opacity: 1, transform: "scale(1.08)" }, { opacity: 1, transform: "scale(1)" }], { duration: TIMES.pulse, easing: "ease-in-out", fill: "forwards" }));
  await over(card.animate([to, { opacity: 0 }], { duration: TIMES.out, easing, fill: "both" }));
  card.remove();
}
