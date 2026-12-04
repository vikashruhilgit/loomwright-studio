#!/usr/bin/env bash
# capture-item-status.sh <files.json> <loomwright install> — prints {"<path>": {"state":…,"evidence":…}} from item-state,
# for every file Loomwright's board counts as an item.
# The temp repo has no remote, so gh's merged-PR read fails the same way on every run (github: unverified).
set -euo pipefail
files="$1"; lw="$2"; root="$(mktemp -d)"
trap 'rm -rf "$root"' EXIT
cd "$root"; git init -q .
while IFS= read -r k; do
  mkdir -p ".supervisor/requirements/$(dirname "$k")"
  jq -j --arg k "$k" '.[$k]' "$files" > ".supervisor/requirements/$k"
done < <(jq -r 'keys[]' "$files")
# Only the files Loomwright counts as items (its `_rs_skip_path` set, read from the offline board): a skipped fixture
# file is left out here, so the parity test checks the item set as well as each item's state.
out="{}"
while IFS= read -r k; do
  j="$(bash "$lw/scripts/automate-helpers.sh" item-state ".supervisor/requirements/$k" --json --root "$root" 2>/dev/null | jq -c '{state, evidence}')"
  out="$(jq --arg k "$k" --argjson v "$j" '. + {($k): $v}' <<<"$out")"
done < <(bash "$lw/scripts/automate-helpers.sh" backlog --json --offline --root "$root" 2>/dev/null | jq -r '.items[].path | sub("^\\.supervisor/requirements/"; "")')
jq -S . <<<"$out"
