// The page: holds the state, moves between the four steps and keeps the bar at the top truthful.
import * as agent from "./agent.js";
import { firstChosen, formatTime, prepareAirlock } from "./airlock-view.js";
import { COPY_FILE } from "./copy-file.js";
import { approvePacket, createDeviceKey, deviceSupport } from "./device.js";
import { admitRecord, clearSessionMark, heldElsewhere, holdSession, loadDeviceKey, loadSealed, markSession, readSessionMark, saveDeviceKey } from "./files.js";
import { loadSavedRun } from "./saved-run.js";
import { addEarlier, createSession } from "./session.js";
import { finishStep, turnPale } from "./step-finish.js";
import { firstChoice, recordStep, reloadNotice } from "./step-record.js";
import { comeBack, reportStep, rise } from "./step-report.js";
import { squaresFrom } from "./document.js";
import { glide, reviewStep, sendAway, turnGroup } from "./step-review.js";
import { announce, confirmDialog, el, focusMain, handOver, icon, onMain } from "./ui.js";
import { WORDS } from "./words.js";

const STEPS = { record: recordStep, review: reviewStep, report: reportStep, finish: finishStep };
const $ = (id) => document.getElementById(id);
/** Step 1 then warns that an earlier session may still be open. */
const leftOver = () => ({ state: "unconfirmed", startedOver: true, mark: { state: "none", id: null } });

const app = {
  step: "record", choice: null, fileError: null, reload: null,
  vault: null, air: null, sealed: null, stored: false,
  session: null, followed: false, earlier: null, loose: [], detailsOpen: false, moreOpen: false, chosen: new Set(), turn: 0, fileTaken: false, building: null, notBuilt: false, ending: 0, newKey: false,
  savedRun: null, dates: "real", reportDownloaded: false,
  support: { verify: false, prf: false }, wrongAddress: null, recovery: null, recoveryFile: null, lockedHandle: null, byDevice: false,
  page: null, pair: null, leaving: false, settle: null, lifting: false, locking: false, fileSaved: false, passwordSaved: false,
  timers: [],
  onLeave(timer) { app.timers.push(timer); },
  /** True once this session has started to send. From then on steps 1 and 2 are read-only. */
  sentOnce: () => app.session?.startedAt != null,

  /** `from` is the page the patient looked at, so it can move on from where it stands. */
  redraw: () => draw({ focus: null }),

  go(step, { push = true, from = null } = {}) {
    if (step !== "report") app.savedRun = null;
    if (app.sentOnce() && ["record", "review"].includes(step)) { // what was sent can't be changed any more: only Done leads on
      step = app.session.stopRequested ? "finish" : "report";
      push = true;
    }
    if (step !== "review" && ["approving", "approved", "checking"].includes(app.session?.status)) { // an approval never outlives its screen
      app.session.abandon();
      newSession();
    }
    app.settle?.();
    app.settle = null;
    const at = from?.node.getBoundingClientRect();
    app.moreOpen = false;
    app.step = step;
    if (push && history.state?.step !== step) history.pushState({ step }, "");
    draw({ focus: "h1" });
    scrollTo(0, 0);
    if (at && step === "review" && app.pair) glide(app.pair, at);
  },

  /** `quiet` keeps the focus: the page the patient looks at stays, only its state changed. */
  choose(choice, fileError = null, { quiet = false } = {}) {
    if (choice?.file !== app.recoveryFile) app.recovery = null; // it opens only the record it was made for, and can be saved later there
    app.choice = choice;
    app.fileError = fileError;
    draw({ focus: fileError ? "[data-notice=fail]" : quiet ? null : "h1" });
  },
  /** A file picked while a record is open takes its place. */
  async replaceWith(choice, fileError) {
    if (app.vault) {
      if (fileError) { app.fileError = fileError; return draw({ focus: "[data-notice=fail]" }); }
      if (!await mayLeave()) return;
      forgetRecord();
    }
    app.choose(choice, fileError);
    app.endLeftOver();
  },
  async chooseAnother() {
    if (!await mayLeave()) return;
    forgetRecord();
    app.choose(null);
    app.go("record");
    app.endLeftOver();
  },
  /** `recovery` is the password the app just made. It stays in memory until the patient saves it or goes on without it. */
  unlocked({ vault, air, sealed, stored, byDevice = false, recovery = app.recovery, lifting = false, fileSaved = false }) {
    Object.assign(app, { vault, air, sealed, stored, byDevice, recovery, lifting, fileSaved, newKey: false, passwordSaved: app.passwordSaved && recovery === app.recovery, choice: null, fileError: null, reload: app.loose.length ? app.reload : null, reportDownloaded: false });
    app.chosen = new Set(firstChosen(vault));
    newSession();
    mark();
    draw({ focus: null }); // the document stays where it is
  },

  /** The patient's choice for one part. The copy is built anew, so the old session and its approval are thrown away before anything else happens. */
  async share(id, on) {
    if (app.sentOnce()) return;
    const next = new Set(app.chosen);
    if (on) next.add(id); else next.delete(id);
    if (!next.size) return;
    const { vault } = app, turn = ++app.turn;
    const good = app.building?.vault === vault ? app.building : { vault, chosen: app.chosen, air: app.air }; // the last choice with a finished copy
    app.building = good;
    app.session?.abandon();
    Object.assign(app, { chosen: next, session: null, air: null, fileTaken: false, notBuilt: false });
    app.redraw();
    const air = await prepareAirlock(vault, [...next]).catch(() => null);
    if (turn !== app.turn || vault !== app.vault) return; // another choice came after this one
    app.building = null;
    if (!air) { // the last choice comes back, and nothing is lost
      Object.assign(app, { chosen: good.chosen, air: good.air });
      return app.unbuilt();
    }
    app.air = air;
    newSession();
    mark();
    if (app.step !== "review") return;
    app.redraw();
    turnGroup(app.pair);
    announce(on ? WORDS.on : WORDS.off);
  },

  /** Straight from the click. The approval stays good for this one screen, so a closed share sheet changes nothing. */
  async saveFile() {
    const { session } = app, bytes = session?.file();
    if (!bytes || !await handOver(COPY_FILE.name, bytes, COPY_FILE.type) || session !== app.session || session.status !== "approved") return;
    app.fileTaken = true;
    draw({ focus: "h1" });
  },

  /** Makes the approval key. It approves nothing: the patient presses Make Copy again. */
  async setUpApproval() {
    const { session } = app;
    if (session.settingUp) return;
    session.settingUp = true;
    let error = null;
    try { saveDeviceKey((await createDeviceKey()).key); app.newKey = true; } catch (e) { error = e.code ?? "unverified"; }
    session.settingUp = false;
    if (session !== app.session || session.status !== "ready") return;
    session.error = error;
    if (app.step === "review") draw({ focus: error ? "[data-problem]" : "main-button" });
  },

  /** Ends the failed session and goes back to the choice, with a new copy. */
  async tryAgain() {
    const old = app.session;
    if (old.replaced) return;
    old.replaced = true; // its late changes no longer reach the screen
    await old.stop();
    if (app.session !== old) { // another record was opened meanwhile
      if (old.status === "unconfirmed" && !app.loose.includes(old.id)) { app.loose.push(old.id); mark(); }
      return;
    }
    const air = await prepareAirlock(app.vault, [...app.chosen]).catch(() => null);
    if (app.session !== old) return;
    remember(old);
    app.air = air;
    if (app.loose.length) app.reload = leftOver();
    newSession();
    app.notBuilt = !air;
    app.go("review");
  },
  /** Builds the copy for the present choice once more, after that failed. */
  async rebuild() {
    const { vault } = app, turn = ++app.turn;
    Object.assign(app, { building: null, notBuilt: false });
    app.redraw();
    const air = await prepareAirlock(vault, [...app.chosen]).catch(() => null);
    if (turn !== app.turn || vault !== app.vault) return;
    app.air = air;
    if (!air) return app.unbuilt();
    newSession();
    mark();
    if (app.step === "review") draw({ focus: "main-button" });
  },
  unbuilt() {
    newSession();
    app.notBuilt = true;
    mark();
    if (app.step === "review") draw({ focus: "[data-problem]" });
  },

  /** Ends everything about this copy and locks the summary again. The squares land on the summary, never on a copy. */
  async done() {
    if (app.locking) return;
    if (!await mayLeave()) return;
    const { vault, sealed, stored } = app;
    app.session?.abandon();
    if (app.session) remember(app.session);
    Object.assign(app, { session: null, locking: true });
    const ending = endLoose(); // access ends now, not after the motion
    if (stored) {
      app.go("record");
      try { await app.page.cover(squaresFrom(sealed)); } catch { /* the motion failed, but the record is locked all the same */ }
    }
    app.locking = false;
    if (app.vault !== vault) return;
    forgetRecord();
    app.choose(await firstChoice(), null, { quiet: true });
    if (!stored) app.go("record");
    await ending;
    app.endLeftOver();
  },
  /** Done must not hide that the agent may still have access: step 1 tries again and says how it went. */
  endLeftOver() {
    if (!app.loose.length) return;
    app.reload = leftOver();
    if (app.step === "record") return app.endOldSession({ focus: null });
    if (app.step === "review") app.redraw(); // the patient has moved on already
  },

  async openSavedRun() {
    try { app.savedRun = await loadSavedRun(); } catch { return announce("The recorded run can't be opened."); }
    app.go("report");
  },
  closeSavedRun() {
    app.savedRun = null;
    app.go(app.sentOnce() ? "report" : app.vault ? "review" : "record");
  },

  async endOldSession({ focus = "[data-notice]" } = {}) {
    app.reload = { ...app.reload, state: "ending" };
    draw({ focus });
    await endLoose();
    if (!app.reload) return;
    app.reload = { ...app.reload, state: app.loose.length ? "unconfirmed" : app.reload.startedOver ? "ended" : "closed" };
    if (app.step !== "record") return;
    if (!document.activeElement?.closest("form")) draw({ focus });
    else document.querySelector("main [data-notice]")?.replaceWith(reloadNotice(app));
  },
};

/** Whether the new password may be the only way left into the record: the patient needed a new passkey, or the browser can't keep the record. */
app.needsPassword = () => Boolean(app.vault && app.recovery && !app.passwordSaved && (!app.stored || !app.byDevice || app.newKey));
/** Asks before the only copy of a record, or the only password for it, is lost. */
async function mayLeave() {
  const missing = !app.vault ? [] : [!app.stored && !app.fileSaved && "locked file", app.needsPassword() && "recovery password"].filter(Boolean);
  return !missing.length || confirmDialog({
    title: "Leave Without the File?", text: `You could lose this record. Not downloaded: ${missing.join(" and ")}.`,
    safe: "Keep Record", action: "Leave",
  });
}

/** Lets go of the record, the packet and the canary. The sealed copy stays in the browser. */
function forgetRecord() {
  app.session?.abandon();
  if (app.session) remember(app.session);
  Object.assign(app, { vault: null, air: null, sealed: null, session: null, page: null, pair: null, recovery: null, lockedHandle: null, detailsOpen: false, moreOpen: false, chosen: new Set(), turn: app.turn + 1, fileTaken: false, building: null, savedRun: null });
  mark();
}

/** Keeps the facts of a session that is over: what went out, and whether the agent confirmed the end. */
function remember(session) {
  app.earlier = addEarlier(app.earlier, session);
  if (session.isOpen() || ["stopping", "unconfirmed"].includes(session.status)) app.loose.push(session.id);
}
async function endLoose() {
  app.ending++;
  for (const id of [...app.loose]) {
    try { await agent.revoke(id); app.loose = app.loose.filter((other) => other !== id); } catch { /* it stays on the list */ }
  }
  app.ending--;
  mark();
  drawBars();
}

function mark() {
  const { session, reload, earlier, loose } = app;
  const kept = { earlier, loose };
  if (!session) {
    if (reload) return markSession({ ...reload.mark, ...kept, state: reload.mark.state === "open" ? "ended" : reload.mark.state });
    return earlier || loose.length ? markSession({ ...kept, state: "none" }) : clearSessionMark();
  }
  const state = session.isOpen() || ["stopping", "unconfirmed"].includes(session.status) ? "open" : session.status === "stopped" ? "ended" : "none";
  if (state === "none" && !earlier && !loose.length) return clearSessionMark();
  markSession({ ...kept, state, id: session.id, size: session.size, sentAt: session.sentAt, startedAt: session.startedAt });
}

function newSession() {
  app.followed = false;
  Object.assign(app, { fileTaken: false, notBuilt: false });
  app.session = app.air && createSession(app.air, { agent, onChange: sessionChanged, approve: (hashes, options) => approvePacket(loadDeviceKey(), hashes, options) });
}
function sessionChanged(session) {
  if (session !== app.session || session.replaced) return;
  mark();
  switch (session.status) {
    case "checking": case "approving": return draw({ focus: null });
    case "ready": if (app.step === "report") app.go("review"); // the upload never began, so the copy is still here
      return draw({ focus: "[data-problem]" });
    case "approved": return draw({ focus: session.error ? "[data-problem]" : "h1" }); // not on Send: a key held down must not send
    case "sending": holdSession(session.id); draw({ focus: null }); return letGo(session);
    case "waiting":
      app.followed = true;
      if (app.leaving) return; // letGo goes on from here
      return app.step === "review" ? app.go("report") : draw({ focus: null }); // the user may have gone back meanwhile
    case "reported": case "failed":
      if (app.leaving) return;
      // Follow the user's send, but never pull them away from a page they went back to.
      if (app.step === "review" && !app.followed) return app.go("report");
      if (app.step === "report" && !app.savedRun) return showResult(session);
      announce(session.status === "failed" ? WORDS.noReport : WORDS.report);
      return drawBars();
    case "stopping": return app.go("finish");
    case "stopped":
      // The packet and its canary leave memory. The published form stays, so the report can still show its sources.
      app.air = { ...app.air, packet: null, bytes: null, canary: null, file: { ...app.air.file, bytes: null } };
      draw({ focus: "h1" });
      if (app.step === "finish") turnPale(app);
      return;
    case "unconfirmed": return draw({ focus: "[data-notice=wait]" });
  }
}

function showResult(session) {
  draw({ focus: session.status === "failed" ? "[data-notice=fail]" : "h1" });
  if (session.status === "reported") return comeBack();
}

/** The agent's copy leaves the screen while the packet leaves the device. Then the page follows, however far the upload or the agent is by then: Stop is there. */
async function letGo(session) {
  if (app.step !== "review" || !app.pair) return;
  app.leaving = true;
  app.settle = await sendAway(app.pair);
  app.leaving = false;
  if (session === app.session && app.step === "review" && session.startedAt) {
    app.followed = true;
    app.go("report");
    const shown = session.status;
    if (shown === "reported" || shown === "failed") return rise();
    app.leaving = true; // an answer that comes at once waits until the page stands still
    await rise();
    app.leaving = false;
    if (session !== app.session || app.step !== "report" || app.savedRun || session.status === shown) return;
    return ["reported", "failed"].includes(session.status) ? showResult(session) : draw({ focus: null });
  }
  app.settle(); // nothing went out after all, or the patient is elsewhere: the copy goes back to its place
  app.settle = null;
}

/** Asks only while a report could still be lost. */
app.stop = async () => {
  const { session } = app;
  if (!session?.isOpen()) return;
  const yes = session.report || session.status === "failed" || await confirmDialog({
    title: WORDS.stopTitle, text: WORDS.stopText,
    safe: "Keep Waiting", action: WORDS.stop, highlight: WORDS.stop,
  });
  if (yes && session === app.session) session.stop();
};

// ------------------------------------------------------------------- drawing

/** One short state, always true. A phone shows the third entry, if there is one, because it has room for one line. Sizes and other facts are under Details. */
function sessionLine() {
  const { session: s, earlier } = app;
  if (s?.status === "sending") return ["out", "Sending..."];
  if (s?.status === "stopping") return ["clock", "Stopping..."];
  const sent = (at, sure) => (sure ? `Sent ${formatTime(at)}` : `May have been sent ${formatTime(at)}`);
  if (s?.status === "stopped") return ["lock", s.sentAt ? `Stopped ${formatTime(s.stoppedAt)}` : `Stopped. ${sent(s.startedAt, false)}`];
  if (s?.status === "unconfirmed") return ["alert", "Stop not confirmed"];
  if (s?.isOpen()) return [s.sentAt ? "out" : "alert", sent(s.sentAt ?? s.startedAt, s.sentAt)];
  if (app.loose.length) return app.ending ? ["clock", "Stopping..."] : ["alert", "Stop not confirmed"];
  if (earlier) {
    const past = `Earlier: ${sent(earlier.at, earlier.confirmed).toLowerCase().replace("ict", "ICT")}`;
    return ["lock", `Nothing new sent. ${past}`, past.replace(" ICT", "").replace("may have been", "maybe")];
  }
  return ["lock", app.savedRun ? "Recorded run, nothing sent" : "Nothing sent"];
}

function drawBars() {
  const [name, text, brief] = sessionLine();
  const bar = $("session");
  if (!bar.firstChild) bar.append(el("p", { role: "status" }));
  const [status] = bar.children;
  // A narrow phone has no room for the time zone.
  if (status.dataset.text !== text) status.replaceChildren(icon(name), el("span", { className: brief ? "full" : null }, ...text.split(/( ICT)$/).map((t) => (t === " ICT" ? el("span", { className: "zone" }, t) : t))), brief ? el("span", { className: "brief", "aria-hidden": "true" }, brief) : "");
  status.dataset.text = text;
  bar.dataset.state = app.session?.status ?? (app.loose.length && !app.ending ? "unconfirmed" : "none");
  backButton.hidden = !backTo();
}

/** Where Back leads, if anywhere. While a copy is out, there is no way back to changing it. */
function backTo() {
  const { step, session, savedRun, locking } = app;
  if (step === "record" || locking) return null;
  if (savedRun) return session?.startedAt ? "report" : app.vault ? "review" : "record";
  if (step === "review") return session?.status === "approved" ? "review" : session?.startedAt ? null : "record";
  if (step === "finish") return session?.report ? "report" : session ? null : "record";
  return session?.stopRequested ? "finish" : session ? null : "review";
}
/** From a finished copy, Back leads to the choice, and the approval is gone. */
function goBack() {
  const to = backTo();
  if (app.step === "review" && to === "review") { app.session.abandon(); newSession(); return draw({ focus: "h1" }); }
  if (app.savedRun) return app.closeSavedRun();
  app.go(to);
}

function draw({ focus }) {
  app.timers.splice(0).forEach(clearInterval);
  drawBars();
  const build = STEPS[app.step];
  const main = $("main"), last = document.activeElement, within = focus === null && last !== main && main.contains(last), stay = within && onMain();
  const key = within && ["group", "action"].map((name) => last.dataset[name] && `[data-${name}="${last.dataset[name]}"]`).find(Boolean);
  const aside = app.pair?.node.scrollLeft, beside = document.querySelector(".beside")?.scrollTop, down = scrollY, { state } = document.querySelector(".stage")?.dataset ?? {};
  main.replaceChildren(...build(app).filter(Boolean));
  document.title = `${main.querySelector("h1").textContent} | OpenHealth`;
  if (app.pair) app.pair.node.scrollLeft = aside; // a page that is put back would start at its beginning
  if (state && state === document.querySelector(".stage")?.dataset.state) { document.querySelector(".beside").scrollTop = beside; if (focus === null) scrollTo({ top: down, behavior: "instant" }); }
  if (stay || focus === "main-button") return focusMain();
  if (within) (key && main.querySelector(key) || main.querySelector("h1")).focus({ preventScroll: true });
  if (focus) (main.querySelector(focus) ?? main.querySelector("h1")).focus({ preventScroll: focus === "h1" });
}

// ------------------------------------------------------------------ the page

const backButton = el("button", { type: "button", className: "link", id: "back", hidden: true, onclick: goBack }, "Back");
$("session").before(backButton);
$("skip").addEventListener("click", (event) => { event.preventDefault(); $("main").focus(); });
addEventListener("popstate", (event) => { if (event.state?.step) app.go(event.state.step, { push: false }); });
addEventListener("beforeunload", (event) => {
  const { session } = app;
  if (!session) return;
  if (session.report ? app.reportDownloaded : session.stopRequested) return;
  event.preventDefault();
});
addEventListener("pagehide", () => {
  const { session, loose } = app, open = session && (session.isOpen() || ["stopping", "unconfirmed"].includes(session.status));
  for (const id of new Set([...loose, ...(open ? [session.id] : [])])) agent.revokeOnExit(id); // a stop still on its way may be cut off with the page
});
// A page brought back from the browser's cache would show a session that has already ended.
addEventListener("pageshow", (event) => { if (event.persisted) location.reload(); });

async function start() {
  const old = readSessionMark();
  // Passkeys belong to a name, so the app lives at localhost. The old address stays open only for what it still holds.
  if (location.hostname === "127.0.0.1") {
    app.wrongAddress = Object.assign(new URL(location.href), { hostname: "localhost" }).href;
    if (!old && !loadSealed()) return location.replace(app.wrongAddress);
  }
  app.support = await deviceSupport();
  const ours = old && !(old.id && await heldElsewhere(old.id));
  if (ours) {
    app.earlier = old.state !== "none" && old.id ? addEarlier(old.earlier, old) : old.earlier;
    app.loose = [...old.loose ?? [], ...(old.state === "open" ? [old.id] : [])];
    if (old.state !== "none") app.reload = { state: old.state, mark: { state: old.state, id: old.id } };
  } else if (old) clearSessionMark(); // a copy of a tab that is still open
  app.choice = await firstChoice();
  // The first check of a record compiles its search patterns, about 60 ms. Done here, it holds up no screen later.
  if (app.choice?.kind === "plain") await admitRecord(app.choice.vault).catch(() => {}); // Lock checks again, and says what is wrong
  history.replaceState({ step: "record" }, "");
  draw({ focus: null });
  if (app.loose.length) {
    app.reload ??= leftOver();
    app.endOldSession({ focus: null });
  }
}
start();
