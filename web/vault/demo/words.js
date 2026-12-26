// Every word the demo adds, in one place. The app's own words stay in ../words.js.

import { INSTALLED } from "../config.js";
import { SENSOR } from "../words.js";

const CHECK = SENSOR ?? (INSTALLED && navigator.maxTouchPoints > 1 ? null : "Touch ID"); // null: a tablet or another phone, where a page can't know
export const BRAND = "OpenHealth";
export const COVER = {
  why: "An AI agent can read your lab results and write a report for you.",
  promise: "You choose which health data an AI agent gets.", // the project's tagline, word for word
  foot: "Invented patient. This demo presses the buttons of the real app. About 90 seconds.", // the number comes from the measured run
  standIn: `${CHECK ?? "The device check"} is not used in this run. Each check is marked "Demo approval".`, // only from the home screen
};
export const SAY = {
  paper: "A lab report, as a PDF", reads: "Your browser reads it",
  stake: "Your summary has your name", locked: "Your device keeps it locked", check: "Here your device would check you", touch: CHECK ?? "Confirm on this device",
  choose: "You choose each part", weight: "You leave out your weight", labs: "You leave out the other labs",
  noName: "Your name is not in the copy", noDates: "Dates become day numbers", notSent: "Nothing is sent yet",
  send: "You press Send", search: "This copy was sent",
  left: "Weight is not in it", // a result: it plays only when the count is 0, as the step already checks
  name: "The app searches for your family name", gone: "It is not in the copy", year: "The app searches for your birth year",
  waits: "The report is not here yet", away: "The agent is not available", recorded: "This report was recorded earlier",
  report: "Your report is here", yours: "Your choice. Resume when you are ready",
  payoff: "Written from the parts you chose", again: "Your summary is locked again",
  taken: "This is still the demo. The patient is invented.",
};
/** From the home screen: the sheet for a device check that the browser refused or the person cancelled. */
export const ASK = {
  title: { plain: "Lock Your Summary", locked: "Open Your Summary", choose: "Approve This Copy", other: "Confirm It's You" },
  use: `Use ${CHECK ?? "This Device"}`, no: "Not confirmed. Nothing was sent.", fresh: "Make a New Passkey", without: `Play Without ${CHECK ?? "This Check"}`,
};
export const PROOF = { live: "What Was Sent", recorded: "What Was Sent, Recorded Run", matches: (n) => `${n} ${n === 1 ? "match" : "matches"}` };
export const LAST = {
  // The first line says what happened in this run. The second line is the promise in short, true in every run, so both keys hold the same words.
  did: { live: "You have your report.", recorded: "This report was recorded earlier.", none: "No report came today." },
  never: "You choose what the agent gets.", neverSent: "You choose what the agent gets.",
  got: "The agent got", kept: "It did not get", who: ["Name", "Date of birth"], entries: (n, all) => `${n} of ${all} items`,
  checked: (n) => `The app searched this copy for your personal details. Found: ${n}.`,
  search: "Search It Yourself", open: "Open the App",
  // Both feet carry the limit. The recorded one did not have it before.
  foot: "Invented patient. The agent can keep the copy it got. Lab values alone can sometimes identify a person.",
  recordedOn: (date) => `Invented patient. Recorded ${date}. Nothing was sent today. Lab values alone can sometimes identify a person.`,
};
