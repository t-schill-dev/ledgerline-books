// Checks the built app against public/_headers: no inline scripts or event handlers
// (the policy blocks them), and every web address the build mentions is allowed.
// Run after `npm run build`: node scripts/check-csp.mjs
import { readdirSync, readFileSync } from 'node:fs';

const dist = new URL('../dist/ledgerline-books/browser/', import.meta.url);
const headers = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8');
const csp = /Content-Security-Policy:\s*(.+)/.exec(headers)?.[1] ?? '';
const problems = [];

const html = readFileSync(new URL('index.html', dist), 'utf8');
for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
  if (!/\bsrc=/.test(m[1]) || m[2].trim())
    problems.push(`inline script in index.html: ${m[2].trim().slice(0, 60)}`);
}
for (const m of html.matchAll(/\son[a-z]+="[^"]*"/g))
  problems.push(`inline event handler in index.html: ${m[0].trim()}`);
if (/javascript:/i.test(html)) problems.push('javascript: URL in index.html');

const directive = (name) => (new RegExp(`${name} ([^;]*)`).exec(csp)?.[1] ?? '').split(/\s+/);
const allowed = new Set(
  ['script-src', 'style-src', 'font-src', 'img-src', 'connect-src', 'frame-src'].flatMap(directive),
);
// Web addresses in the files that load in the browser, other than XML namespaces and docs links.
const ignore = /^(https?:\/\/(www\.w3\.org|angular\.dev|github\.com|localhost|fake)|https?:\/\/$)/;
for (const f of [...readdirSync(dist)].filter((n) => /\.(js|css|html)$/.test(n))) {
  const text = readFileSync(new URL(f, dist), 'utf8');
  for (const m of text.matchAll(/https?:\/\/[a-z0-9.-]+/gi)) {
    if (ignore.test(m[0])) continue;
    if (!allowed.has(m[0]) && !allowed.has(m[0].replace('http', 'ws')))
      problems.push(`${f}: ${m[0]} is not in the policy`);
  }
}
for (const need of ["default-src 'self'", "frame-ancestors 'none'", "object-src 'none'"]) {
  if (!csp.includes(need)) problems.push(`policy is missing ${need}`);
}
if (/script-src[^;]*'unsafe-(inline|eval)'/.test(csp))
  problems.push('script-src allows inline or eval');

if (problems.length) {
  console.error([...new Set(problems)].join('\n'));
  process.exit(1);
}
console.log('Build output fits the content security policy.');
