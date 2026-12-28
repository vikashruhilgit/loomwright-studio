#!/usr/bin/env bash
# Today's layout first, then Studio on top, which compares itself with it. Both run even if the first finds a fault.
set -uo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "only on GitHub's machines: it opens a window and moves the pointer"; exit 1; }
export TRIAL_OUT="$PWD/trial-out" TRIAL_INPUT="$PWD/trial/out/input"
failed=0
for layout in today top; do
  echo "===== $layout"
  TRIAL_LAYOUT=$layout app/node_modules/.bin/electron trial/out/main.cjs || failed=1
done
exit $failed
