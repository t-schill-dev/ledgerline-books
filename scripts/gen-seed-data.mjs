// Builds the reference data that demo mode and the unit tests use, from the seed rows
// in supabase/migrations, in migration order:
//   src/app/data/tax-parameters.generated.json  (a later row replaces an earlier one
//     with the same year, code and filing status)
//   src/app/data/categories.generated.json      (system categories and the catalogue)
// The database is the source of truth. Do not edit or commit the output.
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
        const raw = m[0].trim().toLowerCase();
        row.push(
          raw === 'null' ? null : raw === 'true' ? true : raw === 'false' ? false : Number(raw),
        );
        i += m[0].length;
      }
      while (/\s/.test(text[i])) i++;
      if (text[i] === ',') i++;
      else if (text[i] === ')') {
        i++;
        break;
      } else throw new Error(`Unexpected "${text[i]}" in insert values`);
    }
    rows.push(row);
  }
  return rows;
}

const files = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, dir), 'utf8'));

/** The text from `from` up to the first semicolon outside a quoted string. */
function statementEnd(sql, from) {
  let quoted = false;
  for (let i = from; i < sql.length; i++) {
    if (sql[i] === "'") quoted = !quoted;
    else if (sql[i] === ';' && !quoted) return sql.slice(from, i);
  }
  return sql.slice(from);
}

/** Every row inserted into a table across the migrations, as objects. */
function inserted(table) {
  const re = new RegExp(`insert\\s+into\\s+public\\.${table}\\s*\\(([^)]*)\\)\\s*values`, 'gi');
  const out = [];
  for (const sql of files)
    for (const m of sql.matchAll(re)) {
      const cols = m[1].split(',').map((c) => c.trim());
      const body = statementEnd(sql, m.index + m[0].length).replace(/\bon\s+conflict[\s\S]*$/i, '');
      for (const t of tuples(body)) out.push(Object.fromEntries(cols.map((c, k) => [c, t[k]])));
    }
  return out;
}

const byKey = new Map();
for (const row of inserted('tax_parameters')) {
  const out = Object.fromEntries(
    COLS.map((c) => [c, row[c] ?? (c === 'filing_status' ? 'all' : null)]),
  );
  byKey.set(`${out.tax_year}|${out.code}|${out.filing_status}`, out);
}
const rows = [...byKey.values()];
if (!rows.length) throw new Error('No tax_parameters rows found in supabase/migrations');

/** Column defaults from the categories table. */
const CATEGORY_DEFAULTS = {
  business_id: null,
  parent_id: null,
  code: null,
  form_1120s_line: null,
  schedule_c_line: null,
  deductible_pct: 100,
  default_business_use_pct: 100,
  is_system: false,
  is_active: true,
  is_default: true,
  sort_order: null,
  notes: null,
};
const categories = new Map();
for (const row of inserted('categories'))
  if (!categories.has(row.id)) categories.set(row.id, { ...CATEGORY_DEFAULTS, ...row });
if (!categories.size) throw new Error('No categories rows found in supabase/migrations');

const out = (name) => new URL(`../src/app/data/${name}`, import.meta.url);
mkdirSync(new URL('../src/app/data/', import.meta.url), { recursive: true });
writeFileSync(out('tax-parameters.generated.json'), JSON.stringify(rows, null, 1) + '\n');
writeFileSync(
  out('categories.generated.json'),
  JSON.stringify([...categories.values()], null, 1) + '\n',
);
console.log(`Seed data: ${rows.length} tax figures, ${categories.size} categories from migrations`);
