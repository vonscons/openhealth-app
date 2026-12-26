// Small page helpers. Text always goes in as text, never as HTML.
import { NOTICE } from "./seal.js";

const SVG = "http://www.w3.org/2000/svg";
const ICONS = {
  lock: ["M6 11h12v9H6z", "M8.5 11V8a3.5 3.5 0 0 1 7 0v3"],
  out: ["M5 12h13", "m12.5 6.5 5.5 5.5-5.5 5.5"],
  check: ["m5 12.5 4.5 4.5L19 7.5"],
  alert: ["M12 4 2.8 19.5h18.4z", "M12 10v4.5", "M12 17v.2"],
  fail: ["M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z", "m9 9 6 6m0-6-6 6"],
  clock: ["M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z", "M12 7.5V12l3 2"],
  open: ["m7 10 5 5 5-5"],
  stop: ["M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z", "M9 9h6v6H9z"],
};
export function icon(name) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("icon");
  for (const d of ICONS[name]) {
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

/** Properties by name; aria-*, role and data-* as attributes. Null and false children are skipped. */
export function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue;
    if (/^(aria-|data-|role$|for$)/.test(key)) node.setAttribute(key, value);
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node[key] = value;
  }
  node.append(...kids.flat().filter((kid) => kid !== null && kid !== undefined && kid !== false));
  return node;
}

export const button = (text, onclick, kind = "quiet") => el("button", { type: "button", className: kind, onclick }, text);
const main = el("button", { type: "button", className: "primary" }), dock = el("div", { className: "dock" }, main);
/** True if the focus should stay on the main button. */
export const onMain = () => document.activeElement === main;
export const focusMain = () => main.focus({ preventScroll: true });
/**
 * The one main button. It is the same button on every screen, in the same place: only its name and what it does change.
 * A button that can't be pressed right now keeps the focus. `form` is the ID of the form it submits. `line` stands above it, one text or several, `label` is a small second line on it, and `other` is a second button of the same rank beside it.
 */
export function mainButton({ action, text, run = null, busy = false, form = null, line = null, label = null, other = null }) {
  main.type = form ? "submit" : "button";
  if (form) main.setAttribute("form", form); else main.removeAttribute("form");
  main.onclick = (e) => { if (main.getAttribute("aria-disabled")) e.preventDefault(); else run?.(); };
  main.replaceChildren(...(label ? twoLines(text, label) : [text]));
  main.dataset.action = action;
  if (busy) main.setAttribute("aria-disabled", "true"); else main.removeAttribute("aria-disabled");
  dock.replaceChildren(...[...[line ?? []].flat().map((text) => el("p", {}, text)), other ? el("div", { className: "two" }, main, other) : main].filter(Boolean));
  return dock;
}
/** The label of a button with a small second line. The space keeps the two apart when they are read aloud. */
export const twoLines = (text, label) => [el("span", {}, text), " ", el("small", {}, label)];
/** Shows that the main button's work is going on. */
export function mainBusy(text) { main.textContent = text; main.setAttribute("aria-disabled", "true"); }

/** A screen: the title, the pages, what belongs to them, and the main button, always in the same places. */
export const stage = (state, title, pages, beside, button) => el("div", { className: "stage", "data-state": state }, heading(title), el("div", { className: "beside" }, ...beside), pages, button);

/** A stable name for another button, whatever it says at the moment. */
export const named = (action, node) => { node.dataset.action = action; return node; };
export const heading = (text) => el("h1", { tabIndex: -1 }, text);
export const actions = (...kids) => el("div", { className: "actions" }, ...kids);
export const outside = (text, href, kind = "quiet") =>
  el("a", { className: `button ${kind}`, href, target: "_blank", rel: "noopener noreferrer" }, text, el("span", { className: "hidden" }, " (opens a new tab)"));

/** tone: ok, info, wait or fail. The icon and the words carry the meaning, the colour only supports it. */
export function notice(tone, text, ...kids) {
  const name = { ok: "check", info: "clock", wait: "alert", fail: "fail" }[tone];
  return el("div", { className: `notice ${tone}`, tabIndex: -1, "data-notice": tone },
    icon(name), el("div", {}, el("p", {}, text), kids.some(Boolean) && el("div", { className: "notice-actions" }, ...kids)));
}

export function facts(rows) {
  return el("dl", { className: "facts" }, ...rows.filter(Boolean).map(([term, value, mono]) =>
    el("div", {}, el("dt", {}, term), el("dd", { className: mono ? "mono" : "" }, value))));
}
export const disclosure = (title, ...kids) => el("details", {}, el("summary", {}, title), el("div", { className: "details-body" }, ...kids));

/** Opens a dialog with the focus on the safe choice. Resolves true only when the action is chosen; Escape is the safe choice. `highlight` names the button that stands out. `extra` is one more button that leaves the dialog open. */
export function confirmDialog({ title, text, safe, action, highlight = safe, extra = null }) {
  return new Promise((resolve) => {
    const opener = document.activeElement;
    const dialog = el("dialog", { role: "alertdialog", "aria-labelledby": "dialog-title", "aria-describedby": "dialog-text" },
      el("p", { className: "dialog-label" }, NOTICE),
      el("h2", { id: "dialog-title" }, title), el("p", { id: "dialog-text" }, text), extra,
      actions(el("button", { type: "button", "data-action": "keep", className: highlight === safe ? "primary" : "quiet", autofocus: true, onclick: () => dialog.close() }, safe),
        el("button", { type: "button", "data-action": "confirm", className: highlight === action ? "primary" : "quiet", onclick: () => dialog.close("yes") }, action)));
    dialog.addEventListener("close", () => {
      dialog.remove();
      if (opener?.isConnected) opener.focus();
      resolve(dialog.returnValue === "yes");
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}

/** From the home screen of an iPhone a file goes to the share sheet. A plain download could open it over the app, where there is no way back.
 *  `done` runs once the file is handed over, and never when the person closed the share sheet. A plain download runs it at once. */
export function download(name, parts, type, done = () => {}) {
  const plain = () => { save(name, parts, type); done(); };
  const files = navigator.standalone ? [new File(parts, name, { type })] : null;
  if (!files || !navigator.canShare?.({ files })) return plain();
  navigator.share({ files }).then(done, (e) => { if (e.name !== "AbortError") plain(); });
}
function save(name, parts, type) {
  const url = URL.createObjectURL(new Blob(parts, { type }));
  el("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Hands a file over. A phone gets its share sheet, because an iPhone may open a text file in the page instead of saving it.
 * Call it straight from a click: browsers forget a click after about five seconds. Neither way tells the page whether the file was saved.
 * False when the patient closed the share sheet.
 */
export async function handOver(name, bytes, type) {
  const files = [new File([bytes], name, { type })];
  if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files })) {
    try { await navigator.share({ files }); return true; }
    catch (e) { if (e.name === "AbortError") return false; }
  }
  save(name, [bytes], type);
  return true;
}

/** Says something to a screen reader without moving the focus. */
export function announce(text) {
  const live = document.getElementById("live");
  live.textContent = "";
  setTimeout(() => { live.textContent = text; }, 50);
}
