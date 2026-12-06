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
:root{color-scheme:light;--paper:#fff9ee;--panel:#fff;--ink:#192638;--secondary:#495a70;--teal:#0d5b52;--plum:#5c3678;--amber:#7b3f0c;--red:#943642;--rule:#6f7986}
*{box-sizing:border-box}
body{background:var(--paper);color:var(--ink);font:1.125rem/1.5556 system-ui,sans-serif;margin:0;overflow-wrap:anywhere}
.letter{max-inline-size:45rem;margin-inline:auto;padding-block:1.5rem 2rem;width:calc(100% - 4rem)}
.letter.comparison{max-inline-size:70rem}
a{color:var(--teal);font-weight:600;text-decoration:underline;text-underline-offset:.15em}
:focus-visible{outline:3px solid var(--plum);outline-offset:2px}
.skip{display:inline-flex;align-items:center;min-block-size:3rem;font-size:1rem}
header{display:flex;gap:.5rem 1rem;justify-content:space-between;align-items:baseline;flex-wrap:wrap;border-block-end:2px solid var(--ink);padding-block-end:.875rem;margin-block-end:1rem}
.brand{font:1.625rem/1.3 Georgia,serif;margin:0}
.classification,.support,.eyebrow,figcaption{font-size:1rem;line-height:1.5;color:var(--secondary)}
.classification{font-weight:600;margin:0}
.eyebrow{color:var(--plum);font-weight:600;margin-block:1rem .25rem}
h1,h2,h3{font-family:Georgia,serif;font-weight:500;line-height:1.25;margin-block:0 .5rem}
h1{font-size:2.5rem;line-height:1.2}
h2{font-size:1.625rem}
h3{font-size:1.25rem}
p,ul,dl{margin-block:.5rem 1rem}
.facts,.context{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,11rem),1fr));gap:.5rem 1rem;margin-block:.5rem 1rem;font-size:1rem;line-height:1.5}
dt{font-weight:600;color:var(--secondary)}
dd{margin:0}
.headline{display:flex;flex-wrap:wrap;align-items:baseline;gap:0 1rem;font-weight:600;margin-block:1rem}
.headline strong{font-size:3.5rem;line-height:1.14;color:var(--teal)}
.outcome-count,.headline strong,.number{font-variant-numeric:tabular-nums}
.outcomes{list-style:none;margin:1rem 0;padding:0;display:grid;gap:1rem}
.outcome,.callout{border:1px solid var(--rule);background:var(--panel);padding:.875rem 1rem}
.outcome{display:grid;grid-template-columns:minmax(3.25rem,max-content) minmax(0,1fr);gap:1rem;align-items:start}
.outcome-count{font-size:2rem;font-weight:600;line-height:1.25;color:var(--teal)}
.outcome:nth-child(2) .outcome-count{color:var(--amber)}
.outcome:nth-child(3) .outcome-count{color:var(--red)}
.outcome:nth-child(4) .outcome-count{color:var(--plum)}
.outcome p,.callout p{margin-block:0 .25rem}
.outcome a,nav a{display:inline-flex;min-block-size:3rem;align-items:center;font-size:1rem}
.callout{border-inline-start:.25rem solid var(--amber)}
nav ul{list-style:none;padding:0;display:flex;gap:0 1.25rem;flex-wrap:wrap}
section{border-block-start:1px solid var(--rule);margin-block-start:1.5rem;padding-block-start:1rem}
section section{border:0;margin-block-start:1rem;padding:0}
.table-scroll{overflow-x:auto;margin-block:.75rem 1rem}
table{border-collapse:collapse;width:100%;font-size:1rem;line-height:1.5}
caption{text-align:start;font-weight:600;padding-block-end:.5rem}
th,td{vertical-align:top;text-align:start;border-block-end:1px solid var(--rule);padding:.5rem .625rem}
th{font-weight:600}
.number{text-align:end}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--panel);border:1px solid var(--rule);padding:1rem;font:1rem/1.5 ui-monospace,monospace}
figure{margin:1rem 0}
figure svg{display:block;width:100%;height:auto;color:var(--ink)}
.chart-line{fill:none;stroke:var(--teal);stroke-width:3}
.chart-range{fill:var(--teal);fill-opacity:.16;stroke:none}
.chart-axis{stroke:var(--rule);stroke-width:1}
footer{color:var(--secondary);border-block-start:1px solid var(--rule);margin-block-start:1.5rem;padding-block-start:.5rem;font-size:1rem}
@media (max-width:39rem){.letter{width:calc(100% - 2rem)}h1{font-size:2rem}.headline strong{font-size:3rem}.outcome{grid-template-columns:minmax(2rem,max-content) minmax(0,1fr);gap:.75rem}}
@media print{
  @page{margin:14mm}
  body{background:#fff;color:#000;font-size:11pt}
  .letter{width:100%;max-inline-size:none;padding:0}
  .skip,nav,.section-return{display:none}
  h1{font-size:23pt}h2{font-size:16pt}h3{font-size:12pt}
  h1,h2,h3,caption,dt{break-after:avoid}
  .outcome,.callout,figure,tr{break-inside:avoid}
  .table-scroll{overflow:visible}
  table{font-size:9.5pt}
  th,td{padding:.25rem .375rem}
  thead{display:table-header-group}
  a,.classification,.support,.eyebrow,.outcome-count,.headline strong,footer{color:#000}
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
<footer>Local, read-only report. This report does not change any accounts.</footer>
</div></body></html>
`;
}
