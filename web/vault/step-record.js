// Step 1: lock a record on this device, or unlock the one already here.
import sample from "../../fixtures/OH-SUBJ-002.json";
import samplePdf from "../../fixtures/OH-SUBJ-002-lab-report.pdf";
import { formatBytes, formatDate } from "./airlock-view.js";
import { LOCK_METHOD, LOCK_PASSWORD, PRIVACY } from "./config.js";
import { createDeviceKey, fileId, lockPassword, newPassword, openPassword, prfOutput, readPassword } from "./device.js";
import { documentPage, squaresFrom, yourDocument } from "./document.js";
import { admitRecord, deletePassword, deleteSealed, loadDeviceKey, loadPassword, loadSealed, passwordsDamaged, readRecordFile, saveDeviceKey, savePassword, saveSealed } from "./files.js";
import { isPdf, openReport } from "./reader.js";
import { checkFile, FILE_EXTENSION, MIN_PASSPHRASE, NOTICE, openRecord, sealRecord } from "./seal.js";
import { announce, button, confirmDialog, disclosure, download, el, focusMain, icon, mainBusy, mainButton, named, notice, outside, stage } from "./ui.js";
import { WORDS } from "./words.js";

export const sampleChoice = () => ({ kind: "plain", name: "Sample record", vault: sample });
/** What step 1 offers first: the sealed record in this browser, or else an empty page that asks for a PDF. */
export async function firstChoice() {
  const bytes = loadSealed();
  return bytes ? sealedChoice("Your locked record", bytes, true) : null;
}
/** `box` is the encrypted password this browser holds for the file, or null when only the patient has it. */
async function sealedChoice(name, bytes, stored = false) {
  const file = await fileId(bytes), box = loadPassword(file);
  return { kind: "sealed", name, bytes, stored, file, box, note: !box && passwordsDamaged() ? "unreadable" : null };
}

const FILE_ERRORS = {
  tampered: "This file was changed. Open another one.",
  format: "Only OpenHealth files open here. Try another file.",
  real: "Only test data opens here. Try another file.",
  rule: "One entry has no sharing rule. Open another file.",
  report: "Only our sample report opens here for now.",
  reader: "The report couldn't be read. Try again.",
};

export function downloadSealed(app) {
  const { sealed } = app;
  download(`${app.vault.handle}${FILE_EXTENSION}`, [sealed], "application/octet-stream", () => { if (app.sealed === sealed) app.fileSaved = true; });
}

/** The password as a text file, made only when the patient asks for it. */
export function downloadRecovery(app, password = app.recovery) {
  const handle = app.vault?.handle ?? app.lockedHandle;
  const text = [NOTICE, "", `Recovery password for the locked record${handle ? ` ${handle}` : ""}:`, "", password, "", "Anyone with this password and the locked file can read the record. Keep them apart.", ""];
  download(`openhealth-recovery${handle ? `-${handle}` : ""}.txt`, [text.join("\n")], "text/plain", () => {
    if (password === app.recovery) app.passwordSaved = true;
    announce("Download started.");
    if (document.querySelector("main .recovery")) app.redraw(); // the offer on the later screens is done with
  });
}

const howLocked = (app) => [el("p", {}, LOCK_METHOD), app.byDevice && el("p", {}, LOCK_PASSWORD)];
/** Before the patient acts, the file itself is what they have. Its name shows only when they picked it. */
const fileName = (choice) => !choice.stored && choice.vault !== sample && el("p", { className: "hint file-name" }, choice.name);

/** What came out of a PDF. A line that was not read is there to look at, never guessed. Once the record is locked, only the numbers stay. */
function readLine({ read, unread }, open) {
  const text = WORDS.read(read, unread.length);
  if (!open || !unread.length) return el("p", { className: "hint read-line" }, text);
  const node = disclosure(text, el("ul", {}, ...unread.map((u) => el("li", {}, WORDS.unread(u)))));
  node.classList.add("read-line");
  return node;
}

export function recordStep(app) {
  if (app.vault) return unlockedView(app);
  const { choice } = app;
  const seal = choice?.kind === "plain";
  if (!choice) return [stage("empty", WORDS.start, el("div", { className: "no-page" }), [reloadNotice(app), app.wrongAddress && addressNotice(app), app.fileError && notice("fail", FILE_ERRORS[app.fileError]), el("div", { className: "links" }, samplePdfButton(), button(WORDS.openLocked, openWindow, "link"), sampleButton(app)), el("div", { hidden: true }, fileInput(app))],
    mainButton({ action: "open-file", text: WORDS.openPdf, run: openWindow }))];
  app.page = documentPage({ title: WORDS.yours, ...(seal ? { content: yourDocument(choice.vault) } : { bytes: squaresFrom(choice.bytes) }) });
  const device = usesDevice(app, choice), form = (device ? deviceForm : passphraseForm)(app, choice);
  return [stage(seal ? "plain" : "locked", WORDS.start, app.page.node, [
    fileName(choice),
    choice.report && readLine(choice.report, seal),
    reloadNotice(app),
    app.wrongAddress && addressNotice(app),
    form.node,
    el("div", { className: "links" }, filePicker(app)),
    more(app,
      device && !seal && button("Use Recovery Password", () => app.choose({ ...choice, typed: true, note: null }), "link"),
      saveRecovery(app), ...moreFiles(app),
      device && el("p", {}, PRIVACY), device && el("p", {}, LOCK_PASSWORD), el("p", {}, LOCK_METHOD), el("p", {}, `${describe(choice)}.`)),
  ], form.main)];
}

function more(app, ...kids) {
  const node = disclosure("More", ...kids);
  node.open = app.moreOpen;
  node.addEventListener("toggle", (e) => { if (e.target === node) app.moreOpen = node.open; });
  return node;
}

const RECOVERY = "Get Recovery Password";
/** At hand under More as long as there is a password to save. One in memory needs no new check by the device. */
function saveRecovery(app) {
  if (app.recovery) return named("save-recovery", button(RECOVERY, () => downloadRecovery(app), "link"));
  const kept = app.vault ? app.byDevice && app.stored : app.choice?.box && app.support.verify;
  return kept && named("save-recovery", button(RECOVERY, (e) => recoverLater(app, e.currentTarget), "link"));
}

/** On the last screen, for a password that was made here and not saved yet. */
export const recoveryOffer = (app) => app.recovery && !app.passwordSaved && el("div", { className: "recovery" },
  el("p", { className: "hint" }, "If you lose your passkey, only this password helps."),
  named("save-recovery", button(RECOVERY, () => downloadRecovery(app), "link")));

/** False when the patient keeps the record this browser already holds. */
async function mayReplace(choice) {
  const old = choice.stored ? null : loadSealed();
  if (!old || (choice.file && await fileId(old) === choice.file)) return true;
  return confirmDialog({
    title: "Replace the Old Record?", text: "This browser holds only one. Download the old one first.",
    safe: "Keep Old Record", action: "Replace Record",
    extra: button("Download Old Locked File", () => download(`old-record${FILE_EXTENSION}`, [old], "application/octet-stream"), "link"),
  });
}

function moreFiles(app) {
  const { choice } = app;
  return [
    samplePdfButton(),
    choice?.kind !== "plain" && !app.fileError && choice && !choice.stored && sampleButton(app),
    choice?.kind === "plain" && choice.vault !== sample && sampleButton(app),
    choice?.kind === "sealed" && choice.stored && button(choice.box ? "Delete Locked Record" : "Forgot Passphrase", () => forget(app), "link"),
  ];
}

function describe(choice) {
  if (choice.kind === "sealed") return `${formatBytes(choice.bytes.length)}, encrypted`;
  const days = choice.vault.records.map((r) => r.collectedAt).sort();
  return `Invented test data, ${choice.vault.records.length} entries, ${formatDate(days[0])} to ${formatDate(days.at(-1))}`;
}

/** For a patient who comes back for it. The device has to confirm it's them again. */
async function recoverLater(app, pressed) {
  if (pressed.disabled) return;
  pressed.disabled = true;
  document.getElementById("recovery-problem")?.remove();
  const bytesNow = () => app.sealed ?? app.choice?.bytes;
  const sealed = bytesNow(), moved = () => bytesNow() !== sealed; // one record's file must never hold another one's password
  try {
    const file = await fileId(sealed), password = await openPassword(loadPassword(file), file, { key: loadDeviceKey() });
    if (moved()) return;
    downloadRecovery(app, password);
  } catch (e) {
    if (moved()) return;
    const box = notice("wait", e.code === "cancelled" ? WORDS.approval.cancelled : "The password didn't open. Try again.");
    box.id = "recovery-problem";
    pressed.after(box);
    box.focus();
  }
  pressed.disabled = false;
}

function unlockedView(app) {
  const { lifting, locking } = app;
  app.lifting = false;
  const page = app.page = documentPage({ title: WORDS.yours, content: yourDocument(app.vault), bytes: squaresFrom(app.sealed), covered: lifting });
  if (locking) return [stage("open", WORDS.start, page.node, [], mainButton({ action: "lock", text: "Locking...", busy: true }))];
  const goesOn = lifting && app.stored; // the way on opens by itself, unless the patient has to download something first
  const toCopy = () => app.go("review", { from: page });
  if (lifting) requestAnimationFrame(async () => {
    await page.lift();
    if (goesOn && app.page === page && app.step === "record" && !document.querySelector("dialog[open]")) toCopy();
  });
  return [stage("open", WORDS.start, page.node, [
    reloadNotice(app),
    app.fileError && notice("fail", FILE_ERRORS[app.fileError]),
    !app.stored && notice("wait", app.recovery ? "This browser can't keep your record. Download both now." : "This browser can't keep your record. Download it now.",
      button("Download Locked File", () => downloadSealed(app)), app.recovery && named("save-recovery", button(RECOVERY, () => downloadRecovery(app)))),
    el("div", { className: "links" }, app.stored && named("lock", button(WORDS.lock, () => app.done(), "link")), filePicker(app)),
    more(app, app.stored && button("Download Locked File", () => downloadSealed(app), "link"), app.stored && saveRecovery(app),
      ...howLocked(app), el("p", {}, `${describe({ kind: "plain", vault: app.vault })}. Locked file: ${formatBytes(app.sealed.length)}.`)),
  ], goesOn ? mainButton({ action: "unlock", text: "Unlocking...", busy: true }) : mainButton({ action: "copy", text: WORDS.choose, run: toCopy }))];
}

export function reloadNotice(app) {
  const { reload } = app;
  if (!reload) return null;
  return notice(reload.state === "unconfirmed" ? "wait" : "info", {
    ending: "Stopping the agent...",
    closed: "The page closed, so the agent was stopped.",
    ended: "The agent was stopped.",
    unconfirmed: WORDS.noAnswerToStop,
  }[reload.state], reload.state === "unconfirmed" && button(WORDS.again, () => app.endOldSession()));
}

function addressNotice(app) {
  return notice("info", app.choice?.stored ? "This only works at localhost. Download your record, open it there." : WORDS.address,
    app.choice?.stored && button("Download Locked File", () => download(`record${FILE_EXTENSION}`, [app.choice.bytes], "application/octet-stream")),
    outside("Open the App at localhost", app.wrongAddress));
}

const sampleButton = (app, kind = "link") => button("Use Sample", () => app.choose(sampleChoice()), kind === "link" ? "link" : kind);

const samplePdfButton = () => named("sample-pdf", button("Get Sample PDF", () => download("sample-lab-report.pdf", [samplePdf], "application/pdf"), "link"));

const openWindow = () => document.getElementById("file").click();
const fileInput = (app) => el("input", { type: "file", id: "file", className: "file-input", accept: ".pdf,.pqe,.json", "aria-label": WORDS.openFile, onchange: (e) => pick(app, e.target.files[0]) });
const filePicker = (app) => el("span", { className: "file" }, fileInput(app), el("label", { for: "file", className: "button link", "data-action": "open-file" }, WORDS.openFile));

async function pick(app, file) {
  if (!file) return;
  try {
    if (await isPdf(file)) {
      if (!app.vault) mainBusy(WORDS.readingFile);
      const { vault, ...report } = await openReport(file);
      return await app.replaceWith({ kind: "plain", name: file.name, vault, report });
    }
    if (file.size > 10_000_000) throw Object.assign(new Error("Too large"), { code: "format" });
    const found = await readRecordFile(new Uint8Array(await file.arrayBuffer()));
    await app.replaceWith(found.sealed ? await sealedChoice(file.name, found.sealed) : { kind: "plain", name: file.name, vault: found.vault });
  } catch (e) {
    await app.replaceWith(null, FILE_ERRORS[e.code] ? e.code : "format");
  }
}

async function forget(app) {
  const yes = await confirmDialog({
    title: "Delete This Record?", text: "It can't be recovered.",
    safe: "Keep Locked Record", action: "Delete Locked Record",
  });
  if (!yes) return;
  deleteSealed();
  deletePassword(app.choice.file);
  app.choose(null);
}

function field(id, label, autocomplete, hint) {
  const input = el("input", { id, name: id, type: "password", autocomplete, spellcheck: false, autocapitalize: "none", "aria-describedby": `${hint ? `${id}-hint ` : ""}${id}-error` });
  const error = el("p", { id: `${id}-error`, className: "field-error" });
  const node = el("div", { className: "field" }, el("label", { for: id }, label), hint && el("p", { id: `${id}-hint`, className: "hint" }, hint), input, error);
  const fail = (text) => {
    error.replaceChildren(...(text ? [icon("fail"), text] : []));
    if (text) { input.setAttribute("aria-invalid", "true"); input.focus(); } else input.removeAttribute("aria-invalid");
  };
  return { node, input, fail };
}

const FORM_NOTES = {
  unreadable: "The stored password is damaged. Use your recovery password.",
  noprf: "This device can't keep a password. Choose your own.",
  locked: "The stored password didn't open. Use your recovery password.",
};
const usesDevice = (app, choice) => !choice.typed && (choice.kind === "sealed" ? choice.box && app.support.verify : app.support.prf && loadDeviceKey()?.prf !== false);

/** True only for a file the patient picked: the sample never lay on this computer. */
const lineOf = (choice) => (choice.kind === "plain" && choice.vault !== sample ? WORDS.original : null);

/** One prompt where the device gives the locking key at once, two where it gives it only on a second one. */
async function lockingKey(fresh) {
  const salt = crypto.getRandomValues(new Uint8Array(32));
  let key = fresh ? null : loadDeviceKey(), output = null;
  if (!key) {
    ({ key, output } = await createDeviceKey({ salt }));
    saveDeviceKey(key); // it can approve sending even if it can't lock a password
  }
  if (!key.prf) throw Object.assign(new Error("No PRF"), { code: "noprf" });
  try { output ??= await prfOutput(key.id, salt, { key }); }
  catch (e) { if (e.code === "noprf") saveDeviceKey({ ...key, prf: false }); throw e; }
  return { output, salt, id: key.id };
}

/** Seals or unlocks with a password nobody types. The device's own check opens it. */
function deviceForm(app, choice) {
  const sealing = choice.kind === "plain";
  const action = sealing ? "lock" : "unlock", ready = (text) => mainButton({ action, text, run: () => run(false), line: lineOf(choice) });
  let running = false;
  const problem = el("div");
  const byHand = (note) => app.choose({ ...choice, typed: true, note });
  const moved = () => app.choice !== choice; // another record was chosen meanwhile

  async function run(fresh) {
    if (running) return;
    running = true;
    if (!await mayReplace(choice)) { running = false; return focusMain(); }
    mainBusy(WORDS.confirm);
    problem.replaceChildren();
    try {
      if (sealing) {
        const { air } = await admitRecord(choice.vault);
        const lock = await lockingKey(fresh);
        if (moved()) return void lock.output.fill(0);
        mainBusy("Locking...");
        const password = newPassword();
        let sealed, file, box;
        try {
          sealed = await sealRecord(choice.vault, password);
          file = await fileId(sealed);
          box = await lockPassword(password, { ...lock, file });
        } finally { lock.output.fill(0); }
        if (moved()) return;
        if (savePassword(file, box) && saveSealed(sealed)) return await lockAway(app, choice, sealed, password);
        app.unlocked({ vault: choice.vault, air, sealed, stored: false, recovery: password });
      } else {
        checkFile(choice.bytes);
        const password = await openPassword(choice.box, choice.file, { key: loadDeviceKey() });
        if (moved()) return;
        mainBusy("Unlocking...");
        const { vault, air } = await admitRecord(await openRecord(choice.bytes, password));
        if (moved()) return;
        app.unlocked({ vault, air, sealed: choice.bytes, stored: choice.stored || saveSealed(choice.bytes), byDevice: true, lifting: true, fileSaved: true });
      }
    } catch (e) {
      if (moved()) return;
      if (["noprf", "locked"].includes(e.code)) return byHand(e.code === "noprf" && !sealing ? "locked" : e.code);
      if (e.code === "passphrase") return byHand("locked"); // the stored password belongs to other bytes
      if (!FILE_ERRORS[e.code]) {
        running = false;
        ready(WORDS.again);
        problem.replaceChildren(notice("wait", sealing ? "Not confirmed. Nothing was locked. Try again." : "Not confirmed. Still locked. Try again.",
          sealing && button("Use My Own Passphrase", () => byHand(), "link"),
          sealing && loadDeviceKey() && button("Make a New Passkey", () => run(true), "link")));
        return problem.firstChild.focus();
      }
      app.choose(null, e.code);
    }
  }

  return { node: problem, main: ready(sealing ? WORDS.lock : WORDS.unlock) };
}

/** The squares cover the document, then the app lets go of the record. From here on only the sealed file is left. */
async function lockAway(app, choice, sealed, recovery = null) {
  const next = await sealedChoice("Your locked record", sealed, true);
  scrollTo({ top: 0, behavior: "instant" });
  await app.page.cover(squaresFrom(sealed));
  if (app.choice !== choice) return;
  Object.assign(app, { recovery, passwordSaved: false, recoveryFile: next.file, lockedHandle: choice.vault.handle });
  if (choice.report) next.report = { read: choice.report.read, unread: { length: choice.report.unread.length } }; // the page keeps its place, without the text
  app.choose(next, null, { quiet: true });
  announce("Locked.");
}

/** Exactly as typed first, so a passphrase of the patient's own is never altered. */
async function openTyped(bytes, typed) {
  try { return await openRecord(bytes, typed); }
  catch (e) {
    const tidy = readPassword(typed);
    if (e.code !== "passphrase" || tidy === typed) throw e;
    return openRecord(bytes, tidy);
  }
}

function passphraseForm(app, choice) {
  const sealing = choice.kind === "plain";
  const recovery = Boolean(choice.box);
  const first = field("passphrase", recovery ? "Recovery Password" : sealing || (choice.stored && !choice.note) ? "Passphrase" : "Passphrase or Recovery Password", sealing ? "new-password" : "current-password",
    sealing ? `Use ${MIN_PASSPHRASE} characters or more. No one can recover it.` : null);
  const second = sealing ? field("repeat", "Repeat Passphrase", "new-password") : null;
  const fields = [first, second].filter(Boolean);
  const ready = () => mainButton({ action: sealing ? "lock" : "unlock", text: sealing ? WORDS.lock : WORDS.unlock, form: "passphrase-form", line: lineOf(choice) });
  let running = false;
  const show = el("button", { type: "button", className: "quiet", "aria-pressed": "false", onclick: () => {
    const visible = first.input.type === "password";
    for (const f of fields) f.input.type = visible ? "text" : "password";
    show.setAttribute("aria-pressed", String(visible));
  } }, "Show");
  first.input.after(show);
  const row = el("div", { className: "with-button" });
  first.input.replaceWith(row);
  row.append(first.input, show);

  const busy = (on) => { running = on; if (on) mainBusy(sealing ? "Locking..." : "Unlocking..."); else ready(); };
  const node = el("form", { id: "passphrase-form", noValidate: true, onsubmit: async (event) => {
    event.preventDefault();
    if (running) return;
    for (const f of fields) f.fail("");
    const passphrase = first.input.value;
    if (sealing && [...passphrase].length < MIN_PASSPHRASE) return first.fail(`Enter at least ${MIN_PASSPHRASE} characters.`);
    if (sealing && passphrase !== second.input.value) return second.fail("The passphrases don't match.");
    if (!passphrase) return first.fail(recovery ? "Enter your recovery password." : "Enter your passphrase.");
    busy(true);
    if (!await mayReplace(choice)) return busy(false);
    await new Promise((done) => setTimeout(done)); // lets the label change paint before the work starts
    try {
      const vault = sealing ? choice.vault : await openTyped(choice.bytes, passphrase);
      const { air } = await admitRecord(vault);
      const sealed = sealing ? await sealRecord(vault, passphrase) : choice.bytes;
      if (app.choice !== choice) return; // another record was chosen meanwhile
      for (const f of fields) f.input.value = "";
      const stored = choice.stored || saveSealed(sealed);
      if (sealing && stored) return await lockAway(app, choice, sealed);
      app.unlocked({ vault, air, sealed, stored, lifting: !sealing, fileSaved: !sealing });
    } catch (e) {
      if (app.choice !== choice) return;
      busy(false);
      if (e.code === "passphrase") return first.fail(recovery ? "That didn't open it. Check each letter." : "That didn't open it. Check capitals and spaces.");
      app.choose(null, FILE_ERRORS[e.code] ? e.code : "format");
    }
  } }, choice.note && notice("wait", FORM_NOTES[choice.note]), ...fields.map((f) => f.node),
  recovery && app.support.verify && button("Use This Device", () => app.choose({ ...choice, typed: false, note: null }), "link"));
  return { node, main: ready() };
}
