#!/usr/bin/env bash
# Proves a backup can be restored. Restores a dump into a scratch Postgres and checks
# that every table has the same number of rows as the dump holds.
#
# It never writes to the live database. By default it only prints the SQL that
# records the test (restore_tested_at); the owner runs that line by hand.
#
# Where the dump comes from (first match wins):
#   --sample           build a small sample dump from supabase/migrations (no secrets needed)
#   --dump FILE        a local .dump, or an encrypted .dump.gpg (needs BACKUP_PASSPHRASE)
#   (default)          the newest backup in R2 (needs BACKUP_PASSPHRASE, R2_ACCOUNT_ID,
#                      R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET)
#
# Where it restores to:
#   RESTORE_DB_URL     an empty scratch database (a throwaway Postgres or a scratch Supabase
#                      project). Refused if it points at SUPABASE_DB_URL.
#   (default)          a temporary Postgres started on this machine and removed afterwards.
#                      Needs initdb, pg_ctl, pg_dump, pg_restore, psql (PostgreSQL 15+).
#
# Other options:
#   --record           also write restore_tested_at, using RECORD_DB_URL (the live database
#                      URL). Off by default.
set -euo pipefail

MODE=r2 DUMP_ARG="" RECORD=0
while [ $# -gt 0 ]; do
  case "$1" in
    --sample) MODE=sample ;;
    --dump) MODE=file; DUMP_ARG=${2:?--dump needs a file}; shift ;;
    --record) RECORD=1 ;;
    -h|--help) sed -n '2,24p' "$0"; exit 0 ;;
    *) echo "Unknown option $1" >&2; exit 2 ;;
  esac
  shift
done

ROOT=$(cd "$(dirname "$0")/.." && pwd)
WORK=$(mktemp -d)
LOCAL_PG=""
cleanup() {
  [ -n "$LOCAL_PG" ] && pg_ctl -D "$LOCAL_PG" stop -m immediate >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

# Find PostgreSQL tools if they are not on PATH.
if ! command -v initdb >/dev/null || ! command -v pg_restore >/dev/null; then
  PGBIN=$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1 || true)
  [ -n "$PGBIN" ] && PATH="$PGBIN:$PATH"
fi
for t in psql pg_restore; do command -v "$t" >/dev/null || { echo "Missing $t" >&2; exit 2; }; done

# Starts a throwaway local Postgres and sets LOCAL_URL (admin database URL).
start_local_pg() {
  command -v initdb >/dev/null || { echo "Missing initdb. Install PostgreSQL 15+ or set RESTORE_DB_URL." >&2; exit 2; }
  LOCAL_PG="$WORK/pg"
  local port=${RESTORE_LOCAL_PORT:-54330}
  initdb -D "$LOCAL_PG" -U postgres -A trust >/dev/null
  pg_ctl -D "$LOCAL_PG" -o "-k $WORK -p $port -c listen_addresses=''" -w start >/dev/null
  LOCAL_URL="postgresql://postgres@%2F${WORK//\//%2F}:$port/postgres"
}

# ---- 1. get the dump -------------------------------------------------------
DUMP_NAME=""
case "$MODE" in
  sample)
    start_local_pg
    psql "$LOCAL_URL" -v ON_ERROR_STOP=1 -q -c 'create database sample_source' >/dev/null
    SRC="${LOCAL_URL%/postgres}/sample_source"
    psql "$SRC" -v ON_ERROR_STOP=1 -q -f "$ROOT/supabase/tests/stubs.sql" >/dev/null
    for f in "$ROOT"/supabase/migrations/*.sql; do psql "$SRC" -v ON_ERROR_STOP=1 -q -f "$f" >/dev/null; done
    # A few rows so the counts mean something.
    psql "$SRC" -v ON_ERROR_STOP=1 -q >/dev/null <<'SQL'
insert into auth.users (id) values ('00000000-0000-0000-0000-0000000000a1');
insert into public.businesses (id, owner_id, legal_name)
  values ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a1', 'Sample LLC');
insert into public.accounts (id, business_id, name, type)
  values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000b1', 'Checking', 'checking');
insert into public.transactions (business_id, account_id, txn_date, amount, description_raw)
  select '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000c1',
         date '2026-01-01' + g, -(g * 1.25), E'Line one\nwith a newline, tab\tand backslash \\'
  from generate_series(1, 25) g;
SQL
    pg_dump "$SRC" --format=custom --no-owner --no-privileges \
      --schema=public --schema=auth --schema=storage --file "$WORK/db.dump"
    DUMP_NAME="sample.dump"
    ;;
  file)
    [ -f "$DUMP_ARG" ] || { echo "No such file: $DUMP_ARG" >&2; exit 2; }
    DUMP_NAME=$(basename "$DUMP_ARG")
    if [[ "$DUMP_ARG" == *.gpg ]]; then
      : "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE is needed to decrypt}"
      gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt "$DUMP_ARG" \
        3<<<"$BACKUP_PASSPHRASE" > "$WORK/db.dump"
    else
      cp "$DUMP_ARG" "$WORK/db.dump"
    fi
    ;;
  r2)
    : "${BACKUP_PASSPHRASE:?}" "${R2_ACCOUNT_ID:?}" "${R2_ACCESS_KEY_ID:?}" "${R2_SECRET_ACCESS_KEY:?}" "${R2_BUCKET:?}"
    export AWS_ACCESS_KEY_ID=$R2_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY=$R2_SECRET_ACCESS_KEY AWS_DEFAULT_REGION=auto
    ENDPOINT="https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com"
    # Names look like ledgerline-<kind>-<UTC stamp>.dump.gpg, so the stamp sorts by time.
    KEY=$(aws s3 ls "s3://${R2_BUCKET}/" --recursive --endpoint-url "$ENDPOINT" \
      | awk '{print $4}' | grep -E '/ledgerline-[a-z]+-[0-9T:Z-]+\.dump\.gpg$' \
      | awk -F/ '{n=$NF; sub(/^ledgerline-[a-z]+-/, "", n); print n, $0}' | sort | tail -1 | cut -d' ' -f2)
    [ -n "$KEY" ] || { echo "No backups found in the bucket." >&2; exit 1; }
    DUMP_NAME=$(basename "$KEY")
    echo "Latest backup: $KEY"
    aws s3 cp "s3://${R2_BUCKET}/${KEY}" "$WORK/$DUMP_NAME" --endpoint-url "$ENDPOINT" --only-show-errors
    gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt "$WORK/$DUMP_NAME" \
      3<<<"$BACKUP_PASSPHRASE" > "$WORK/db.dump"
    ;;
esac

# ---- 2. read the dump's contents list -------------------------------------
pg_restore --list "$WORK/db.dump" > "$WORK/toc.txt"
grep 'TABLE DATA' "$WORK/toc.txt" | sed -E 's/^.*TABLE DATA ([^ ]+) ([^ ]+) .*$/\1.\2/' | sort > "$WORK/toc-tables.txt"
echo "Dump lists $(wc -l < "$WORK/toc-tables.txt") tables with data."
grep -qx 'public.transactions' "$WORK/toc-tables.txt" || { echo "FAIL: dump has no public.transactions" >&2; exit 1; }

# Rows per table as the dump holds them: count the lines of each COPY block.
pg_restore --data-only --file - "$WORK/db.dump" | awk '
  /^COPY / { t = $2; gsub(/"/, "", t); inblock = 1; n[t] = 0; next }
  inblock && /^\\\.$/ { inblock = 0; next }
  inblock { n[t]++ }
  END { for (t in n) print t, n[t] }' | sort > "$WORK/dump-counts.txt"

# ---- 3. restore into a scratch database -----------------------------------
if [ -n "${RESTORE_DB_URL:-}" ]; then
  TARGET=$RESTORE_DB_URL
  if [ -n "${SUPABASE_DB_URL:-}" ] && [ "$TARGET" = "$SUPABASE_DB_URL" ]; then
    echo "Refusing to restore into SUPABASE_DB_URL. Use a scratch database." >&2; exit 2
  fi
else
  [ -n "$LOCAL_PG" ] || start_local_pg
  psql "$LOCAL_URL" -v ON_ERROR_STOP=1 -q -c 'create database restore_scratch' >/dev/null
  TARGET="${LOCAL_URL%/postgres}/restore_scratch"
fi
existing=$(psql "$TARGET" -At -c "select count(*) from information_schema.tables where table_schema = 'public'")
if [ "$existing" != "0" ] && [ "${RESTORE_ALLOW_NONEMPTY:-0}" != "1" ]; then
  echo "The scratch database already has $existing tables in public. Use an empty one." >&2; exit 2
fi
# The roles the dump's policies mention.
psql "$TARGET" -v ON_ERROR_STOP=1 -q >/dev/null <<'SQL'
do $$ declare r text; begin
  foreach r in array array['anon','authenticated','service_role'] loop
    if not exists (select from pg_roles where rolname = r) then execute format('create role %I nologin', r); end if;
  end loop;
end $$;
SQL

echo "Restoring"
set +e
pg_restore --no-owner --no-privileges --dbname "$TARGET" "$WORK/db.dump" 2> "$WORK/restore-errors.txt"
set -e
errors=$(grep -c '^pg_restore: error' "$WORK/restore-errors.txt" || true)
echo "pg_restore reported $errors errors."
if [ "$errors" -gt 0 ]; then
  grep '^pg_restore: error' "$WORK/restore-errors.txt" | head -10
  echo "(Errors about Supabase's own roles or extensions are normal on a plain Postgres. Row counts decide the result.)"
fi

# ---- 4. compare row counts ------------------------------------------------
FAILED=0
printf '\n%-40s %10s %10s\n' table dump restored
while read -r table; do
  expected=$(awk -v t="$table" '$1 == t {print $2}' "$WORK/dump-counts.txt")
  expected=${expected:-0}
  if actual=$(psql "$TARGET" -At -c "select count(*) from ${table%%.*}.\"${table#*.}\"" 2>/dev/null); then :; else actual=missing; fi
  mark=ok
  [ "$actual" = "$expected" ] || { mark=MISMATCH; FAILED=$((FAILED + 1)); }
  printf '%-40s %10s %10s  %s\n' "$table" "$expected" "$actual" "$mark"
done < "$WORK/toc-tables.txt"

echo
if [ "$FAILED" -gt 0 ]; then
  echo "RESTORE TEST FAILED: $FAILED tables do not match the dump."
  exit 1
fi
echo "RESTORE TEST PASSED: every table matches the dump ($(wc -l < "$WORK/toc-tables.txt") tables)."

# ---- 5. record the result -------------------------------------------------
SQL_LINE="update public.backups set restore_tested_at = now() where file_name = '${DUMP_NAME//\'/}' and status = 'success';"
echo
if [ "$MODE" = sample ]; then
  echo "Sample run: nothing to record."
elif [ "$RECORD" = 1 ]; then
  : "${RECORD_DB_URL:?--record needs RECORD_DB_URL}"
  psql "$RECORD_DB_URL" -v ON_ERROR_STOP=1 -q -c "$SQL_LINE"
  echo "Recorded restore_tested_at."
else
  echo "To record this test, run this in the Supabase SQL editor:"
  echo "  $SQL_LINE"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    { echo "### Restore test passed"; echo "Run this in the Supabase SQL editor to record it:"; echo '```sql'; echo "$SQL_LINE"; echo '```'; } >> "$GITHUB_STEP_SUMMARY"
  fi
fi
