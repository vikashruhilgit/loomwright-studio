#!/usr/bin/env bash
# Tests for scripts/decisions.sh and the decision checks in scripts/check-docs.sh, in throwaway
# repositories with a local remote: `bash scripts/test-decisions.sh`. A few seconds, no network.
set -u
src=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d) || exit 1
trap 'rm -rf "$tmp"' EXIT
fail=0
ok()  { printf 'ok   %s\n' "$1"; }
bad() { printf 'FAIL %s\n' "$1"; fail=1; }
# expect <what> <wanted exit code> <command...>
expect() { local what=$1 want=$2; shift 2; "$@" >"$tmp/out" 2>&1; [ $? -eq "$want" ] && ok "$what" || { bad "$what"; cat "$tmp/out"; }; }
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com

git init -q --bare "$tmp/remote.git"
git init -q "$tmp/seed" && cd "$tmp/seed" && git checkout -q -b main
mkdir -p scripts docs/decisions
cp "$src/decisions.sh" "$src/check-docs.sh" scripts/
printf '# Decisions\n' > docs/DECISIONS.md
printf '# Guide\n\n`docs/DECISIONS.md`\n' > CLAUDE.md
printf '# Read me\n' > README.md
printf '# D1\n\n**The first.** Text.\n' > docs/decisions/D1.md
printf '# D2\n\n**The second.** Text.\n' > docs/decisions/D2.md
git add -A && git commit -qm base && git remote add origin "$tmp/remote.git" && git push -q origin main
git --git-dir="$tmp/remote.git" symbolic-ref HEAD refs/heads/main

# Five sessions claim at the same moment, from the same commit: five different numbers.
for i in 1 2 3 4 5; do git clone -q "$tmp/remote.git" "$tmp/c$i"; done
for i in 1 2 3 4 5; do ( cd "$tmp/c$i" && bash scripts/decisions.sh new "Decision $i." > "$tmp/new$i" 2>&1 ) & done
wait
got=$(sort "$tmp"/new? | tr '\n' ' ')
want="docs/decisions/D3.md docs/decisions/D4.md docs/decisions/D5.md docs/decisions/D6.md docs/decisions/D7.md "
[ "$got" = "$want" ] && ok "five claims at once get five numbers" || bad "five claims at once: got $got"

# Two branches that each add a decision, one amending an older one, merge with no conflict.
printf '\n- Amends D1: only on Tuesdays.\n' >> "$tmp/c1/$(cat "$tmp/new1")"
for i in 1 2; do ( cd "$tmp/c$i" && git checkout -q -b "b$i" && git add -A && git commit -qm "d$i" && git push -q origin "b$i" ); done
cd "$tmp/seed" && git fetch -q origin
expect "the first branch merges" 0 git merge -q --no-edit origin/b1
expect "the second branch merges after it" 0 git merge -q --no-edit origin/b2
expect "the docs check passes on both" 0 bash scripts/check-docs.sh
bash scripts/decisions.sh | grep -q '^D1  The first. \[amended by D[3-7]\]$' && ok "the list names the amendment" || bad "the list names the amendment"
bash scripts/decisions.sh D1 | grep -q '^- D[3-7] Amends D1: only on Tuesdays.$' && ok "the older decision shows it" || bad "the older decision shows it"

# Later decisions that only mention one in their text: shown after it, whole numbers only.
printf '# D8\n\n**The eighth.** Changes what D2 says, not D10.\n' > docs/decisions/D8.md
printf '# D10\n\n**The tenth.** Comes after D8, and D1 too.\n\n- Amends D8: shorter.\n' > docs/decisions/D10.md
printf '# D11\n\n**The eleventh.** See D10.\n' > docs/decisions/D11.md
mentions() { bash scripts/decisions.sh "$1" | sed -n '/^## Later decisions that mention /,$p' | grep '^D'; }
[ "$(mentions D2)" = "D8  The eighth. [amended by D10]" ] && ok "a mention in a later decision is shown" || bad "a mention in a later decision is shown"
[ "$(mentions D10)" = "D11  The eleventh." ] && ok "an earlier decision's mention is not" || bad "an earlier decision's mention is not"
[ "$(mentions D1)" = "D10  The tenth." ] && ok "D1 does not match D10, nor repeat the one that amends it" || bad "D1 does not match D10, nor repeat the one that amends it"
bash scripts/decisions.sh D8 > "$tmp/out"
grep -q '^- D10 Amends D8: shorter.$' "$tmp/out" && ! grep -q '^## Later decisions' "$tmp/out" && ok "an amendment is not listed twice" || bad "an amendment is not listed twice"
rm -f docs/decisions/D8.md docs/decisions/D10.md docs/decisions/D11.md

# A number nobody claimed: used on a pushed branch, it is skipped; used twice, the merge is refused.
for s in x y; do git checkout -q -b "$s" main; printf '# D20\n\n**From %s.**\n' "$s" > docs/decisions/D20.md; git add -A; git commit -qm "$s"; done
git checkout -q x && git push -q origin x
[ "$(bash scripts/decisions.sh new "After.")" = docs/decisions/D21.md ] && ok "a number on a pushed branch is skipped" || bad "a number on a pushed branch is skipped"
rm -f docs/decisions/D21.md
expect "the same number on two branches conflicts" 1 git merge -q --no-edit y
git merge --abort; git checkout -q main

git remote set-url origin "$tmp/nowhere.git"
expect "no remote: no number is handed out" 1 bash scripts/decisions.sh new "Offline."

# refused <what> <file> <text>: the docs check fails with that text added to that file.
refused() { printf '%b' "$3" >> "$2"; expect "refused: $1" 1 bash scripts/check-docs.sh; git checkout -q -- . ; git clean -qfd; }
refused "a row in DECISIONS.md" docs/DECISIONS.md '| D9 | x | y | z |\n'
refused "a file with another name" docs/decisions/D9-notes.md '# D9\n'
refused "a heading with another number" docs/decisions/D9.md '# D8\n'
refused "an amendment of nothing" docs/decisions/D2.md '\n- Amends D99: x.\n'
refused "an amendment with no sentence" docs/decisions/D2.md '\n- Amends D1\n'
refused "a dead link" docs/decisions/D2.md '\n[x](nope.md)\n'
expect "the docs check still passes" 0 bash scripts/check-docs.sh
exit "$fail"
