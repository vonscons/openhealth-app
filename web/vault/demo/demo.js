// The demo page: the real app, played by a script. The app loads only after the stand-ins are proven to be in place.
import "../../player/player.css";
import "./demo.css";
import { createPlayer } from "../../player/player.js";
import appPage from "../index.html";
import * as motion from "../motion.js";
import { useRun } from "../saved-run.js";
import { startEmpty } from "../step-record.js";
import { openCover } from "./cards.js";
import { recordOf, removePaper } from "./paper.js";
import { putStandInsInPlace } from "./stand-ins.js";
import recorded from "./recorded-run.json";
import { patientSteps } from "./steps.js";
import { SAY } from "./words.js";

const PACE = 1.6, PLAY = "#play";
const stage = new URLSearchParams(location.search).has("stage"), again = location.hash === PLAY;
if (again) history.replaceState(null, "", location.pathname + location.search);

/** The header and the frame come from the app's own page, as it was at build time. So there is no second copy to keep up to date. */
function useAppFrame() {
  const policy = window.trustedTypes?.createPolicy("openhealth-demo", { createHTML: () => appPage }); // only ever this one text
  const page = new DOMParser().parseFromString(policy ? policy.createHTML("") : appPage, "text/html");
  document.body.replaceChildren(...[...page.body.childNodes].map((node) => document.adoptNode(node)));
}

let standIns = null;
try { standIns = putStandInsInPlace({ stage }); }
catch (error) {
  console.error(error);
  const title = document.createElement("h1"), words = document.createElement("p");
  title.textContent = "The Demo Can't Run Here";
  words.textContent = `${error.message}. It stopped before the app was loaded.`;
  document.getElementById("main").replaceChildren(title, words);
}
if (standIns) {
  useAppFrame();
  motion.setPace?.(PACE);
  useRun(recorded, recordOf);
  startEmpty();
  await import("../app.js");
  const turn = again ? null : openCover(); // before the player, so it hears a click first. Play Again goes straight into the first scene
  createPlayer({
    steps: patientSteps({ stage, sent: standIns.sent, begin: () => turn?.() }), autoplay: again, takenWords: SAY.taken,
    onChange(state) { if (["taken", "failed"].includes(state)) removePaper(); },
    // A fresh page is the only state that is surely clean.
    restart() { history.replaceState(null, "", location.pathname + location.search + PLAY); location.reload(); },
  });
}
