// Step 4: what was stopped, and what can't be undone.
import { formatBytes, formatDateTime, sentWords } from "./airlock-view.js";
import { downloadReceipt } from "./downloads.js";
import { FADE_OUT, MOTION, play } from "./motion.js";
import { recoveryOffer } from "./step-record.js";
import { pairFor } from "./step-review.js";
import { button, disclosure, el, facts, heading, mainButton, named, notice, stage } from "./ui.js";
import { WORDS } from "./words.js";

export function finishStep(app) {
  const { session } = app;
  if (!session?.stopRequested) return [heading(WORDS.stopped), el("p", { className: "lead" }, "Nothing to stop."), button(WORDS.start, () => app.go("record"), "primary")];
  const page = pairFor(app).agents.node, confirmed = session.status === "stopped";
  page.classList.toggle("pale", confirmed);
  if (session.status === "stopping") return [stage("stopping", "Stopping...", page, [], mainButton({ action: "done", text: WORDS.done, busy: true }))];
  const done = (rest) => named("done", button(WORDS.done, () => app.done(), rest));
  return [stage(confirmed ? "stopped" : "unconfirmed", confirmed ? WORDS.stopped : WORDS.unconfirmed, page, [
    !confirmed && notice("wait", WORDS.noAnswerToStop),
    recoveryOffer(app),
    !confirmed && el("div", { className: "links" }, done("link")),
    disclosure("Details",
      facts([
        ["Sent", session.sentAt ? formatBytes(session.size) : `Not confirmed. ${sentWords(session.size, false)}.`],
        session.sentAt ? ["Sent at", formatDateTime(session.sentAt)] : ["Send started", formatDateTime(session.startedAt)],
        confirmed && ["Stopped at", formatDateTime(session.stoppedAt)],
        app.earlier && ["Sent earlier", `${app.earlier.allConfirmed ? "" : "Up to "}${app.earlier.count} ${app.earlier.count === 1 ? "copy" : "copies"}, last at ${formatDateTime(app.earlier.at)}`],
        ["Copy fingerprint", session.packetHash, true],
      ]), named("receipt", button("Download Receipt", () => downloadReceipt(app), "link"))),
  ], confirmed ? mainButton({ action: "done", text: WORDS.done, run: () => app.done(), line: WORDS.agentKeeps }) : mainButton({ action: "stop", text: WORDS.again, run: () => session.stop() }))];
}

/** The copy stays as it is and turns pale. Squares would say that the agent lost it. */
export async function turnPale({ pair }) {
  const { node } = pair.agents, before = node.cloneNode(true);
  before.className = "document agents over";
  before.setAttribute("aria-hidden", "true");
  before.inert = true;
  node.append(before);
  const settle = await play([{ node: before, frames: FADE_OUT, ms: MOTION.pale, calm: FADE_OUT }]);
  before.remove();
  settle();
}
