import { createHash } from "node:crypto";

const style = `
:root{color-scheme:light;background:#fff9ee;color:#192638;font:1.125rem/1.55 system-ui,sans-serif}
body{margin:0 auto;padding:1rem;max-width:43rem;overflow-wrap:anywhere}
a{color:#0d5b52;font-weight:600;text-underline-offset:.15em}
:focus-visible{outline:3px solid #5c3678;outline-offset:2px}
header{border-bottom:2px solid #192638;padding:.5rem 0 1rem;margin-bottom:1rem}
header p{margin:0}
.brand,h1{font-family:Georgia,serif;font-weight:500;line-height:1.25}
.brand{font-size:1.625rem}
h1{font-size:2rem;margin:0}
.label{color:#495a70;font-size:1rem;font-weight:600}
.eyebrow{color:#0d5b52;font-size:1rem;font-weight:600;margin:0 0 .25rem}
.status{display:inline-flex;align-items:center;min-height:3rem;padding:0 1rem;background:#0d5b52;color:white}
footer{font-size:1rem;color:#495a70;border-top:1px solid #6f7986;margin-top:1rem;padding-top:.75rem}
`;

const styleHash = createHash("sha256").update(style).digest("base64");
export const labPageCsp = `default-src 'none'; connect-src 'self'; style-src 'sha256-${styleHash}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;

export const labPage = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Paper Mill reference lab | LatchMap</title>
<style>${style}</style>
</head>
<body>
<a href="#main">Skip to main content</a>
<header><p class="brand">LatchMap</p><p class="label">Local lab</p></header>
<main id="main" tabindex="-1">
<p class="eyebrow">Paper Mill · Synthetic data</p>
<h1>Reference lab</h1>
<p>Use only synthetic test data and a disposable browser profile.</p>
<a class="status" href="/healthz">Check lab status</a>
</main>
<footer>This page does not start a passkey prompt.</footer>
</body>
</html>
`;
