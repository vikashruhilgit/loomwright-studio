#!/usr/bin/env bash
# Passes only if every job it is told about passed. Failed, cancelled and skipped all count as not passed, and so does
# hearing of no job at all. CI's `app` job ends with it: NEEDS is `${{ toJSON(needs) }}`.
set -u
printf '%s' "${NEEDS:-}" | jq -r 'to_entries[] | "\(.key): \(.value.result)"'
if printf '%s' "${NEEDS:-}" | jq -e 'type == "object" and length > 0 and all(.[]; .result == "success")' >/dev/null; then
  echo "every job passed"
else
  echo "FAIL: not every job passed" >&2
  exit 1
fi
