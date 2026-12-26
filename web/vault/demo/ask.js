// Only from the home screen: the real device check, with a way back. A browser may refuse a call that no person pressed for, and a person may cancel.
// Then the play waits at one button. The press on it makes the very same call, so that call is always the person's own.
import { button, el } from "../ui.js";
import { WORDS } from "../words.js";
import { ASK } from "./words.js";

const SEEN_MS = 700; // a faster no came from the browser itself: nobody saw a question, so nobody said no

/** True for a press on this sheet. It belongs to the play, so the play goes on. */
export const isAnswer = (event) => Boolean(event.target.closest?.("dialog.ask"));

/** Wraps `call(options)`. `forget()` lets go of the demo's passkey, for a phone that no longer has it. */
export const withButton = (call, { forget = null } = {}) => async (options) => {
  const started = performance.now();
  try { return await call(options); }
  catch (error) {
    if (options.signal?.aborted) throw error;
    return ask(() => call(options), { signal: options.signal, seen: performance.now() - started > SEEN_MS, forget });
  }
};

export const startAgain = (search) => { history.replaceState(null, "", `${location.pathname}${search}#play`); location.reload(); };

function ask(call, { signal, seen, forget }) {
  return new Promise((resolve, reject) => {
    const state = document.querySelector("main [data-state]")?.dataset.state;
    const text = el("p", { role: "status" }), main = button("", press, "primary"), ways = el("div", { className: "ask-ways", hidden: true },
      forget && button(ASK.fresh, () => { forget(); startAgain(location.search); }, "link"), button(ASK.without, () => startAgain("?standin"), "link"));
    main.autofocus = true;
    const sheet = el("dialog", { className: "ask", "aria-labelledby": "ask-title" }, el("h2", { id: "ask-title" }, ASK.title[state] ?? ASK.title.other), text, main, ways);
    const refused = () => { text.textContent = ASK.no; main.textContent = WORDS.again; ways.hidden = false; };
    const end = (settle, value) => { signal?.removeEventListener("abort", gone); sheet.close(); settle(value); };
    const gone = () => end(reject, new DOMException("Aborted", "AbortError"));
    function press() {
      if (main.getAttribute("aria-disabled")) return;
      const answer = call(); // first of all, while the press still counts
      main.setAttribute("aria-disabled", "true");
      main.textContent = WORDS.confirm;
      text.textContent = "";
      answer.then((credential) => end(resolve, credential), () => { if (signal?.aborted) return; main.removeAttribute("aria-disabled"); refused(); });
    }
    if (seen) refused(); else main.textContent = ASK.use;
    sheet.addEventListener("close", () => { // a browser may close it all the same, for example at the third Escape. Then it counts as a no, and the app offers Try Again
      signal?.removeEventListener("abort", gone);
      sheet.remove();
      reject(new DOMException("Closed", "NotAllowedError")); // nothing happens here if the answer is in already
    });
    sheet.addEventListener("cancel", (event) => event.preventDefault());
    signal?.addEventListener("abort", gone);
    document.body.append(sheet);
    sheet.showModal();
  });
}
