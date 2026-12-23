#!/usr/bin/env bash
# Applies all migrations to a throwaway Postgres and runs the RLS tests.
# Needs PostgreSQL 15 or newer binaries on PATH (initdb, pg_ctl, psql).
set -euo pipefail
cd "$(dirname "$0")/.."
DIR=$(mktemp -d)
trap 'pg_ctl -D "$DIR" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$DIR"' EXIT
initdb -D "$DIR" -U postgres -A trust >/dev/null
pg_ctl -D "$DIR" -o "-k $DIR -p 54329 -c listen_addresses=''" -w start >/dev/null
PSQL=(psql -v ON_ERROR_STOP=1 -q -h "$DIR" -p 54329 -U postgres -d postgres)
"${PSQL[@]}" -f tests/stubs.sql
for f in migrations/*.sql; do "${PSQL[@]}" -f "$f"; done
"${PSQL[@]}" -f tests/rls_test.sql
# The QA copy ("test" schema) must be in step with the migrations and work on its own.
node ../scripts/make-test-schema.mjs --check
"${PSQL[@]}" -f test-schema/all.sql
"${PSQL[@]}" -f tests/rls_test_schema_test.sql
# Feature tests: one self-contained file each (tests/rls_<feature>_test.sql).
for f in tests/rls_*_test.sql; do
  [ -e "$f" ] || continue
  [ "$f" = tests/rls_test_schema_test.sql ] && continue
  "${PSQL[@]}" -f "$f"
done
