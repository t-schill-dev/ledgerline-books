# Ledgerline Books

Bookkeeping for a single-owner service business: income and expense tracking with Schedule C categories, a review queue, rules, CSV import, document filing, a dashboard with a 2026 tax estimate, and weekly backups. Built from the _Bookkeeping Software Analysis_ in the owner's Google Drive.

## Part of the business hub

Since 25 November 2026 Ledgerline is the **Books** part of the business hub, but it stays its own app with its own database. The plan is in the [business hub plan](https://github.com/t-schill-dev/trts-client-portal-web/blob/uat/docs/business-hub-plan.md) (sections 6 and 7). Planned here, not built yet:

- Read-only summary and transactions views, plus a read-only database user that the hub uses to show them to the owner.
- Two-step sign-in (authenticator), asked before settings, details or any change, and a one-time sign-in pass from the hub.
- A second user: the assistant, with full access and their own login, so a members list with owner and assistant roles replaces the single-owner access rules.
- The hub's client ID on customer payees, so income can be matched to a client.

## People with access

The owner can give an **assistant** full access to the books through the assistant's own login (Settings → People with access). Nobody shares a password.

- Invite: the owner enters an email address. Ledgerline does not send email; the owner first adds the assistant's login in the Supabase dashboard (Authentication, Users, Add user), because the app has no sign-up, then tells them to sign in with exactly that address. The assistant then sees the invitation and accepts it. Invitations last 14 days and the owner can cancel them. The address must match the confirmed login email, so check it for typos.
- Assistants can read and change everything in the books: transactions, accounts, files, rules, categories, mileage, reports, imports, and the files in storage. They can read the owner's tax profile (the estimate needs it).
- Only the owner can change the business and tax settings, see backups, invite or remove people, or delete the business. An assistant can leave on their own. Removing someone ends their access immediately.
- Each person manages their own password and two-step sign-in. The audit log records who made each change (user id and role: owner or assistant).
- The owner row is created automatically and can't be removed. The database rules are in `supabase/migrations/20261212000003_roles.sql` and tested in `supabase/tests/rls_roles_test.sql`.
- Hub sign-in: access is tied to the person's login (user id), not to how they signed in, so a one-time sign-in pass from the business hub works for the owner or an assistant alike once that link is agreed.

## Two-step sign-in

Settings → Two-step sign-in adds an authenticator app (any TOTP app) using Supabase Auth MFA. Once it is on, the password alone opens nothing: the app asks for the 6-digit code on the sign-in page, and the database refuses every read and write from a session that has not passed the code check (restrictive policies from `20261212000002_recovery_codes.sql`). Demo mode shows an explanation instead, because it has no login.

Setup shows a QR picture and the key to type by hand. Both come straight from Supabase's enroll response; nothing is sent to a third-party QR service. Turning it on also makes 8 recovery codes. Only salted hashes are stored.

**Lost phone, you have a recovery code.** On the sign-in page choose "I lost my authenticator app" and enter a code. Supabase cannot start a code-verified session without the authenticator, so a right code _turns the authenticator off_ for that login (and deletes the other codes). You are then in with your password and Settings asks you to set it up again. Each code works once. Whoever holds your password and a recovery code can get in, so keep the codes in a password manager.

**Lost phone, no recovery code (owner steps in the Supabase dashboard).** Open Authentication → Users, pick the user, and remove their MFA factor ("Remove MFA factors" in the user's menu on current dashboards; the wording can change). If your dashboard has no such button, run `delete from auth.mfa_factors where user_id = '<the user id>';` in the SQL editor. The user then signs in with the password only and sets 2FA up again. Sessions already signed in on other devices keep working until they expire, so change the password too if the phone was stolen.

## Stack

| Layer                  | Tool                                                                                                                                                                    |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Front end              | Angular 22 (standalone components, signals)                                                                                                                             |
| Hosting                | Cloudflare Workers static assets (`wrangler.jsonc`, single-page-app routing)                                                                                            |
| Database, login, files | Supabase: Postgres with row-level security, Auth, Storage                                                                                                               |
| Backups                | GitHub Actions weekly `pg_dump`                                                                                                                                         |
| AI help                | Optional, off by default: a Cloudflare Worker in `worker/` calls Claude. See [docs/claude-features.md](docs/claude-features.md). Rules and past matches work without it |

## Run it

Needs Node 22.22.3+ or 24.

```bash
npm install
npm start          # http://localhost:4200
npm test           # unit tests
npm run test:db    # applies migrations to a throwaway Postgres 16 and runs RLS tests
```

The app connects to the Supabase project in `config/supabase.json` (URL and publishable key; both are public by design and row-level security protects the data). `SUPABASE_URL` / `SUPABASE_ANON_KEY` environment variables override it. Run with `DEMO=1` (for example `DEMO=1 npm start`) for **demo mode**: everything is stored in your browser (localStorage and IndexedDB) and nothing leaves your computer.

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
- Variables: none needed; the Supabase URL and key come from `config/supabase.json`. Node 24 comes from `.node-version`.

Set the production branch to `main`. To keep previews private, turn on Cloudflare Access for the Worker's preview URLs.

## Backups

`.github/workflows/backup.yml` runs every Sunday. It dumps the database with `pg_dump`, encrypts the file with your passphrase (AES-256), checks that it decrypts, and uploads it to a private Cloudflare R2 bucket. The first Sunday of each month is kept as a monthly copy for about 13 months. Weekly copies are kept for 8 weeks. Each run is listed under Settings → Backups. Scheduled runs only start once the workflow is on `main`. Before that, use **Actions → Backup → Run workflow**.

Setup, once:

1. In Cloudflare, go to **R2** and create a bucket such as `ledgerline-backups`. Leave public access off.
2. Under **R2 → Manage API tokens**, create a token with _Object Read & Write_ on that bucket only.
3. In GitHub, go to **Settings → Secrets and variables → Actions** and add these secrets:
   - `SUPABASE_DB_URL`: Supabase → Project Settings → Database → Connection string (session pooler URI, with the password)
   - `BACKUP_PASSPHRASE`: a long random passphrase. Keep a copy in your password manager. Without it the backups can't be opened.
   - `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`

Until the secrets exist, the workflow skips with a warning instead of failing. To change how long copies are kept, add the repository variables `BACKUP_KEEP_WEEKLY_DAYS` (default 56), `BACKUP_KEEP_MONTHLY_DAYS` (400) or `BACKUP_KEEP_MANUAL_DAYS` (90).

Restore a backup:

```sh
aws s3 cp s3://$R2_BUCKET/weekly/<file>.dump.gpg . --endpoint-url https://$R2_ACCOUNT_ID.r2.cloudflarestorage.com
gpg --decrypt <file>.dump.gpg > ledgerline.dump
pg_restore --list ledgerline.dump | head          # look before restoring
pg_restore --clean --if-exists --no-owner -d "$SUPABASE_DB_URL" ledgerline.dump
```

To prove a backup restores, follow `docs/restore-test.md` (Actions → Restore test). A failed or missing backup sends an alert; see the same document for the email setup.

Receipts and statements in Supabase Storage aren't in the database dump. Download them from Files → Download all (.zip).

## Branches

- `main`: production
- `uat`: user acceptance testing; feature branches merge here first
- `feature/*`: one per feature, opened as a pull request into `uat`

## Database

`supabase/migrations/` holds the schema (20 tables), security (RLS policies, audit log, closed-period and hard-delete protection, storage bucket), and seed data (41 recommended categories mapped to Schedule C lines and the 2026 IRS figures). The full column reference is in the _Bookkeeping Software Database Schema_ Google Sheet.
