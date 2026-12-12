# Restore test

A backup only counts if it can be restored. This test proves it without touching the live database.

## What it does

1. Finds the newest backup in the R2 bucket and downloads it.
2. Decrypts it with `BACKUP_PASSPHRASE`.
3. Reads the dump's table list (`pg_restore --list`).
4. Restores the dump into an empty scratch Postgres.
5. Counts the rows of every table in the dump itself and in the restored copy. Every table must match.
6. Prints one SQL line that records the test date. You run it by hand.

The script is `scripts/restore-test.sh`. It refuses to restore into `SUPABASE_DB_URL`, and refuses a scratch database that already has tables.

## Option A: run it in GitHub (easiest)

1. Open **Actions → Restore test → Run workflow**.
2. Leave "sample" off to test your real newest backup. Turn it on to check the test itself with a small made-up dump (no secrets needed).
3. The workflow starts a throwaway Postgres container, restores into it, and prints a table of row counts. A green run means every table matched.
4. Open the run summary and copy the `update public.backups ...` line. Paste it in the Supabase SQL editor and run it. Settings → Backups then shows "Restore last tested".

It needs the same secrets as the backup (`BACKUP_PASSPHRASE`, `R2_*`). It needs no database secret.

## Option B: run it on your computer

You need PostgreSQL 15 or newer tools (`initdb`, `pg_restore`, `psql`) and `gpg`. For R2 you also need the AWS CLI.

```sh
# Check the script itself with a generated sample dump (no secrets):
scripts/restore-test.sh --sample

# Test a dump you already downloaded:
BACKUP_PASSPHRASE=... scripts/restore-test.sh --dump ledgerline-weekly-2026-12-13T0717Z.dump.gpg

# Test the newest backup in R2:
BACKUP_PASSPHRASE=... R2_ACCOUNT_ID=... R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... R2_BUCKET=... \
  scripts/restore-test.sh
```

By default it starts a temporary Postgres on your machine and deletes it when it finishes. (On Linux, `initdb` will not run as root.) To restore into a scratch database you made yourself, such as a free scratch Supabase project, set `RESTORE_DB_URL` to its connection string. Never use the live project's URL.

## Reading the result

- `RESTORE TEST PASSED` means every table has the same number of rows as the dump.
- A few `pg_restore` errors are normal on a plain Postgres, for example `schema "public" already exists` or messages about Supabase's own roles. The row counts decide the result.
- `MISMATCH` or `missing` lines mean a table did not restore. Do not record the test. Keep the dump and ask for help.

## Recording the test

The script does not write to the live database. It prints a line like this:

```sql
update public.backups set restore_tested_at = now() where file_name = 'ledgerline-weekly-2026-12-13T0717Z.dump.gpg' and status = 'success';
```

Run it in the Supabase SQL editor. If you would rather the script do it, pass `--record` and set `RECORD_DB_URL` to the live connection string.

## How often

Run it once now, then after any change to the backup job, and about every three months.

## What is not covered

Receipts and statements in Supabase Storage are not in the database dump. The test checks that the storage tables restore, not the files themselves. Download the files with Files → Download all (.zip).

## Alerts

`backup.yml` sends an alert when a run fails or cannot start. `backup-check.yml` runs daily and alerts when the newest successful backup is more than 9 days old or the database cannot be reached. Alerts use email through Resend when the secret `RESEND_API_KEY` and the variable `ALERT_EMAIL` are set (optional variable `ALERT_FROM`, a sender on a domain you verified in Resend). Without them, the workflows open a GitHub issue instead. Scheduled runs only start once the workflows are on `main`.
