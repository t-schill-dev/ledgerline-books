# Ledgerline Books

Bookkeeping for a single-owner service business: income and expense tracking with Schedule C categories, a review queue, rules, CSV import, document filing, a dashboard with a 2026 tax estimate, and weekly backups. Built from the *Bookkeeping Software Analysis* in the owner's Google Drive.

## Stack

| Layer | Tool |
|---|---|
| Front end | Angular 22 (standalone components, signals) |
| Hosting | Cloudflare Workers static assets (`wrangler.jsonc`, single-page-app routing) |
| Database, login, files | Supabase: Postgres with row-level security, Auth, Storage |
| Backups | GitHub Actions weekly `pg_dump` |
| AI categorization | Pending. Rules and past matches only for now; no Claude API key needed |

## Run it

Needs Node 22.22.3+ or 24.

```bash
npm install
npm start          # http://localhost:4200
npm test           # unit tests
npm run test:db    # applies migrations to a throwaway Postgres 16 and runs RLS tests
```

Without Supabase settings the app runs in **demo mode**: everything is stored in your browser (localStorage and IndexedDB) and nothing leaves your computer.

## Connect Supabase

1. Create a free project at [supabase.com](https://supabase.com).
2. In the SQL editor, run the files in `supabase/migrations/` in order (or use `supabase db push` with the Supabase CLI).
3. Copy **Project URL** and **anon public key** from Project Settings → API.
4. Run with them set:

```bash
SUPABASE_URL=https://xxxx.supabase.co SUPABASE_ANON_KEY=eyJ... npm start
```

The anon key is safe in the browser because every table is protected by row-level security. Never put the **service role** key in the app.

## Deploy to Cloudflare

The app is served as static assets from a Cloudflare Worker (`wrangler.jsonc`). Connect the repository under **Workers & Pages → Create → Import a repository** with:

- Build command: `npm run build`
- Deploy command: `npx wrangler deploy`
- Non-production branch deploy command: `npx wrangler preview` (the default)
- Builds for non-production branches: on (gives `uat` its own preview URL)
- Variables: `SUPABASE_URL` and `SUPABASE_ANON_KEY` (leave them out to run in demo mode). Node 24 comes from `.node-version`.

Set the production branch to `main`. To keep previews private, turn on Cloudflare Access for the Worker's preview URLs.

## Branches

- `main`: production
- `uat`: user acceptance testing; feature branches merge here first
- `feature/*`: one per feature, opened as a pull request into `uat`

## Database

`supabase/migrations/` holds the schema (20 tables), security (RLS policies, audit log, closed-period and hard-delete protection, storage bucket), and seed data (41 recommended categories mapped to Schedule C lines and the 2026 IRS figures). The full column reference is in the *Bookkeeping Software Database Schema* Google Sheet.
