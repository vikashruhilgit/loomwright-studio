#!/usr/bin/env bash
# Deterministic docs gate for CI (the `ci` job) and for local use: `bash scripts/check-docs.sh`.
# Fails closed on:
#   1. a relative markdown link in docs/, CLAUDE.md or README.md whose target does not exist
#   2. a duplicated decision number in docs/DECISIONS.md
#   3. a path named in CLAUDE.md's "Where things are" table that does not exist
# No dependencies beyond bash 3.2, grep, sed, awk (macOS-green and CI-green alike).
set -u
cd "$(dirname "$0")/.."
fail=0

note() { printf '%s\n' "$*"; }
err()  { printf 'FAIL: %s\n' "$*"; fail=1; }

# 1. Relative links resolve. Targets like `docs/UI.md`, `research/GROK_BOT.md`, `../LICENSE.md`.
#    Skips http(s), mailto, anchors-only and claude.ai artefact links.
while IFS= read -r file; do
  dir=$(dirname "$file")
  # one link per line: [text](target) — target up to the first ')' or '#'
  grep -o '\]([^)]*)' "$file" | sed 's/^\](//; s/)$//; s/#.*$//' | while IFS= read -r target; do
    [ -z "$target" ] && continue
    case "$target" in
      http://*|https://*|mailto:*) continue ;;
    esac
    if [ ! -e "$dir/$target" ] && [ ! -e "$target" ]; then
      err "$file links to '$target' which does not exist"
      echo 1 > "${TMPDIR:-/tmp}/check-docs.failed"
    fi
  done
done < <(find docs CLAUDE.md README.md -name '*.md' 2>/dev/null)
[ -f "${TMPDIR:-/tmp}/check-docs.failed" ] && { fail=1; rm -f "${TMPDIR:-/tmp}/check-docs.failed"; }

# 2. Decision numbers are unique.
dups=$(grep -o '^| D[0-9]* |' docs/DECISIONS.md | sort | uniq -d)
[ -n "$dups" ] && err "duplicated decision numbers in docs/DECISIONS.md: $dups"

# 3. Every path the CLAUDE.md table names exists.
grep -o '`[^`]*`' CLAUDE.md | tr -d '`' | grep -E '^(docs/|LICENSE|README)' | sed 's/[,;].*$//' | sort -u | while IFS= read -r p; do
  [ -e "$p" ] || { err "CLAUDE.md names '$p' which does not exist"; echo 1 > "${TMPDIR:-/tmp}/check-docs.failed"; }
done
[ -f "${TMPDIR:-/tmp}/check-docs.failed" ] && { fail=1; rm -f "${TMPDIR:-/tmp}/check-docs.failed"; }

# 4. Identity is not state: a semantic colour (ok, attention, danger, parked) must never be an
#    avatar identity hue. Found in review of PR #1: agents were tinted with state colours.
if grep -nE "HUES=\{[^}]*(ok|attention|danger|parked):" docs/design/avatar/avatar.js docs/design/mockups/gui-v1.html docs/design/design-system/components/*/preview.html 2>/dev/null; then
  err "an avatar HUES map uses a semantic token; identity hues must be crew-* (or accent for Wright)"
fi
if grep -nE "hue:'(ok|attention|danger|parked)'" docs/design/mockups/gui-v1.html docs/design/design-system/components/*/preview.html 2>/dev/null; then
  err "an agent is assigned a semantic colour as its identity hue; use a crew-* hue"
fi
# The rule, not just the first instance: no part of an avatar that identifies the agent (body fill,
# stitches, knots, thread, crown) may be painted with a semantic token. Only the state layers may
# (the waiting ring). Found in the second review of PR #1: the crown was `attention`.
if grep -nE "\.bot [^{]*\.(crown|fill|st|ln|knot|stitch|t|thread|frame|stripe)[^{]*\{[^}]*var\(--(ok|attention|danger|parked)\)" docs/design/avatar/avatar.css docs/design/mockups/gui-v1.html docs/design/design-system/components/*/preview.html 2>/dev/null; then
  err "an avatar identity part is painted with a semantic token; use var(--bot) (the agent's identity hue)"
fi
# The same rule on the component that ships (app/src/components/Avatar), not only the design source.
# Found in review of PR #110: the gate above never read the app code. TS and CSS there span lines,
# so each file is flattened first (CSS: comments stripped, one rule per line).
av=app/src/components/Avatar
if [ -d "$av" ]; then
  # A semantic token in the crew hue type or list, or a semantic CSS token handed out as a hue.
  if cat "$av/creatures.ts" "$av/Avatar.tsx" | tr '\n' ' ' \
    | grep -oE "(type CrewHue|const CREW_HUES)[^=;]*=[^;]*[\"'](ok|attention|danger|parked)[\"']|[\"'\`]--(ok|attention|danger|parked)[\"'\`]"; then
    err "the Avatar component offers a semantic token as an identity hue; identity hues must be crew-* (or accent for Wright)"
  fi
  if tr '\n' ' ' < "$av/Avatar.css" | sed -E 's#/\*([^*]|\*+[^*/])*\*+/##g' | tr '}' '\n' \
    | grep -E "\.bot[^{]*\.(crown|fill|st|ln|knot|stitch|t|thread|frame|stripe)([^a-zA-Z0-9_{-][^{]*)?\{[^}]*var\(--(ok|attention|danger|parked)\)"; then
    err "an Avatar component identity part is painted with a semantic token; use var(--bot) (the agent's identity hue)"
  fi
fi

# 5. A design artefact loads nothing from a server. Found after PR #388: a live-preview design tool
#    injected `<script src="http://localhost:8400/live.js?token=…">` into the approved cockpit mockup,
#    and it merged, token and all. A mockup is a self-contained file; any external script or a live-preview
#    tool's marker comment is refused.
if grep -rnE "<script[^>]+src=[\"']?(https?:)?//|impeccable-live" docs/design --include='*.html' 2>/dev/null; then
  err "a design artefact under docs/design loads an external script or carries a live-preview marker; mockups are self-contained"
fi

if [ "$fail" -eq 0 ]; then note "check-docs: OK"; fi
exit "$fail"
