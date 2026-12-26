// The two pictures around the story, in one look: the cover before Play, and the last picture, which stays.
import { canonicalBytes, scanOutbound } from "../../../core/index.js";
import sample from "../../../fixtures/OH-SUBJ-002.json";
import { formatDate, partsOf } from "../airlock-view.js";
import { button, el } from "../ui.js";
import saved from "./recorded-run.json";
import { closeProof, openProof } from "./proof.js";
import { BRAND, COVER, LAST } from "./words.js";

const TURN_MS = 1100, SECOND_LINE_MS = 900, CALM = "cubic-bezier(0.65, 0, 0.35, 1)", LAND = "cubic-bezier(0.2, 0, 0, 1)";
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const over = (move) => move.finished.catch(() => {});

function card(kind, title, ...kids) {
  const words = el("div", { className: "card-words" }, el("p", { className: "card-brand" }, document.querySelector(".brand svg").cloneNode(true), BRAND), ...kids);
  const node = el("dialog", { className: `card ${kind}`, "aria-labelledby": title, "data-demo": kind }, words);
  document.body.append(node);
  node.showModal();
  return { node, words };
}

/** Shows the cover. The returned function turns its sheet into the real summary behind it, and resolves once the first scene stands free. */
export function openCover() {
  const { node, words } = card("cover", "cover-promise", el("p", { className: "card-small" }, COVER.why), el("h2", { id: "cover-promise" }, COVER.promise), el("p", { className: "card-foot" }, COVER.foot));
  // Nothing behind the cover can be changed, so a click beside Play must not count as one in the app.
  const kinds = ["pointerdown", "click"], still = (event) => { if (!event.composedPath().some((n) => n.classList?.contains("player"))) event.stopImmediatePropagation(); };
  kinds.forEach((kind) => addEventListener(kind, still, true));
  node.addEventListener("close", () => { kinds.forEach((kind) => removeEventListener(kind, still, true)); node.remove(); });

  return async function turn() {
    const page = document.querySelector("main .document .sheet");
    if (!node.open) return;
    if (!page || reduced()) return node.close();
    const a = node.getBoundingClientRect(), b = page.getBoundingClientRect(), time = { duration: TURN_MS, easing: CALM, fill: "both" };
    const there = `translate(${b.left - a.left}px, ${b.top - a.top}px) scale(${b.width / a.width}, ${b.height / a.height})`;
    await Promise.all([
      words.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, fill: "both" }), // gone before the sheet changes its shape
      node.animate([{ transform: "none" }, { transform: there }], time),
      node.animate([{ opacity: 1 }, { opacity: 1, offset: 0.45 }, { opacity: 0 }], time),
      node.animate([{ opacity: 1 }, { opacity: 0 }], { ...time, pseudoElement: "::backdrop" }),
    ].map(over));
    node.close();
  };
}

/**
 * What went out and what stayed, read back from the bytes. The parts are named by the app's own rule, so a part counts as left out only if none of its entries went.
 * `found` is the result of the app's own check for personal details, run once more on these bytes.
 */
export function splitOf(bytes) {
  const entries = JSON.parse(new TextDecoder().decode(bytes)).leaves.filter((l) => l.kind && l.kind !== "session"); // without the app's own marker
  const got = partsOf({ records: entries }), ids = new Set(got.map((p) => p.id)), count = got.reduce((n, p) => n + p.count, 0);
  const kept = partsOf(sample).filter((p) => !ids.has(p.id)), scan = scanOutbound(bytes, sample);
  return { got: got.map((p) => p.label), kept: kept.map((p) => p.label), sent: count, all: sample.records.length, found: scan.fields.reduce((n, f) => n + f.matches, 0), ok: scan.ok };
}

/**
 * The last picture. Every name and number comes from the bytes that were really sent, never typed in.
 * `sent` is null when nothing went out: then the packet of the recorded run is searched, and the foot says so. `reported`: the agent answered live.
 */
export async function openLast({ sent, reported }) {
  const split = splitOf(sent ?? canonicalBytes(saved.packet)), clean = split.ok && split.found === 0;
  const did = reported ? "live" : sent ? "none" : "recorded";
  const second = el("span", {}, did === "none" ? LAST.neverSent : LAST.never);
  const side = (kind, title, names, n) => el("section", { className: kind }, el("h3", {}, title), el("ul", { role: "list" }, ...names.map((name) => el("li", {}, name))), n && el("p", { className: "card-count" }, LAST.entries(n, split.all)));
  const search = button(LAST.search, async () => { await closeProof(); openProof(sent); }, "primary");
  const { node, words } = card("last", "last-title",
    el("h2", { id: "last-title" }, el("span", {}, LAST.did[did]), " ", second),
    el("div", { className: "card-split" }, side("got", LAST.got, split.got, split.sent), clean && side("kept", LAST.kept, [...split.kept, ...LAST.who])),
    el("p", { className: "card-check" }, LAST.checked(split.found)),
    el("div", { className: "card-actions" }, search, el("a", { className: "button quiet", href: new URL("../", location.href.split(/[?#]/)[0]).href }, LAST.open)),
    el("p", { className: "card-foot" }, sent ? LAST.foot : LAST.recordedOn(formatDate(saved.recordedAt))));
  node.addEventListener("close", () => node.remove());
  if (reduced()) return;
  second.animate([{ opacity: 0 }, { opacity: 0, offset: 0.6 }, { opacity: 1 }], { duration: SECOND_LINE_MS * 1.7, easing: "linear", fill: "backwards" });
  await Promise.all([
    node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 500, easing: LAND, pseudoElement: "::backdrop" }),
    node.animate([{ opacity: 0, transform: "translateY(0.75rem)" }, { opacity: 1, transform: "none" }], { duration: 500, easing: LAND }),
    words.animate([{ opacity: 1 }, { opacity: 1 }], { duration: SECOND_LINE_MS * 1.7 }),
  ].map(over));
}
