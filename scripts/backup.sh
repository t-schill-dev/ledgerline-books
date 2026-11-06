#!/usr/bin/env bash
# Dumps the Supabase database, encrypts it, uploads it to Cloudflare R2 and records
# the run in public.backups. Run by .github/workflows/backup.yml.
#
# Needs: SUPABASE_DB_URL, BACKUP_PASSPHRASE, R2_ACCOUNT_ID, R2_ACCESS_KEY_ID,
#        R2_SECRET_ACCESS_KEY, R2_BUCKET. Optional: BACKUP_KIND (weekly|monthly|manual),
#        BACKUP_KEEP_WEEKLY_DAYS, BACKUP_KEEP_MONTHLY_DAYS, BACKUP_KEEP_MANUAL_DAYS.
set -euo pipefail

: "${SUPABASE_DB_URL:?}" "${BACKUP_PASSPHRASE:?}" "${R2_ACCOUNT_ID:?}" "${R2_BUCKET:?}"
: "${R2_ACCESS_KEY_ID:?}" "${R2_SECRET_ACCESS_KEY:?}"

KIND=${BACKUP_KIND:-weekly}
case "$KIND" in
  weekly) KEEP_DAYS=${BACKUP_KEEP_WEEKLY_DAYS:-56} ;;    # 8 weekly copies
  monthly) KEEP_DAYS=${BACKUP_KEEP_MONTHLY_DAYS:-400} ;; # about 13 months
  manual) KEEP_DAYS=${BACKUP_KEEP_MANUAL_DAYS:-90} ;;
  *) echo "Unknown BACKUP_KIND $KIND" >&2; exit 2 ;;
esac

STAMP=$(date -u +%Y-%m-%dT%H%MZ)
NAME="ledgerline-${KIND}-${STAMP}.dump.gpg"
KEY="${KIND}/${NAME}"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
STARTED=$(date -u +%FT%TZ)

record() { # status size sha destination
  psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -q \
    -v kind="$KIND" -v started="$STARTED" -v status="$1" -v file="$NAME" \
    -v size="$2" -v sha="$3" -v dest="$4" -v keep="$KEEP_DAYS" <<'SQL'
insert into public.backups
  (kind, started_at, finished_at, status, file_name, size_bytes, sha256, destination, retain_until)
values
  (:'kind', :'started', now(), :'status', :'file', nullif(:'size','')::bigint,
   nullif(:'sha',''), nullif(:'dest',''), (now() + make_interval(days => :'keep'::int))::date);
SQL
}

fail() {
  echo "::error::$1"
  record failed "" "" "" || echo "::warning::Could not record the failed run"
  exit 1
}

echo "Dumping database"
pg_dump "$SUPABASE_DB_URL" --format=custom --no-owner --no-privileges \
  --schema=public --schema=auth --schema=storage \
  --file "$WORK/db.dump" || fail "pg_dump failed"

# A dump that pg_restore can't read is not a backup.
pg_restore --list "$WORK/db.dump" > "$WORK/toc.txt" || fail "Dump is not readable"
grep -q "TABLE DATA public transactions" "$WORK/toc.txt" || fail "Dump has no transactions table"

echo "Encrypting"
gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 3 \
  --symmetric --cipher-algo AES256 --output "$WORK/$NAME" "$WORK/db.dump" \
  3<<<"$BACKUP_PASSPHRASE" || fail "Encryption failed"

# Make sure the passphrase opens it again before it leaves the runner.
gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt "$WORK/$NAME" \
  3<<<"$BACKUP_PASSPHRASE" | cmp -s - "$WORK/db.dump" || fail "Encrypted copy did not decrypt"

SIZE=$(stat -c %s "$WORK/$NAME")
SHA=$(sha256sum "$WORK/$NAME" | cut -d' ' -f1)

echo "Uploading $KEY ($SIZE bytes)"
export AWS_ACCESS_KEY_ID=$R2_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY=$R2_SECRET_ACCESS_KEY
export AWS_DEFAULT_REGION=auto
ENDPOINT="https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com"
aws s3 cp "$WORK/$NAME" "s3://${R2_BUCKET}/${KEY}" --endpoint-url "$ENDPOINT" \
  --only-show-errors --metadata "sha256=$SHA" || fail "Upload to R2 failed"

# Remove copies of this kind that are past their keep date.
CUTOFF=$(date -u -d "-${KEEP_DAYS} days" +%F)
aws s3 ls "s3://${R2_BUCKET}/${KIND}/" --endpoint-url "$ENDPOINT" | while read -r day _ _ file; do
  [[ -n "$file" && "$file" != "$NAME" && "$day" < "$CUTOFF" ]] || continue
  echo "Removing expired $KIND/$file"
  aws s3 rm "s3://${R2_BUCKET}/${KIND}/${file}" --endpoint-url "$ENDPOINT" --only-show-errors
done

record success "$SIZE" "$SHA" "r2://${R2_BUCKET}/${KEY}"
echo "Backup done: $KEY"
{
  echo "### Backup done"
  echo "- File: \`$KEY\`"
  echo "- Size: $SIZE bytes"
  echo "- SHA-256: \`$SHA\`"
} >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
