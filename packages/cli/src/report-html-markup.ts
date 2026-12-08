import { createHash } from "node:crypto";
import type { ResultEnvelope } from "@latchmap/adapters/contracts";

export type SavedAggregate = ResultEnvelope["payload"]["report"];
export type ReportCell = string | number | null;

const characterReferences = new Map([
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
  ['"', "&quot;"],
  ["'", "&#39;"],
]);

export function escape(value: ReportCell): string {
  return typeof value === "string"
    ? value.replace(
        /[&<>"']/gu,
        (character) => characterReferences.get(character) ?? character,
      )
    : String(value ?? "Unknown");
}

export function utcLabel(value: string): string {
  return `${value.replace("T", " ").replace(/(?:\.000)?Z$/u, "")} UTC`;
}

export function paragraph(value: ReportCell): string {
  return `<p>${escape(value)}</p>`;
}

export function list(values: Iterable<ReportCell>): string {
  let html = "<ul>";
  for (const value of values) html += `<li>${escape(value)}</li>`;
  return `${html}</ul>`;
}

export function facts(
  items: Iterable<readonly [string, ReportCell]>,
  className = "facts",
): string {
  let html = `<dl class="${escape(className)}">`;
  for (const [name, value] of items)
    html += `<div><dt>${escape(name)}</dt><dd>${escape(value)}</dd></div>`;
  return `${html}</dl>`;
}

export function table(
  caption: string,
  columns: readonly string[],
  rows: Iterable<readonly [ReportCell, ...ReportCell[]]>,
  numeric: readonly number[] = [],
): string {
  let html = `<div class="table-scroll" role="region" aria-label="${escape(caption)}" tabindex="0"><table><caption>${escape(caption)}</caption><thead><tr>`;
  for (const [i, column] of columns.entries())
    html += `<th scope="col"${numeric.includes(i) ? ' class="number"' : ""}>${escape(column)}</th>`;
  html += "</tr></thead><tbody>";
  for (const row of rows) {
    html += `<tr><th scope="row">${escape(row[0])}</th>`;
    for (const [i, cell] of row.entries())
      if (i > 0)
        html += `<td${numeric.includes(i) ? ' class="number"' : ""}>${escape(cell)}</td>`;
    html += "</tr>";
  }
  return `${html}</tbody></table></div>`;
}

export function section(
  id: string,
  title: string,
  content: string,
  heading: "h2" | "h3" = "h2",
): string {
  return `<section><${heading} id="${escape(id)}" tabindex="-1">${escape(title)}</${heading}>${content}</section>`;
}

const styles = `
:root{color-scheme:light;--ink:#152229;--muted:#44575e;--accent:#09665e;--rule:#cbd7d8;--wash:#f3f8f7}
*{box-sizing:border-box}
body{margin:0;background:#fff;color:var(--ink);font:1rem/1.5 "Segoe UI","Helvetica Neue","Liberation Sans",system-ui,sans-serif;overflow-wrap:anywhere}
.letter{max-inline-size:59rem;margin-inline:auto;padding:1.5rem clamp(1rem,4vw,2rem) 3rem}
.letter.comparison{max-inline-size:72rem}
a{color:var(--accent);font-weight:700;text-decoration:underline;text-underline-offset:.18em}
a:hover{text-decoration-thickness:2px}
:focus-visible{outline:3px solid var(--accent);outline-offset:3px}
.skip{position:fixed;z-index:1;inset-block-start:.75rem;inset-inline-start:.75rem;background:#fff;padding:.5rem .75rem}
.skip:not(:focus){clip-path:inset(50%)}
header{display:flex;align-items:baseline;justify-content:space-between;gap:.25rem 1rem;flex-wrap:wrap;border-block-end:1px solid var(--rule);padding-block-end:.8rem;margin-block-end:1.5rem}
header p{margin:0}
.brand{font-weight:700;color:var(--accent)}
.classification,.support,.scope,.print-help{color:var(--muted)}
h1,h2,h3{margin:0 0 .5rem;font-weight:700;line-height:1.2;text-wrap:balance;scroll-margin-block-start:1rem}
h1{font-size:clamp(1.8rem,4vw,2.25rem);letter-spacing:-.025em}
h2,h3{font-size:1.25rem}
p,ul,dl{margin:.55rem 0 .85rem}
p{max-inline-size:75ch}
.proposal{font-weight:700}
.scope{display:flex;flex-wrap:wrap;gap:0 1.25rem;margin-block:.65rem 1rem}
.scope p{margin:0}
.notice{padding:.65rem .8rem;background:var(--wash)}
.facts,.context{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,11rem),1fr));gap:.5rem 1rem}
dt{font-weight:700}
dd{margin:0}
section{margin-block-start:1.4rem;padding-block-start:.85rem;border-block-start:1px solid var(--rule)}
section section{border:0;margin-block-start:1rem;padding:0}
nav ul{list-style:none;padding:0;display:flex;flex-wrap:wrap;gap:0 1.25rem}
nav a,.detail-links a,.section-return a{display:inline-flex;align-items:center;min-block-size:2rem}
.detail-links{display:flex;gap:0 1rem;flex-wrap:wrap}
.print-help{border-block-start:1px solid var(--rule);padding-block-start:.65rem}
.table-scroll{overflow-x:auto;margin-block:.7rem .9rem}
table{border-collapse:collapse;width:100%}
caption{text-align:start;font-weight:700;padding-block-end:.4rem}
th,td{vertical-align:top;text-align:start;border-block-end:1px solid var(--rule);padding:.38rem .55rem}
th:first-child,td:first-child{padding-inline-start:0}
th:last-child,td:last-child{padding-inline-end:0}
thead{color:var(--muted)}
.number{text-align:end}
.number,.actions strong{font-variant-numeric:tabular-nums}
.measure{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:.3rem .75rem}
.direct-track{max-inline-size:100%;stroke:var(--rule);stroke-width:6;fill:none}
.direct-fill{stroke:var(--accent)}
.direct-table tbody tr:last-child strong{color:var(--accent)}
.actions{list-style:none;padding:0;margin-block:.2rem .7rem}
.actions li{display:grid;grid-template-columns:minmax(6rem,.75fr) minmax(0,1.65fr) minmax(0,2fr);gap:.15rem 1rem;padding-block:.55rem;border-block-end:1px solid var(--rule)}
code{font:inherit;font-family:ui-monospace,monospace}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--wash);padding:.7rem .85rem}
@media screen and (max-width:40rem){
  .letter{padding-block-start:1rem}
  header{margin-block-end:1.1rem}
  .actions li{grid-template-columns:1fr}
  .direct-track{display:none}
}
@media (forced-colors:active){
  .direct-track{stroke:GrayText;forced-color-adjust:none}
  .direct-fill{stroke:CanvasText}
}
@media print{
  @page{margin:14mm}
  body{background:#fff;color:#000;font-size:11pt;line-height:1.35;orphans:2;widows:2}
  .letter{max-inline-size:none;padding:0}
  .skip,nav,.section-return,.detail-links,.print-help{display:none}
  header{margin-block-end:1rem}
  section{margin-block-start:.95rem;padding-block-start:.6rem}
  p,ul,dl{margin-block:.4rem .65rem}
  .actions li{padding-block:.42rem}
  h1{font-size:22pt}
  h2,h3{font-size:14pt}
  h1,h2,h3,caption,dt{break-after:avoid}
  .actions li,.facts>div,.context>div,tr{break-inside:avoid}
  .table-scroll{overflow:visible}
  table{table-layout:fixed;font-size:9.5pt}
  .direct-table{font-size:11pt}
  th,td{padding:.25rem .38rem}
  thead{display:table-header-group}
  a,.brand,.classification,.support,.scope,thead,.direct-table tbody tr:last-child strong{color:#000}
  .direct-fill{stroke:#000}
}
`;

export function reportDocument(
  title: string,
  classification: string,
  body: string,
  width: "letter" | "comparison" = "letter",
): string {
  const styleHash = createHash("sha256").update(styles).digest("base64");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'sha256-${styleHash}'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} | LatchMap</title><style>${styles}</style></head>
<body><div class="letter${width === "comparison" ? " comparison" : ""}"><a class="skip" href="#main">Skip to main content</a>
<header><p class="brand">LatchMap</p><p class="classification">${escape(classification)}</p></header>
<main id="main" tabindex="-1">${body}</main>
</div></body></html>
`;
}
