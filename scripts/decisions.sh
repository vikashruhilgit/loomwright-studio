#!/usr/bin/env bash
# The decisions, one file each in docs/decisions/. The list is built here on demand and never
# committed: a committed list is one file every PR edits, which is what put every open PR in
# conflict each time one merged (evidence: docs/evidence/decisions-split/README.md).
#
#   bash scripts/decisions.sh               list every decision, one line each, with its amendments
#   bash scripts/decisions.sh D135          print D135, then every later decision that amends it,
#                                           then every other later decision that mentions it
#   bash scripts/decisions.sh new "Title"   claim the next free number and write its file
#
# "Amends" means a line "- Amends D135: ...". Before 2026-12-24 an amendment was written only in
# the text, so it shows up as a mention: read those too.
#
# bash 3.2, git, grep, sed, awk only.
set -u
cd "$(dirname "$0")/.." || exit 1
dir=docs/decisions

die() { printf 'decisions: %s\n' "$*" >&2; exit 1; }

# One line per decision, in number order: its first bold sentence, then who amended it.
list() {
  awk '
    FNR == 1 { id = FILENAME; sub(/.*\//, "", id); sub(/\.md$/, "", id); n = substr(id, 2) + 0
               if (n > max) max = n; have[n] = 1; next }
    /^- (Amends|Supersedes) D[0-9]+: / {
      verb = ($2 == "Amends") ? "amended" : "superseded"; t = $3; sub(/^D/, "", t); sub(/:$/, "", t)
      by[t + 0] = by[t + 0] " [" verb " by " id "]"; next }
    !(n in title) && NF && !/^_/ {
      s = $0
      if (match(s, /\*\*[^*]+\*\*/)) s = substr(s, RSTART + 2, RLENGTH - 4)
      if (length(s) > 200) s = substr(s, 1, 200) "..."
      title[n] = s }
    END { for (i = 1; i <= max; i++) if (i in have) printf "D%d  %s%s\n", i, title[i], by[i] }
  ' "$dir"/D*.md
}

show() {
  [ -f "$dir/$1.md" ] || die "there is no $dir/$1.md"
  cat "$dir/$1.md"
  local later mentions
  later=$(grep -E "^- (Amends|Supersedes) $1: " "$dir"/D*.md | sed -E 's#^.*/(D[0-9]+)\.md:- #- \1 #')
  [ -z "$later" ] || printf '\n## Changed later by\n\n%s\n' "$later"
  mentions=$(grep -lE "(^|[^[:alnum:]])$1([^[:alnum:]]|\$)" "$dir"/D*.md | sed -E 's#^.*/(D[0-9]+)\.md$#\1#' | tr '\n' ' ')
  mentions=$(list | awk -v self="${1#D}" -v mentions="$mentions" -v later="$(printf '%s\n' "$later" | awk '{ printf "%s ", $2 }')" '
    BEGIN { k = split(mentions, a, " "); for (i = 1; i <= k; i++) want[a[i]] = 1
            k = split(later, a, " "); for (i = 1; i <= k; i++) delete want[a[i]] }
    ($1 in want) && substr($1, 2) + 0 > self + 0')
  [ -z "$mentions" ] || printf '\n## Later decisions that mention %s\n\n%s\n' "$1" "$mentions"
}

# The highest number in use: files here, files on any pushed branch, and numbers claimed.
highest() {
  {
    ls "$dir"
    git for-each-ref --format='%(refname)' refs/remotes/origin | while IFS= read -r ref; do
      git ls-tree --name-only "$ref" "$dir/" 2>/dev/null
    done
    git ls-remote origin 'refs/decisions/*'
  } | sed -nE 's#^(.*/)?D([0-9]+)(\.md)?$#\2#p' | sort -n | tail -1
}

# A claim is a ref on the remote, refs/decisions/D<n>, that must not exist yet. The remote
# decides, so two sessions can never both get a number. The commit is unique to this claim:
# pushing a commit the ref already holds is "up to date", which would look like winning.
new() {
  [ -n "$1" ] || die 'give the decision in one sentence: new "Title"'
  git fetch -q origin || die "could not reach the remote, so no number was claimed"
  local n tries=0 tree commit
  n=$(highest); [ -n "$n" ] || die "found no decision to count from"
  tree=$(git hash-object -t tree -w /dev/null)
  while [ "$tries" -lt 50 ]; do
    n=$((n + 1)); tries=$((tries + 1))
    commit=$(git commit-tree "$tree" -m "claim D$n for $(git rev-parse --abbrev-ref HEAD) ($$-$RANDOM-$RANDOM)") || die "could not write the claim"
    if git push -q --force-with-lease="refs/decisions/D$n:" origin "$commit:refs/decisions/D$n" 2>/dev/null; then
      printf '# D%s\n\n_Later decisions may amend this one: `bash scripts/decisions.sh D%s` shows them._\n\n**%s**\n\n## Why\n\n## Rejected\n' "$n" "$n" "$1" > "$dir/D$n.md"
      echo "$dir/D$n.md"
      return 0
    fi
    # Taken by someone else: try the next one. Anything else is a real failure.
    [ -n "$(git ls-remote origin "refs/decisions/D$n")" ] || die "the remote refused the claim of D$n, and nobody else holds it"
  done
  die "50 numbers in a row were taken"
}

case "${1:-}" in
  "") list ;;
  new) new "${2:-}" ;;
  D[0-9]*) show "$1" ;;
  *) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2 ;;
esac
