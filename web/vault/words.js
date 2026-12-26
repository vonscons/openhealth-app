// The words a person reads about the summary, the copy and who gets it.
import { HOSTED, ONLINE_MODEL } from "./agent.js";
import { INSTALLED, SLOW_AFTER_S } from "./config.js";

/** The one place for the name of the agent OpenHealth provides. It never says "AI": without a model, fixed rules write the report. The checks read it from here, and compare the texts in docs/ with it. */
export const AGENT = "Report Agent";
/** What it does, in one line, where its name first appears. */
export const AGENT_DOES = `Our ${AGENT} reads your copy and writes a short report.`;

/** What an iPhone calls its own check, for the app on its home screen. Those with a home button, up to 736 points high, have a fingerprint sensor. Elsewhere this is null. */
export const SENSOR = !INSTALLED || !/iPhone/.test(navigator.userAgent) ? null : Math.max(screen.width, screen.height) > 736 ? "Face ID" : "Touch ID";

export const WORDS = {
  start: "Your Summary", choose: "Copy for AI", ready: "Copy Ready", waiting: "Waiting for Report", report: "Your Report", stopped: "Stopped",
  noReport: "No Report", unconfirmed: "Stop Not Confirmed",
  openFile: "Open File", openPdf: "Open PDF", openLocked: "Open Locked File", lock: "Lock", unlock: "Unlock", make: "Make Copy", send: "Send", receiver: AGENT, receiverDoes: AGENT_DOES, saveFile: "Save File", saveFileFor: "For your own AI",
  saveReport: "Save Report", stop: "Stop", done: "Done", again: "Try Again", recorded: "Open Recorded Run", closeRecorded: "Close Recorded Run",
  confirm: "Confirm on This Device...",

  readingFile: "Reading...",
  read: (values, lines) => `${values} ${values === 1 ? "value" : "values"} read.${lines ? ` ${lines} ${lines === 1 ? "line" : "lines"} not read.` : ""}`,
  unread: ({ page, text }) => `Page ${page}: ${text.replace(/\s+/g, " ")}`,
  original: "The file you opened is still where it was, unlocked.",
  keep: "Anyone who gets this copy can keep it.",
  account: "Your AI account can show who you are.",
  agentKeeps: `The ${AGENT} can keep the copy it got.`,

  yours: "Your Summary", yoursHead: "Health Summary", copy: "Copy for AI",
  parts: { other: "Everything Else" },
  chooseOne: "Choose at least one part.", on: "Part added to the copy.", off: "Part left out of the copy.",

  // Errors: what happened, and what to do. At most ten words.
  approval: {
    cancelled: "Not confirmed. Try again.", unverified: "That check failed. Try again.", changed: "The copy changed. Make it again.",
    unsupported: SENSOR ? `Turn on ${SENSOR} or set a passcode.` : "Turn on Touch ID, Face ID or a device password.", setup: `Set up ${SENSOR ?? "Touch ID or Face ID"} first.`,
  },
  address: "Confirming needs the address localhost. Open the app there.",
  notBuilt: "The copy couldn't be made. Try again.",
  found: (what) => `Personal details found: ${what}. Open another file.`,
  offline: `The ${AGENT} isn't answering. Nothing was sent. Try again.`,
  // While the report is being written. Nobody knows how far it is, so nothing here counts.
  onItsWay: "Your copy is on its way.", reading: "Reading your copy.", comesBack: "Your report comes back here.", usually: `Usually under ${SLOW_AFTER_S} seconds.`,
  slow: "This takes longer than usual. Wait or stop.",
  failed: {
    invalid: "The report failed our checks. Try again.", repeat: "The copy arrived twice, so no report came. Try again.",
    other: `The ${AGENT} didn't finish. It can keep the copy.`,
  },
  noAnswerToStop: `The ${AGENT} didn't answer. It may still have access.`,
  stopTitle: "Stop Now?", stopText: "You won't get the report.",

  // under Details
  who: `The ${AGENT} is our sample. It runs on ${HOSTED ? "our server on the internet" : "this computer"}. ${ONLINE_MODEL ? "It passes first and last values of up to six tests to an online model." : "Fixed rules write the report."}`,
  marker: "A sent copy also holds the share code and a secret marker that can show a leak. A file holds neither.",
  sawOption: `What the ${AGENT} saw`,
  noModel: ONLINE_MODEL ? "The online model gave no usable answer. Fixed rules wrote this." : "Fixed rules wrote this.",
  mayHaveReached: (size) => `Up to ${size} may have reached the ${AGENT}`,
};
