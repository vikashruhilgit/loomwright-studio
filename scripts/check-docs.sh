#!/usr/bin/env bash
# Deterministic docs gate for CI (the `ci` job) and for local use: `bash scripts/check-docs.sh`.
# Fails closed on:
#   1. a relative markdown link in docs/, CLAUDE.md or README.md whose target does not exist
#   2. a decision outside its own docs/decisions/D<n>.md file, or an amendment that names no decision
#   3. a path named in CLAUDE.md's "Where things are" table that does not exist
# No dependencies beyond bash 3.2, grep, sed, awk (macOS-green and CI-green alike).
set -u
cd "$(dirname "$0")/.."
fail=0

note() { printf '%s\n' "$*"; }
err()  { printf 'FAIL: %s\n' "$*"; fail=1; }

# 1. Relative links resolve. Targets like `docs/UI.md`, `research/GROK_BOT.md`, `../LICENSE.md`.
#    Skips http(s), mailto, anchors-only and claude.ai artefact links.
#    One grep for every file: a few processes per file made this slow as the decisions became files.
while IFS= read -r hit; do
  file=${hit%%:*}
  target=${hit#*:](}; target=${target%)}; target=${target%%#*}
  case "$target" in
    ""|http://*|https://*|mailto:*) continue ;;
  esac
  if [ ! -e "${file%/*}/$target" ] && [ ! -e "$target" ]; then
    err "$file links to '$target' which does not exist"
  fi
done < <(find docs CLAUDE.md README.md -name '*.md' -print0 2>/dev/null | xargs -0 grep -oH '\]([^)]*)')

# 2. One file per decision (docs/DECISIONS.md says how to add one). Two branches that take the same
#    number add the same file, so GitHub itself refuses the second merge; these keep that true.
if grep -qE '^\| D[0-9]+ \|' docs/DECISIONS.md; then
  err "docs/DECISIONS.md has a decision row; a decision is its own file: bash scripts/decisions.sh new \"Title\""
fi
for f in docs/decisions/*; do
  name=${f##*/}
  if ! [[ "$name" =~ ^D[1-9][0-9]*\.md$ ]]; then
    err "$f is not named D<number>.md"
    continue
  fi
  IFS= read -r first < "$f"
  [ "$first" = "# ${name%.md}" ] || err "$f must start with '# ${name%.md}'"
done
#    An amendment is a line in the new decision's file, and names a decision that exists.
while IFS= read -r hit; do
  line=${hit#*:}
  if [[ "$line" =~ ^-\ (Amends|Supersedes)\ (D[0-9]+):\ [^\ ] ]]; then
    [ -f "docs/decisions/${BASH_REMATCH[2]}.md" ] || err "${hit%%:*} names ${BASH_REMATCH[2]}, which does not exist"
  else
    err "${hit%%:*}: write an amendment as '- Amends D12: one sentence.'; found: ${line:0:80}"
  fi
done < <(grep -HE '^- (Amends|Supersedes)( |:)' docs/decisions/*.md)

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
