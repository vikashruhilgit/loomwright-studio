#!/usr/bin/env bash
# Bundles the trial next to the window it drives. Run from the repository's root; app/dist must be built.
set -euo pipefail
for part in main stub; do
  app/node_modules/.bin/rolldown "trial/$part.ts" --platform node --format cjs --external electron --file "trial/out/$part.cjs"
done
[ "$(uname)" != Darwin ] || swiftc trial/input.swift -o trial/out/input
