#!/usr/bin/env bash
# Today's layout first, then Studio on top, which compares itself with it. Both run even if the first finds a fault.
set -uo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "only on GitHub's machines: it opens a window and moves the pointer"; exit 1; }
export TRIAL_OUT="$PWD/trial-out" TRIAL_INPUT="$PWD/trial/out/input"
electron=$(node -p 'require("./app/node_modules/electron")' | tail -1)
failed=0
for layout in ${TRIAL_LAYOUTS:-today kept top}; do
  echo "===== $layout"
  TRIAL_LAYOUT=$layout "$electron" trial/out/main.cjs &
  child=$!
  # Whatever happens inside, the window is gone after five minutes.
  (sleep 300 >/dev/null; echo "FAIL ended from outside"; kill -9 "$child") 2>/dev/null &
  guard=$!
  wait "$child" || failed=1
  pkill -P "$guard" 2>/dev/null; kill "$guard" 2>/dev/null
done
exit $failed
