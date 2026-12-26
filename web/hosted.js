// Where the hosted build starts. A passkey works only on the address that made it, so on any other address, such as a preview,
// the app never starts and the page points to the real one. scripts/build-web.mjs sets OPENHEALTH_SITE.
import { el } from "./vault/ui.js";

if (location.origin === OPENHEALTH_SITE) import("./vault/app.js");
else document.getElementById("main").replaceChildren(
  el("h1", {}, "OpenHealth Lives at Another Address"),
  el("p", {}, "This page is a test copy, so nothing can be locked or sent here. A passkey made here would not work on the real site."),
  el("p", {}, el("a", { href: OPENHEALTH_SITE }, `Open ${new URL(OPENHEALTH_SITE).host}`)));
