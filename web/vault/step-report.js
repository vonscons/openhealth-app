// Step 3: the agent reads the copy, then the findings. A report reaches this file only after it passed validation.
import { authorLine, changeOf, dateOf, formatBytes, formatDate, formatDateTime, restoreDates, sourcesOf } from "./airlock-view.js";
import { SLOW_AFTER_S } from "./config.js";
import { downloadReport } from "./downloads.js";
import { EASE, FADE_IN, MOTION, play } from "./motion.js";
import { recoveryOffer } from "./step-record.js";
import { pairFor } from "./step-review.js";
import { announce, button, disclosure, el, facts, heading, icon, mainButton, named, notice, stage } from "./ui.js";
import { WORDS } from "./words.js";

export function reportStep(app) {
  if (app.savedRun) return findingsView(app, app.savedRun);
  const { session } = app;
  if (!session || !app.sentOnce()) return [heading(WORDS.report), el("p", { className: "lead" }, "No report yet."), button(WORDS.choose, () => app.go("review"), "primary")];
  if (session.report) return findingsView(app, { report: session.report, rows: app.air.rows, dayZero: app.air.dayZero, handle: app.vault.handle, packetHash: session.packetHash });
  if (session.stopRequested) return [heading(WORDS.noReport), button(WORDS.stopped, () => app.go("finish"), "primary")];
  return session.status === "failed" ? failedView(app) : waitView(app);
}
const savedRun = (app) => button(WORDS.recorded, () => app.openSavedRun(), "link");
const sheet = (list, ...rest) => el("div", { className: "report" }, el("div", { className: "report-head", "aria-hidden": "true" }, ...["Test", "Before", "After", "Change", ""].map((t) => el("span", {}, t))), list, ...rest);

/**
 * Two places, as on the screen before: the agent on the right, with the real copy it got, and on the left the sheet the report comes back to.
 * The light over the copy says that somebody is reading. It goes round and round, so nobody takes it for progress. It starts only once the whole copy is out.
 */
function waitView(app) {
  const slow = el("div");
  const tick = () => {
    if (Date.now() - app.session.startedAt < SLOW_AFTER_S * 1000 || slow.childElementCount) return;
    slow.append(notice("wait", WORDS.slow, savedRun(app)));
    announce(WORDS.slow);
  };
  tick();
  app.onLeave(setInterval(tick, 500));
  const line = () => el("li", {}, el("div", { className: "finding-row" }, ...["", "", "", ""].map(() => el("span", { className: "bar" }))));
  const reading = Boolean(app.session.sentAt), copy = pairFor(app).agents.node;
  const agent = el("section", { className: "agent", "aria-label": WORDS.receiver },
    el("div", { className: "agent-head" }, el("h2", {}, WORDS.receiver), el("p", {}, reading ? WORDS.reading : WORDS.onItsWay)),
    el("div", { className: "desk", inert: true }, copy, reading && el("span", { className: "light" })));
  const back = el("div", { className: "report" }, el("p", { className: "comes-back" }, WORDS.comesBack, " ", el("small", {}, WORDS.usually)),
    el("ul", { className: "findings", "aria-hidden": "true" }, ...Array.from({ length: 6 }, line)));
  return [stage("waiting", WORDS.waiting, el("div", { className: "handover" }, back, agent), [slow], mainButton({ action: "stop", text: WORDS.stop, run: () => app.stop() }))];
}

function failedView(app) {
  const text = WORDS.failed[app.session.error] ?? WORDS.failed.other;
  return [stage("failed", WORDS.noReport, sheet(el("p", { className: "report-empty" }, "Nothing to show.")),
    [notice("fail", text, savedRun(app)), el("div", { className: "links" }, named("stop", button(WORDS.stop, () => app.stop(), "link")))],
    mainButton({ action: "try-again", text: WORDS.again, run: () => app.tryAgain() }))];
}

function findingsView(app, run) {
  const { report } = run, { session } = app, live = !run.recordedAt;
  const items = el("ul", { className: "findings", role: "list" });
  const draw = () => items.replaceChildren(...report.findings.map((f, i) => findingRow(app, run, f, i)));
  draw();
  const option = (value, text) => el("label", {}, el("input", { type: "radio", name: "dates", value, checked: app.dates === value, onchange: () => { app.dates = value; draw(); } }), el("span", {}, text));
  const details = disclosure("Details",
    el("fieldset", { className: "switch" }, el("legend", { className: "hidden" }, "Dates"), option("real", "Real dates"), option("agent", WORDS.sawOption)),
    el("p", { className: "hint" }, "Real dates are added on this device."),
    live && facts([["Sent", session.sentAt ? formatBytes(session.size) : "Not confirmed"], ["Packet fingerprint", run.packetHash, true]]));
  const save = named("save-report", button(WORDS.saveReport, () => downloadReport(run, () => { if (live && app.session === session) app.reportDownloaded = true; }), "link"));
  return [stage(live ? "report" : "saved-run", WORDS.report, sheet(items, el("p", { className: "closing" }, "Your doctor can tell you what this means.")), [
    !live && notice("wait", `Recorded ${formatDateTime(run.recordedAt)}. Not live.`),
    el("p", { className: "author" }, ...authorOf(run)),
    el("div", { className: "links" }, save, live && session.isOpen() && named("stop", button(WORDS.stop, () => app.stop(), "link"))), live && app.needsPassword() && recoveryOffer(app), details,
  ], live ? mainButton({ action: "done", text: WORDS.done, run: () => app.done() }) : mainButton({ action: "close-saved-run", text: WORDS.closeRecorded, run: () => app.closeSavedRun() }))];
}

/** A model's name has hyphens, and must not break at one. The full stop stays with it. */
function authorOf(run) {
  const line = authorLine(run), name = `${run.report.model}.`, at = line.lastIndexOf(name);
  return at < 0 ? [line] : [line.slice(0, at), el("span", { className: "whole" }, name)];
}

/** The whole row opens. Inside is the agent's own sentence, and the entries it is about. */
function findingRow(app, run, finding, i) {
  const real = app.dates === "real", sources = sourcesOf(finding, run.rows).toSorted((a, b) => a.leaf.day - b.leaf.day), change = changeOf(sources);
  const names = [...new Set(sources.map((s) => s.leaf.name))].join(", "), value = (s) => `${s.leaf.value}`, { unit } = sources[0].leaf;
  const said = (word, text) => el("span", {}, el("span", { className: "hidden" }, word), text);
  const body = el("div", { className: "finding-body", id: `finding-${i}`, hidden: true },
    el("p", { className: "finding-text" }, real ? restoreDates(finding.text, run.dayZero) : finding.text), ...sources.map((s) => sourceRecord(s, real, run)));
  const show = (open) => { body.hidden = !open; row.setAttribute("aria-expanded", String(open)); };
  const row = el("button", { type: "button", className: "finding-row", "aria-expanded": "false", "aria-controls": body.id, onclick: () => show(body.hidden) },
    el("strong", {}, names),
    ...(change === null ? [el("span", { className: "wide" }, sources.length === 1 ? `${value(sources[0])} ${unit}`.trim() : "")]
      : [said(", before ", value(sources[0])), el("span", {}, el("span", { className: "hidden" }, ", after "), value(sources.at(-1)), " ", el("small", {}, unit)), said(", ", change)]),
    icon("open"));
  return el("li", { className: "finding", onkeydown: (e) => { if (e.key === "Escape" && !body.hidden) { show(false); row.focus(); } } }, row, body);
}

function sourceRecord({ record, leaf }, real, run) {
  return el("div", { className: "source-record" },
    el("p", { className: "source-value" }, `${leaf.value} ${leaf.unit}`.trim()),
    el("p", {}, real ? formatDate(dateOf(run.dayZero, leaf.day)) : `day ${leaf.day}`),
    el("p", {}, real ? record.organization : "Lab name: not sent"),
    el("p", { className: "mono" }, `${leaf.name}, entry ${leaf.id}`));
}

const wide = () => matchMedia("(min-width: 77.5rem)").matches;
/** The copy has left to the right, and the agent comes in from there with it. The lines of the report come up meanwhile. They are there from the first frame, so the sheet is never blank. */
export async function rise() {
  const lines = [...document.querySelectorAll(".report .findings > li")];
  const agent = document.querySelector(".agent");
  (await play([
    ...lines.map((node, i) => ({ node, frames: [{ transform: "translateY(0.75rem)" }, { transform: "none" }], ms: MOTION.rise * 0.6, delay: i * MOTION.rise * 0.08 })),
    ...(agent ? [{ node: agent, frames: [{ transform: "translateX(6rem)", opacity: 0 }, { transform: "none", opacity: 1 }], ms: MOTION.rise, calm: FADE_IN }] : [])]))();
}
/** The report comes back from where the agent stood: the right, or on a phone from below its card. */
export async function comeBack() {
  const node = document.querySelector(".stage > .report");
  if (node) (await play([{ node, frames: [{ transform: wide() ? "translateX(29.75rem)" : "translateY(5rem)", opacity: 0 }, { transform: "none", opacity: 1 }], ms: MOTION.back, ease: EASE.land, calm: FADE_IN }]))();
}
