#!/usr/bin/env bash
# Tests for scripts/jobs-passed.sh and for how .github/workflows/ci.yml uses it: `bash scripts/test-jobs-passed.sh`.
set -u
cd "$(dirname "$0")/.."
fail=0
# expect <what> <wanted exit code> <needs>
expect() {
  local out got
  out=$(NEEDS=$3 bash scripts/jobs-passed.sh 2>&1); got=$?
  if [ "$got" -eq "$2" ]; then printf 'ok   %s\n' "$1"; else printf 'FAIL %s\n%s\n' "$1" "$out"; fail=1; fi
}
expect "all passed" 0 '{"a":{"result":"success"},"b":{"result":"success"}}'
for result in failure cancelled skipped "" something-new; do
  expect "one ended '$result'" 1 '{"a":{"result":"success"},"b":{"result":"'"$result"'"}}'
done
expect "a job with no result" 1 '{"a":{}}'
expect "no jobs" 1 '{}'
expect "nothing at all" 1 ''
expect "not JSON" 1 'success'

# The `app` job has to run whatever happened before it, or GitHub skips it, and has to wait for every `app-…` job.
check() { if [ "$2" = "$3" ]; then printf 'ok   %s\n' "$1"; else printf 'FAIL %s: "%s", not "%s"\n' "$1" "$2" "$3"; fail=1; fi; }
ci=.github/workflows/ci.yml
job=$(awk '/^  [a-z0-9-]+:$/ { on = ($0 == "  app:") } on' "$ci")
check "app always runs" "$(sed -n 's/^    if: //p' <<<"$job")" "always()"
check "app waits for every app job" "$(sed -n 's/^    needs: \[\(.*\)\]$/\1/p' <<<"$job")" "$(sed -n 's/^  \(app-[a-z0-9-]*\):$/\1/p' "$ci" | paste -sd, - | sed 's/,/, /g')"
check "app asks jobs-passed.sh" "$(grep -c 'NEEDS: \${{ toJSON(needs) }}\|run: bash scripts/jobs-passed.sh' <<<"$job" | tr -d ' ')" "2"
exit $fail
