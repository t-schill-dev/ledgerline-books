# QA database schema ("test")

QA and production share one Supabase project. This folder holds a copy of the database for QA, in its
own Postgres schema called `test`, so QA data never mixes with production data in `public`.

The files are generated from `supabase/migrations/` by `node scripts/make-test-schema.mjs`. Do not edit
them. CI-style check: `node scripts/make-test-schema.mjs --check`. The database tests run them too
(`npm run test:db`).

## One-time setup (the owner does this by hand; nothing here is applied automatically)

1. Supabase SQL editor: paste and run `all.sql` once. It creates the `test` schema with the same
   tables, functions and security rules, and gives existing logins a profile.
2. Supabase, Project settings > API > Exposed schemas: add `test` next to `public`.
3. QA only: set `SUPABASE_SCHEMA` to `test` on the `ledgerline-ai-qa` Worker (variable), and as a
   build variable on the `ledgerline-books-qa` build. Leave it empty on production.
4. Open the QA app and sign in. You start with an empty business: run Setup again. Plaid sandbox
   connections, bank tokens, MCP tokens and files made in QA now live in `test`.

## Later migrations

After a new file is added to `supabase/migrations/`, run `node scripts/make-test-schema.mjs`, commit the
new `test-schema` file, and run just that numbered file in the SQL editor (not `all.sql` again).

## What stays shared

- Sign-in users (`auth.users`). A new login gets a profile in both schemas.
- The `files` storage bucket. QA files are kept apart by business id, which differs between schemas.
- The Supabase keys, so a QA mistake in SQL that names `public` could still reach production. Leave
  the QA Workers pointed at `test` and never paste the production schema name into QA settings.
