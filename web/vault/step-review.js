// Step 2: what stays, what goes, and to whom. Everything shown is read back from the packet that would be sent.
import { formatBytes, partsOf, prettyPacket } from "./airlock-view.js";
import { agentsCopy, documentPage, squaresFrom, yourDocument } from "./document.js";
import { EASE, FADE_IN, FADE_OUT, MOTION, play } from "./motion.js";
import { recoveryOffer } from "./step-record.js";
import { button, disclosure, el, heading, mainButton, named, notice, outside, stage, twoLines } from "./ui.js";
import { WORDS } from "./words.js";

const KINDS = {
  lab: ["lab value", "lab values"], vital: ["vital sign", "vital signs"], medication: ["medication", "medications"], allergy: ["allergy", "allergies"],
};
const plural = (n, [one, many]) => `${n} ${n === 1 ? one : many}`;
const list = (items) => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/** What didn't pass both scans is never shown as a copy. */
const scansOk = (air) => air.scan.ok && air.file.scan.ok;
/** Both pages side by side. They are kept while the packet stays the same, so nothing the patient opened closes again. */
export function pairFor(app) {
  const { air, vault } = app;
  if (!app.pair) {
    const yours = documentPage({ title: WORDS.yours, content: yourDocument(vault), bytes: squaresFrom(app.sealed) });
    const node = el("div", { className: "pair" });
    app.pair = { node, yours, agents: null, key: null, before: null };
  }
  const { pair } = app, clean = air && scansOk(air) ? air : null, key = clean && clean.packetHash;
  if (!pair.agents || (air && pair.key !== key)) { // a copy that is still being built leaves the old one standing
    pair.before = pair.agents;
    pair.key = key;
    pair.agents = documentPage({ title: WORDS.copy, content: agentsCopy(vault, clean), bytes: squaresFrom(app.sealed), tone: "agents" });
  }
  pair.node.replaceChildren(pair.yours.node, pair.agents.node);
  return pair;
}

const narrow = () => matchMedia("(max-width: 77.49rem)").matches;
const calmly = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
/** Sideways on a phone: which page is in front. The pages also follow a swipe. */
function pageSwitch({ node, yours, agents }) {
  const show = (page) => { const at = page.node.getBoundingClientRect(), frame = node.getBoundingClientRect(); node.scrollBy({ left: at.left - frame.left - parseFloat(getComputedStyle(node).paddingLeft), behavior: calmly() ? "instant" : "smooth" }); };
  const option = (page, text) => el("button", { type: "button", "aria-pressed": "false", onclick: () => show(page) }, text);
  const buttons = [option(yours, WORDS.yours), option(agents, WORDS.copy)];
  const mark = () => { const second = node.classList.contains("gliding") || node.scrollLeft > (node.scrollWidth - node.clientWidth) / 2; buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(second === Boolean(i)))); };
  node.onscroll = mark;
  requestAnimationFrame(mark);
  return el("div", { className: "switch", role: "group", "aria-label": "Page" }, ...buttons);
}

/** The page the patient just saw moves aside, and the agent's copy comes out from under it, turning into what the agent gets. */
export async function glide({ node, yours, agents }, from) {
  const place = (page) => page.node.getBoundingClientRect(), slide = (x, y) => `translate(${x}px, ${y}px)`;
  const morph = (delay) => agents.changesFrom(yours, { delay });
  if (!narrow()) {
    const back = (page) => [{ transform: slide(from.left - place(page).left, from.top - place(page).top) }, { transform: "none" }];
    const later = MOTION.copyLater;
    (await play([
      { node: yours.node, frames: back(yours), ms: MOTION.glide, ease: EASE.across, calm: FADE_IN },
      { node: agents.node, frames: back(agents), ms: MOTION.glide, delay: later, ease: EASE.across, calm: FADE_IN },
      ...morph(later + MOTION.glide * 0.45)]))();
    return;
  }
  // On a phone both pages move as one strip, straight from the page the patient just saw to the copy beside it.
  const a = place(yours), end = node.scrollWidth - node.clientWidth;
  const strip = [{ transform: slide(from.left - a.left, from.top - a.top) }, { transform: slide(-end, 0) }];
  if (calmly()) node.scrollLeft = end; else node.classList.add("gliding"); // the pages may leave their row while they move
  const settle = await play([
    ...[yours, agents].map((page) => ({ node: page.node, frames: strip, ms: MOTION.glide, ease: EASE.across, calm: FADE_IN })),
    ...morph(MOTION.glide * 0.45)]);
  settle();
  node.classList.remove("gliding");
  node.scrollLeft = end;
}
/** One group turned on or off: only the copy changes, from left to right. */
export async function turnGroup({ agents, before }) {
  if (before) (await play(agents.changesFrom(before, { spread: MOTION.turnSpread, ms: MOTION.turn })))();
}
/** After the approval the agent's copy leaves to the right. */
export const sendAway = ({ agents }) => play([{ node: agents.node, frames: [{ transform: "none", opacity: 1 }, { transform: "translateX(60vw)", opacity: 0 }], ms: MOTION.send, ease: EASE.across, calm: FADE_OUT }]);

/** The counts, read back from the packet. */
function whatGoes({ rows, shown }) {
  const leaves = shown.leaves.filter((l) => !l.redacted);
  const counts = Object.entries(KINDS).flatMap(([kind, names]) => {
    const found = leaves.filter((l) => l.kind === kind);
    if (!found.length) return [];
    return [plural(found.length, kind === "vital" && found.every((l) => /weight/i.test(l.name)) ? ["weight", "weights"] : names)];
  });
  const masked = rows.filter((r) => r.record.name !== r.leaf.name).length;
  return { goes: list(counts), masked: masked && (masked === 1 ? "one drug name" : `${masked} drug names`) };
}

const plainField = (name) => name.replace(/ pattern$/, "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();

export function reviewStep(app) {
  if (!app.vault) return [heading(WORDS.choose), button(WORDS.start, () => app.go("record"), "primary")];
  const { air, session } = app, pair = pairFor(app), blocked = Boolean(air) && !scansOk(air);
  const ready = ["approved", "checking", "sending"].includes(session?.status);
  const { main, message } = copyPart(app, { blocked, ready });
  return [stage(blocked ? "blocked" : app.fileTaken ? "filed" : ready ? "ready" : "choose", ready ? WORDS.ready : WORDS.choose,
    el("div", { className: "pages" }, pageSwitch(pair), pair.node), [message, partSwitches(app), air && !blocked && detailsOf(app)], main)];
}

/** One switch per part. Identity isn't on the list, because it never leaves. Any change makes an approval worthless. */
function partSwitches(app) {
  const last = app.chosen.size === 1, hint = el("p", { className: "hint", id: "share-hint", role: "status" }), going = app.sentOnce();
  const rows = partsOf(app.vault).map(({ id, label, names }) => {
    const on = app.chosen.has(id), held = on && last;
    const box = el("input", { type: "checkbox", role: "switch", id: `share-${id}`, "data-group": id, checked: on, disabled: going, onchange: () => {
      if (!held) return app.share(id, box.checked);
      box.checked = true;
      hint.textContent = WORDS.chooseOne;
    } });
    if (held) box.setAttribute("aria-describedby", "share-hint");
    return el("li", {}, el("label", { for: `share-${id}` }, el("span", {}, label, id === "other" && el("small", {}, names.join(", "))), box));
  });
  if (!app.chosen.size) hint.textContent = WORDS.chooseOne;
  return el("div", { className: "sharing" }, el("ul", { role: "list", "aria-label": "Parts of the copy" }, ...rows), hint);
}

function detailsOf(app) {
  const { air, vault, session } = app, { goes, masked } = whatGoes(air);
  const details = disclosure("Details",
    el("p", {}, `In the copy: ${goes}.`),
    el("p", {}, `Stays here: ${list([`${Object.keys(vault.identity).length} identity fields`, "exact dates", "lab and clinician names", masked].filter(Boolean))}.`),
    el("p", {}, `No match for ${air.scan.searched} known personal details. Other wording can slip through.`),
    el("p", {}, WORDS.who), el("p", {}, WORDS.marker),
    disclosure("Exact Data",
      el("p", { className: "hint" }, `What Send sends, ${formatBytes(session.size)}. Only the marker's value is hidden.`),
      el("pre", { tabIndex: 0, role: "region", "aria-label": "Exact data" }, prettyPacket(air.shown)),
      el("p", { className: "hint" }, "What Save File hands over."),
      el("pre", { tabIndex: 0, role: "region", "aria-label": "File text" }, new TextDecoder().decode(air.file.bytes))));
  details.open = app.detailsOpen;
  details.addEventListener("toggle", (e) => { if (e.target === details) app.detailsOpen = details.open; });
  return details;
}

/** What the main button does now, and what the patient has to know before pressing it. */
function copyPart(app, { blocked, ready }) {
  const { session, air } = app;
  const problem = (tone, text, ...kids) => { const box = notice(tone, text, ...kids); box.dataset.problem = ""; return box; };
  const recorded = () => button(WORDS.recorded, () => app.openSavedRun(), "link");
  const make = (text = WORDS.make, run = () => session.approve()) => mainButton({ action: "make-copy", text, run, busy: !run });
  const unbuilt = app.notBuilt && problem("wait", WORDS.notBuilt);
  if (!app.chosen.size) return { message: unbuilt, main: null };
  if (unbuilt && !air) return { message: unbuilt, main: make(WORDS.again, () => app.rebuild()) };
  if (!air) return { main: make(WORDS.make, null) }; // the copy is being built
  if (blocked) {
    const found = [...new Set([...air.scan.fields, ...air.file.scan.fields].filter((f) => f.matches).map((f) => plainField(f.field)))];
    return { message: notice("fail", WORDS.found(found.join(", ")), recorded()), main: mainButton({ action: "open-file", text: WORDS.openFile, run: () => app.chooseAnother() }) };
  }
  if (app.fileTaken) return { message: app.needsPassword() && recoveryOffer(app), main: mainButton({ action: "done", text: WORDS.done, run: () => app.done(), line: WORDS.account }) };
  if (session.status === "approved") return {
    message: session.error === "offline" && problem("wait", WORDS.offline, recorded()),
    main: mainButton({ action: "send", text: WORDS.send, label: WORDS.receiver, run: () => session.send(), line: [WORDS.receiverDoes, WORDS.keep],
      other: named("save-file", el("button", { type: "button", className: "primary", onclick: () => app.saveFile() }, ...twoLines(WORDS.saveFile, WORDS.saveFileFor))) }) };
  if (ready) return { main: mainButton({ action: "send", text: "Sending...", busy: true, line: [WORDS.receiverDoes, WORDS.keep] }) };
  if (session.status === "approving") return { main: make(WORDS.confirm, null) };
  if (!app.support.verify || session.error === "unsupported") return {
    message: problem("wait", app.wrongAddress ? WORDS.address : WORDS.approval.unsupported, app.wrongAddress && outside("Open the App at localhost", app.wrongAddress)),
    main: mainButton({ action: "recorded-run", text: WORDS.recorded, run: () => app.openSavedRun() }) };
  if (session.error === "setup") return { message: problem("info", WORDS.approval.setup), main: mainButton({ action: "set-up", text: "Set Up", run: () => app.setUpApproval() }) };
  if (session.error === "offline") return { message: problem("wait", WORDS.offline, recorded()), main: make() };
  if (session.error === "changed") return { message: problem("wait", WORDS.approval.changed), main: make(WORDS.make, () => app.tryAgain()) };
  if (session.error) return { message: problem("wait", WORDS.approval[session.error] ?? WORDS.approval.unverified, button("Set Up Again", () => app.setUpApproval(), "link")), main: make(WORDS.again) };
  return { message: unbuilt || (app.loose.length > 0 && !app.ending && notice("wait", WORDS.noAnswerToStop)), main: make() };
}
