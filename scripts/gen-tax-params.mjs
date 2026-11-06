// Builds src/app/data/tax-parameters.generated.json from the tax_parameters rows in
// supabase/migrations, in migration order (a later row replaces an earlier one with
// the same year, code and filing status). The database is the source of truth; this
// copy only feeds demo mode and the unit tests. Do not edit or commit the output.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';

const dir = new URL('../supabase/migrations/', import.meta.url);
const COLS = ['tax_year', 'code', 'filing_status', 'value', 'value_text'];

/** Splits "(a, 'b', null), (...)" into rows of JS values; handles '' escapes. */
function tuples(text) {
  const rows = [];
  let i = 0;
  while ((i = text.indexOf('(', i)) >= 0) {
    const row = [];
    i++;
    for (;;) {
      while (/\s/.test(text[i])) i++;
      if (text[i] === "'") {
        let s = '';
        for (i++; ; i++) {
          if (text[i] === "'" && text[i + 1] === "'") ((s += "'"), i++);
          else if (text[i] === "'") break;
          else s += text[i];
        }
        row.push(s);
        i++;
      } else {
        const m = /^[^,)]+/.exec(text.slice(i));
        const raw = m[0].trim();
        row.push(raw.toLowerCase() === 'null' ? null : Number(raw));
        i += m[0].length;
      }
      while (/\s/.test(text[i])) i++;
      if (text[i] === ',') i++;
      else if (text[i] === ')') {
        i++;
        break;
      } else throw new Error(`Unexpected "${text[i]}" in tax_parameters values`);
    }
    rows.push(row);
  }
  return rows;
}

const byKey = new Map();
for (const file of readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort()) {
  const sql = readFileSync(new URL(file, dir), 'utf8');
  const re = /insert\s+into\s+public\.tax_parameters\s*\(([^)]*)\)\s*values([\s\S]*?);/gi;
  for (const m of sql.matchAll(re)) {
    const cols = m[1].split(',').map((c) => c.trim());
    const body = m[2].replace(/\bon\s+conflict[\s\S]*$/i, '');
    for (const t of tuples(body)) {
      const row = Object.fromEntries(cols.map((c, k) => [c, t[k]]));
      const out = Object.fromEntries(
        COLS.map((c) => [c, row[c] ?? (c === 'filing_status' ? 'all' : null)]),
      );
      byKey.set(`${out.tax_year}|${out.code}|${out.filing_status}`, out);
    }
  }
}
const rows = [...byKey.values()];
if (!rows.length) throw new Error('No tax_parameters rows found in supabase/migrations');
mkdirSync(new URL('../src/app/data/', import.meta.url), { recursive: true });
writeFileSync(
  new URL('../src/app/data/tax-parameters.generated.json', import.meta.url),
  JSON.stringify(rows, null, 1) + '\n',
);
console.log(`Tax parameters: ${rows.length} rows from migrations`);
