#!/usr/bin/env bash
# Tells the owner something needs attention. Used by the backup workflows.
#
# Usage: scripts/alert.sh "<subject>" "<message>"
#
# With RESEND_API_KEY and ALERT_EMAIL set, sends an email through Resend
# (ALERT_FROM is optional). Otherwise opens a GitHub issue in this repository
# (needs GH_TOKEN, GITHUB_REPOSITORY, and `issues: write` on the job). If an open
# issue with the same title already exists, it adds a comment instead of a new one.
set -uo pipefail

SUBJECT=${1:?subject}
MESSAGE=${2:?message}
RUN_URL=""
if [ -n "${GITHUB_SERVER_URL:-}" ] && [ -n "${GITHUB_RUN_ID:-}" ]; then
  RUN_URL="${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}"
fi
BODY="$MESSAGE"
[ -n "$RUN_URL" ] && BODY="$BODY"$'\n\n'"Workflow run: $RUN_URL"

if [ -n "${RESEND_API_KEY:-}" ] && [ -n "${ALERT_EMAIL:-}" ]; then
  FROM=${ALERT_FROM:-"Ledgerline alerts <onboarding@resend.dev>"}
  payload=$(jq -n --arg from "$FROM" --arg to "$ALERT_EMAIL" --arg subject "$SUBJECT" --arg text "$BODY" \
    '{from: $from, to: [$to], subject: $subject, text: $text}')
  code=$(curl -sS -o /tmp/resend-response.txt -w '%{http_code}' --max-time 30 \
    -X POST https://api.resend.com/emails \
    -H "Authorization: Bearer $RESEND_API_KEY" -H 'Content-Type: application/json' \
    -d "$payload") || code=000
  if [ "$code" = "200" ] || [ "$code" = "201" ]; then
    echo "Alert emailed to the address in ALERT_EMAIL."
    exit 0
  fi
  echo "::warning::Email through Resend failed (HTTP $code). Falling back to a GitHub issue."
  head -c 300 /tmp/resend-response.txt 2>/dev/null; echo
fi

if [ -z "${GH_TOKEN:-}" ] || [ -z "${GITHUB_REPOSITORY:-}" ]; then
  echo "::error::No alert channel is set up. Printing the alert instead: $SUBJECT - $MESSAGE"
  exit 1
fi

existing=$(gh issue list --repo "$GITHUB_REPOSITORY" --state open --search "\"$SUBJECT\" in:title" \
  --json number,title --jq "[.[] | select(.title == \"$SUBJECT\")][0].number // empty" 2>/dev/null || true)
if [ -n "$existing" ]; then
  gh issue comment "$existing" --repo "$GITHUB_REPOSITORY" --body "$BODY" >/dev/null \
    && echo "Added a comment to issue #$existing."
else
  gh issue create --repo "$GITHUB_REPOSITORY" --title "$SUBJECT" --body "$BODY" >/dev/null \
    && echo "Opened a GitHub issue."
fi
