// The proof: a real search in the bytes that were sent. It runs while the agent works, and anyone can open it again at the end.
import { canonicalBytes } from "../../../core/index.js";
import { el } from "../ui.js";
import { formatDateTime } from "../airlock-view.js";
import saved from "./recorded-run.json";
import { PROOF } from "./words.js";

const lower = (byte) => (byte >= 65 && byte <= 90 ? byte + 32 : byte);
/** Every place where `text` stands in `bytes`, capital or small letters alike. */
export function placesOf(text, bytes) {
  const wanted = [...new TextEncoder().encode(text)].map(lower), found = [];
  if (!wanted.length) return found;
  for (let i = 0; i + wanted.length <= bytes.length; i++) if (wanted.every((byte, j) => lower(bytes[i + j]) === byte)) { found.push(i); i += wanted.length - 1; }
  return found;
}

/** `sent` are the bytes this page sent, or null when the agent didn't answer. Then the packet of the saved run is searched, and the date says so. */
export function openProof(sent) {
  const bytes = sent ?? canonicalBytes(saved.packet), size = (text) => new TextEncoder().encode(text).length;
  const secret = JSON.parse(new TextDecoder().decode(bytes)).leaves.find((l) => l.name === "canary")?.value ?? null; // the app hides it too
  const [hideAt] = secret ? placesOf(secret, bytes) : [], hideEnd = secret && hideAt + size(secret);
  const read = (from, to) => (secret && from <= hideAt && to >= hideEnd
    ? new TextDecoder().decode(bytes.subarray(from, hideAt)) + "(secret marker)" + new TextDecoder().decode(bytes.subarray(hideEnd, to)) : new TextDecoder().decode(bytes.subarray(from, to)));

  const input = el("input", { type: "search", id: "proof-search", autocomplete: "off", spellcheck: false });
  const count = el("p", { className: "proof-count", role: "status" });
  const text = el("pre", { tabIndex: 0, role: "region", "aria-label": "The packet" }, read(0, bytes.length));
  input.addEventListener("input", () => {
    const places = placesOf(input.value, bytes), wide = size(input.value), nodes = [];
    let at = 0;
    for (const place of places) {
      if (secret && place < hideEnd && place + wide > hideAt) continue; // counted, but not shown
      nodes.push(read(at, place), el("mark", {}, read(place, at = place + wide)));
    }
    text.replaceChildren(...nodes, read(at, bytes.length));
    count.textContent = input.value ? PROOF.matches(places.length) : "";
    count.classList.toggle("none", Boolean(input.value) && !places.length);
    const first = text.querySelector("mark");
    text.scrollTop = first ? first.offsetTop - text.offsetTop - text.clientHeight / 3 : 0;
  });
  const dialog = el("dialog", { className: "proof", "aria-labelledby": "proof-title", "data-demo": "proof" },
    el("h2", { id: "proof-title" }, sent ? PROOF.live : PROOF.recorded),
    !sent && el("p", { className: "hint" }, `Recorded ${formatDateTime(saved.recordedAt)}. Nothing was sent today.`),
    el("div", { className: "proof-row" }, el("div", {}, el("label", { for: "proof-search" }, "Search"), input), count), text);
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}
/** Lets the page behind it come back softly. */
export async function closeProof() {
  const dialog = document.querySelector("dialog.proof");
  if (!dialog) return;
  const time = { duration: 260, easing: "ease", fill: "both" }, away = [{ opacity: 1 }, { opacity: 0 }];
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) await Promise.allSettled([dialog.animate(away, time), dialog.animate(away, { ...time, pseudoElement: "::backdrop" })].map((m) => m.finished));
  dialog.close();
}
