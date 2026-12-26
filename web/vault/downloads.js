// The files the patient keeps. Each one carries the same label as the screens.
import { authorLine, dateOf, formatDate, formatDateTime, restoreDates, sourcesOf } from "./airlock-view.js";
import { NOTICE } from "./seal.js";
import { receiptOf } from "./session.js";
import { download, el } from "./ui.js";

const CSS = "body{font:17px/1.56 system-ui,sans-serif;max-width:46rem;margin:3rem auto;padding:0 1.5rem;color:#0f1e24}h1{line-height:1.15}h2{font-size:1.1rem;margin:2rem 0 .25rem}p{margin:.25rem 0}.label{font-weight:600;border-bottom:1px solid #687b82;padding-bottom:.75rem}table{border-collapse:collapse;width:100%;margin-top:.5rem}th,td{text-align:left;padding:.35rem .75rem .35rem 0;border-bottom:1px solid #c5d0ce}code{overflow-wrap:anywhere}";

/** A readable page with no scripts, for a doctor's visit. Built from nodes, so nothing in the data can become markup. */
export function reportPage(run) {
  const { report } = run;
  const body = [
    el("p", { className: "label" }, NOTICE), el("h1", {}, "What Changed"),
    run.recordedAt && el("p", {}, `Recorded ${formatDateTime(run.recordedAt)}. Not live.`),
    el("p", {}, `Record ${run.handle}. ${authorLine(run)}`),
    ...report.findings.flatMap((f) => [
      el("h2", {}, restoreDates(f.text, run.dayZero)),
      el("table", {}, el("thead", {}, el("tr", {}, ...["Marker", "Value", "Date", "Source", "Entry"].map((t) => el("th", {}, t)))),
        el("tbody", {}, ...sourcesOf(f, run.rows).map(({ record, leaf }) => el("tr", {}, ...[
          leaf.name, `${leaf.value} ${leaf.unit}`.trim(), formatDate(dateOf(run.dayZero, leaf.day)), record.organization, leaf.id].map((t) => el("td", {}, t)))))),
    ]),
    el("h2", {}, "Next"), el("p", {}, "Your doctor can tell you what this means."),
    el("p", {}, "Packet fingerprint (SHA-256): ", el("code", {}, run.packetHash)),
  ].filter(Boolean);
  const html = el("html", { lang: "en" },
    el("head", {}, metaCharset(), el("title", {}, "OpenHealth report"), el("style", {}, CSS)), el("body", {}, ...body));
  return `<!doctype html>\n${html.outerHTML}\n`;
}
function metaCharset() { const m = el("meta"); m.setAttribute("charset", "utf-8"); return m; }

export const downloadReport = (run, done) => download(`openhealth-report-${run.handle}.html`, [reportPage(run)], "text/html", done);

export function downloadReceipt({ session, vault }) {
  const content = { notice: NOTICE, record: vault.handle, ...receiptOf(session) };
  download(`openhealth-receipt-${vault.handle}.json`, [JSON.stringify(content, null, 2), "\n"], "application/json");
}
