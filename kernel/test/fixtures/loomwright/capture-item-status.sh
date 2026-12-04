#!/usr/bin/env bash
# capture-item-status.sh <files.json> <loomwright install> — prints {"<path>": {"state":…,"evidence":…}} from item-state.
# The temp repo has no remote, so gh's merged-PR read fails the same way on every run (github: unverified).
set -euo pipefail
files="$1"; lw="$2"; root="$(mktemp -d)"
trap 'rm -rf "$root"' EXIT
cd "$root"; git init -q .
while IFS= read -r k; do
  mkdir -p ".supervisor/requirements/$(dirname "$k")"
  jq -j --arg k "$k" '.[$k]' "$files" > ".supervisor/requirements/$k"
done < <(jq -r 'keys[]' "$files")
out="{}"
while IFS= read -r k; do
  j="$(bash "$lw/scripts/automate-helpers.sh" item-state ".supervisor/requirements/$k" --json --root "$root" 2>/dev/null | jq -c '{state, evidence}')"
  out="$(jq --arg k "$k" --argjson v "$j" '. + {($k): $v}' <<<"$out")"
done < <(jq -r 'keys[]' "$files")
jq -S . <<<"$out"
