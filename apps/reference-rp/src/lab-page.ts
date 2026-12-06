import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const clientPath = "/lab-client.mjs";
export const labClient = readFileSync(
  new URL(`.${clientPath}`, import.meta.url),
);
const clientHash = createHash("sha256").update(labClient).digest("base64");

const style = `
:root{color-scheme:light;background:#fff9ee;color:#192638;font:100%/1.5 system-ui,sans-serif}
body{margin:0 auto;padding:1rem 0;max-width:45rem;width:calc(100% - 2rem);font-size:1.125rem;line-height:1.75rem;overflow-wrap:anywhere}
a{display:block;color:#0d5b52;font-size:1rem;line-height:1.5rem;font-weight:600;text-underline-offset:.15em}
:focus-visible{outline:3px solid #5c3678;outline-offset:2px}
header{border-bottom:2px solid #192638;padding:0 0 1rem;margin:1rem 0}
header p{margin:0}
.brand,h1{font-family:Georgia,serif;font-weight:500}
.brand{font-size:1.625rem;line-height:2.125rem}
h1{font-size:2rem;line-height:1.25;margin:0}
.label{color:#495a70;font-size:1rem;line-height:1.5rem;font-weight:600}
.eyebrow{color:#0d5b52;font-size:1rem;line-height:1.5rem;font-weight:600}
main p{margin:.25rem 0 1rem}
main .eyebrow{margin:0 0 .25rem}
button,input{box-sizing:border-box;width:100%;min-height:3rem;font:inherit}
button{border:1px solid #0d5b52;background:#0d5b52;color:white;font-weight:600;font-size:1rem;padding:.5rem 1rem;cursor:pointer}
button:disabled{cursor:default;background:#495a70;border-color:#495a70}
button.secondary{background:white;color:#0d5b52}
input{border:1px solid #6f7986;background:white;color:inherit;padding:.5rem}
.actions,form{display:grid;gap:1rem}
.message{background:white;border:1px solid #6f7986;border-left-width:.25rem;font-size:1rem;line-height:1.5;padding:1rem}
.refusal{border-left-color:#943642}
button.danger{background:#943642;border-color:#943642}
fieldset{min-width:0;margin:0 0 1rem;padding:.5rem 1rem;border:1px solid #6f7986;background:white}
legend{font-size:1rem;font-weight:600}
.choice{display:flex;align-items:center;gap:.75rem;min-height:3rem;cursor:pointer}
.choice input{flex:none;width:1.25rem;min-height:1.25rem;margin:0;accent-color:#0d5b52}
@media(min-width:46rem){
  body{padding-block:1.5rem}
  header{display:grid;grid-template-columns:14.875rem 1fr;gap:1rem;align-items:center}
  h1{font-size:2.5rem;line-height:1.2}
  button{width:auto;min-width:15rem;justify-self:start}
}
table{width:100%;border:1px solid #6f7986;border-collapse:collapse;font-size:1rem;line-height:1.5;table-layout:fixed;margin-bottom:1rem}
caption{text-align:left;color:#495a70;font-weight:600;padding-bottom:.25rem}
thead,tbody{background:white}
thead th:first-child{width:41%}
th,td{text-align:left;vertical-align:top;border-bottom:1px solid #6f7986;padding:.5rem 1rem}
.cell-label{display:none}
@media(max-width:30rem){
  table{border:0}
  table,caption,tbody,tr,th,td{display:block}
  thead{position:absolute;width:1px;height:1px;clip-path:inset(50%);overflow:hidden}
  tbody{background:transparent}
  tr{background:white;border:1px solid #6f7986;padding:.5rem 1rem}
  tr+tr{margin-top:.5rem}
  th,td{border:0;padding:0}
  th{font-size:1.125rem;line-height:1.75rem}
  td{color:#495a70;margin-top:.25rem}
  .cell-label{display:inline;font-weight:400}
}
footer{font-size:1rem;line-height:1.5rem;color:#495a70;border-top:1px solid #6f7986;margin-top:1rem;padding-top:1rem}
`;

const styleHash = createHash("sha256").update(style).digest("base64");
export const labPageCsp = `default-src 'none'; script-src 'sha256-${clientHash}'; connect-src 'self'; style-src 'sha256-${styleHash}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;

function page(heading: string, description: string, content = ""): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${heading} | LatchMap</title>
<style>${style}</style>
<script type="module" src="${clientPath}" integrity="sha256-${clientHash}"></script>
</head>
<body>
<a href="#main">Skip to main content</a>
<header><p class="brand">LatchMap</p><p class="label">Test account</p></header>
<main id="main" tabindex="-1">
<p class="eyebrow">Paper Mill · Illustrative lab</p>
<h1 tabindex="-1">${heading}</h1>
<div id="view"><p>${description}</p>${content}</div>
<noscript><p>Enable JavaScript to use this local lab.</p></noscript>
</main>
<footer>Local lab · Synthetic accounts only</footer>
</body>
</html>
`;
}

export const labPage = page(
  "Sign in to Paper Mill",
  "Use only a synthetic test account in this local lab.",
  '<button type="button" disabled>Sign in with a passkey</button>',
);
export const labSetupPage = page("Set up Paper Mill", "Checking your session.");
