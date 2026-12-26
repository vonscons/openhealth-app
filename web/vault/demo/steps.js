// The patient demo, step by step. Every step waits for what the app really shows, never only for a time.
// The app's own buttons tell the story. A caption only adds what they can't say.
import { INSTALLED } from "../config.js";
import sample from "../../../fixtures/OH-SUBJ-002.json";
import { openLast } from "./cards.js";
import { answerFileWindow, giveFile, settlePaper, showPaper } from "./paper.js";
import { closeProof, openProof, placesOf } from "./proof.js";
import saved from "./recorded-run.json";
import { canonicalBytes } from "../../../core/index.js";
import { SAY } from "./words.js";

const PARTS = ["Weight", "Ferritin", "Cholesterol", "Glucose"]; // one word from each part, to search for
const NAME = sample.identity.fullName.split(" ").at(-1), YEAR = sample.identity.dateOfBirth.slice(0, 4);
const find = (css) => [...document.querySelectorAll(css)].find((n) => n.checkVisibility()) ?? null;
const action = (name) => `main [data-action="${name}"]`;
const ready = (name) => { const node = find(action(name)); return node && !node.disabled && node.getAttribute("aria-disabled") !== "true" && !moving() ? node : null; };
const moving = () => document.getElementById("main").classList.contains("moving");
const wide = () => matchMedia("(min-width: 77.5rem)").matches; // both pages side by side
const called = (name) => [...document.querySelectorAll("main button")].find((b) => b.checkVisibility() && name.test(b.textContent)) ?? null;

const state = () => document.querySelector("main [data-state]")?.dataset.state;
const report = () => ["report", "saved-run"].includes(state());
const failed = () => state() === "failed";
const recording = () => called(/^open recorded run$/i);
const tryAgain = () => called(/^try again$/i);
const inCopy = (name) => () => [...document.querySelectorAll(".document.agents h3, .document.agents h4, .document.agents th")].find((n) => n.checkVisibility() && name.test(n.textContent)) ?? null;
const part = (name) => () => [...document.querySelectorAll("main [role=switch]")].find((n) => name.test(n.labels[0].textContent)) ?? null;

/** `begin()` takes the cover away. `sent()` gives the bytes that left the page. `chosen()`: the person used the switches, so their choice stays. In stage mode a person puts the finger on the real sensor, and may need a second try. */
export function patientSteps({ stage, sent, begin, chosen }) {
  const approve = (say) => (stage ? { say: SAY.touch, limit: INSTALLED ? 900_000 : 180_000 } : { say, limit: 20_000 });
  const checked = (reached, what, say) => ({ rest: 0, steps: () => [
    { ...approve(say), until: () => (reached() && !moving()) || (stage && tryAgain()), what, rest: 0 },
    { when: () => !reached(), rest: 0, steps: () => [{ press: tryAgain, rest: 0 }, checked(reached, what, say)] },
  ] });
  let reported = false;
  const search = (say, text, rest) => ({ say, type: { css: "#proof-search" }, text, rest });
  const count = (word) => placesOf(word, sent() ?? canonicalBytes(saved.packet)).length;
  const proof = () => [
    { say: sent() ? SAY.search : undefined, run: async () => openProof(sent()), rest: 900 },
    { rest: 0, steps: () => {
      const found = PARTS.findLast(count), left = sent() && PARTS.find((word) => !count(word)); // the copy decides, not the script
      return [found && search(undefined, found, 900), left && search(SAY.left.replace("Weight", left), left, 1200)].filter(Boolean);
    } },
    search(SAY.name, NAME, 1400),
    { when: () => !count(NAME), say: SAY.gone, point: { css: ".proof-count" }, for: 2500, rest: 300 },
  ];
  const close = { say: "", run: closeProof, rest: 500 };

  return [
    { until: () => ready("open-file"), what: "the first screen", rest: 0 },
    { run: begin, rest: 100 },
    { run: async () => answerFileWindow(), rest: 0 },
    { press: { css: action("open-file") }, rest: 0 },
    { say: SAY.paper, run: showPaper, rest: 2500 },
    { say: SAY.reads, run: async () => giveFile(), rest: 400 },
    { until: () => ready("lock"), what: "the values of the report", rest: 0 },
    { run: settlePaper, rest: 500 },
    { point: { css: ".read-line" }, optional: true, for: 1300, rest: 200 },
    { say: SAY.stake, point: { css: ".document .patient" }, for: 1800, rest: 400 },

    { say: "", press: { css: action("lock") }, rest: 0 },
    checked(() => ready("unlock"), "the summary to lock"),
    { say: SAY.locked, rest: 2800 },
    { say: stage && INSTALLED ? SAY.touch : SAY.check, press: { css: action("unlock") }, rest: 0 },
    checked(() => ready("make-copy"), "the summary to open", SAY.check),

    { say: "", rest: 500 },
    { again: true, when: () => !chosen(), say: SAY.choose, point: { css: ".sharing ul" }, for: 2000, rest: 200 },
    { when: () => !chosen(), scroll: inCopy(/^Weight/), optional: true, rest: 0 }, // what leaves is in view when it goes
    { when: () => !chosen(), say: SAY.weight, flip: part(/weight/i), to: false, optional: true, rest: 1500 },
    { when: () => !chosen(), scroll: inCopy(/^Other Labs/), optional: true, rest: 200 },
    { when: () => !chosen(), say: SAY.labs, flip: part(/other labs/i), to: false, optional: true, rest: 1600 },
    { until: () => ready("make-copy") || ready("send"), what: "the copy", rest: 0 }, // a click that changed nothing leaves a finished copy as it is
    { say: SAY.noName, point: { css: ".document.agents .patient" }, for: 2600, rest: 300 },
    { when: wide, say: SAY.noDates, point: { css: ".document.agents thead" }, for: 1600, rest: 300 }, // on a phone they are under the fold

    { when: () => !ready("send"), say: "", press: { css: action("make-copy") }, rest: 0 },
    checked(() => ready("send") || recording(), "the copy", ""),
    { when: () => ready("send"), rest: 0, steps: () => [
      { say: SAY.notSent, point: { css: "#session p" }, for: 1900, rest: 400 },
      { say: SAY.send, press: { css: action("send") }, rest: 0 },
      { until: () => sent() || recording(), limit: 20_000, what: "the copy to go out", rest: 0 },
    ] },

    { rest: 0, steps: () => (sent() ? [
      { until: () => (state() === "waiting" || report() || failed()) && !moving(), what: "the agent", rest: 900 }, // the copy arrives there, then it is searched
      ...proof(),
      { when: () => state() === "waiting", ...search(SAY.year, YEAR, 1300) }, // the wait goes on, so one more word
      close,
      { when: () => state() === "waiting", rest: 0, steps: () => [{ say: SAY.waits, rest: 3600 }, { until: () => report() || failed() || recording(), limit: 60_000, what: "the report", rest: 0 }] },
      { rest: 0, run: async () => { reported = state() === "report"; } },
      { when: () => !report(), rest: 0, steps: () => fromRecording },
      { until: () => report() && !moving(), what: "the report", rest: 300 },
      { rest: 0, steps: () => (reported ? reading : [look]) }, // a recorded report wasn't written from this copy
      ...lockAgain,
    ] : [{ say: SAY.away, rest: 1500 }, ...proof(), close, ...fromRecording, look]) },
    { say: "", run: () => openLast({ sent: sent(), reported }), rest: 0 },
  ];
}

const look = { point: { css: ".findings li" }, for: 1900, rest: 400 };
const reading = [
  { say: SAY.report, ...look },
  { say: SAY.payoff, rest: 3400 },
];
const fromRecording = [
  { say: SAY.recorded, press: recording, rest: 0 },
  { until: () => report() && !moving(), what: "the recorded run", rest: 900 },
];
const lockAgain = [
  { when: () => state() === "saved-run", rest: 0, steps: () => [{ say: "", press: { css: action("close-saved-run") }, rest: 0 }, { until: () => !moving() && state() !== "saved-run", what: "the way back", rest: 600 }] },
  { when: () => !report(), rest: 0, steps: () => [ // still no report: stop the agent first
    { press: { css: action("stop") }, rest: 0 },
    { until: () => find("dialog [data-action=confirm]") || ready("done"), what: "the end of the access", rest: 600 },
    { press: { css: "dialog [data-action=confirm]" }, optional: true, rest: 0 },
    { until: () => ready("done"), what: "the end of the access", rest: 900 },
  ] },
  { say: "", press: { css: action("done") }, rest: 0 }, // locks the summary again and ends the access
  { until: () => ready("unlock"), what: "the summary to lock again", rest: 0 },
  { say: SAY.again, rest: 2800 },
];
