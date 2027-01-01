#!/usr/bin/env bash
# Makes a DMG of the newest Studio on `main`, to install on another Mac with an Apple chip.
#
#   git fetch -q origin main && git show origin/main:scripts/make-mac-dmg.sh | bash
#
# Run that in the checkout, whatever branch is in it: the script comes from `main` too. Unsaved files and branches stay
# as they are, because the build happens in a copy of the code in a folder of its own, which is removed at the end, also
# after a failure. It needs no key and no password, and publishes nothing. See docs/architecture/mac-dmg.md.
#
#   --out <folder>     where the DMG goes (default: ~/Studio DMGs)
#   --commit <commit>  another commit than the newest on `main` (for tests)
#
# bash 3.2. All of it is in functions, so bash has read the whole script before anything runs.
set -euo pipefail

stop() { printf '\nNo DMG was made: %s\n' "$1" >&2; [ -z "${2:-}" ] || printf 'What to do: %s\n' "$2" >&2; exit 1; }
say() { printf '\n%s\n' "$*"; }

work=""
clean() {
  local status=$?
  trap - EXIT INT TERM HUP
  cd /
  [ -z "$work" ] || clear_out "$work"
  exit "$status"
}

# The check opens the DMG in this folder. Ended in the middle, it leaves it open, and then nothing in it can be removed.
clear_out() {
  local disk
  for disk in "$1"/check-dmg-*/disk; do
    [ ! -d "$disk" ] || hdiutil detach -quiet -force "$disk" 2>/dev/null || true
  done
  rm -rf "$1"
}

# A folder that a run left when it was ended the hard way. The name ends with that run's process.
clean_old() {
  local old
  for old in "$1"/build.*; do
    [ -d "$old" ] || continue
    kill -0 "${old##*.}" 2>/dev/null || clear_out "$old"
  done
}

# A value from a small JSON file of this repository, one field a line.
field() { sed -nE "s/^ *\"$2\": \"?([^\",]+)\"?,?\$/\1/p" "$1"; }

check_mac() {
  [ "$(uname -s)" = Darwin ] || stop "this is not a Mac." "Run it on a Mac with an Apple chip."
  [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = 1 ] || stop "this Mac has no Apple chip." "Run it on a Mac with an Apple chip."
  [ "$(uname -m)" = arm64 ] || stop "this Terminal runs as an Intel program." "Turn off \"Open using Rosetta\" in the Terminal app's info window, and open it again."
  xcode-select -p >/dev/null 2>&1 || stop "Apple's developer tools are not on this Mac." "Install Xcode from the App Store, open it once, and run this again."
  local sdk
  sdk=$(xcrun --sdk macosx --show-sdk-version 2>/dev/null || echo 0)
  [ "${sdk%%.*}" -ge 26 ] || stop "Apple's developer tools are too old. Studio's listening part needs Xcode 26." "Update Xcode in the App Store, open it once, and run this again."
  xcrun --find swiftc >/dev/null 2>&1 || stop "Xcode isn't ready." "Open Xcode once, let it finish, and run this again."
}

main() {
  local out="$HOME/Studio DMGs" wanted="" repo commit number version made name count node_file node_from node_sum node_version node_mb free cache source
  while [ $# -gt 0 ]; do
    case "$1" in
      --out) out=${2:?--out needs a folder}; shift 2 ;;
      --commit) wanted=${2:?--commit needs a commit}; shift 2 ;;
      *) stop "I don't know \"$1\"." "Run it without that." ;;
    esac
  done
  case "$out" in /*) ;; *) out="$PWD/$out" ;; esac

  check_mac
  repo=$(git rev-parse --show-toplevel 2>/dev/null) || stop "this folder isn't Studio's code." "Go to the folder with Studio's code first."
  cd "$repo"
  if [ -n "$wanted" ]; then
    commit=$(git rev-parse --verify --quiet "$wanted^{commit}") || stop "there is no commit $wanted." ""
  else
    git fetch --quiet origin main || stop "the newest code couldn't be fetched." "Check the internet connection and run this again."
    commit=$(git rev-parse --verify --quiet "origin/main^{commit}") || stop "there is no main branch on origin." ""
  fi
  git cat-file -e "$commit:app/scripts/package-mac-dmg.mjs" 2>/dev/null || stop "this code can't make a DMG yet, or it isn't Studio's." "Use the newest main."
  # It goes up by one with each change on main, so a higher number is a newer Studio.
  number=$(git rev-list --count --first-parent "$commit")
  version="0.0.$number"
  made=$(git show -s --format=%cd --date=format:%Y-%m-%d "$commit")

  cache="$HOME/Library/Caches/loomwright-studio-dmg"
  mkdir -p "$cache"
  free=$(df -k "$cache" | awk 'NR == 2 { print int($4 / 1024 / 1024) }')
  [ "$free" -ge 6 ] || stop "there are only $free GB free, and the build needs 6." "Make room and run this again."
  # Before the work, not after it.
  mkdir -p "$out" && [ -w "$out" ] || stop "I can't write to $out." "Choose another folder with --out."

  clean_old "$cache"
  trap clean EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap 'exit 129' HUP
  work="$cache/build.$$"
  source="$work/studio"
  mkdir -p "$source"
  # Only what is committed, and no link back to the checkout.
  git archive "$commit" app kernel scripts LICENSE.md | tar -x -C "$source"
  cd "$source"

  node_version=$(field app/scripts/mac-dmg/node.json version)
  node_from=$(field app/scripts/mac-dmg/node.json from)
  node_sum=$(field app/scripts/mac-dmg/node.json sha256)
  node_mb=$(field app/scripts/mac-dmg/node.json mb)
  node_file="$cache/$(basename "$node_from")"

  say "Studio $version, from $made (${commit:0:7})"
  echo "This is downloaded now, unless it is already here from last time:"
  if is_file "$node_file" "$node_sum"; then
    echo "  - Node $node_version: already here"
  else
    echo "  - Node $node_version, $node_mb MB, from nodejs.org. Its checksum is compared, and it is kept for the next time."
  fi
  echo "  - The code packages Studio uses, from npm, by the checksums in Studio's code. npm keeps them."
  echo "  - Electron, the window's frame, from GitHub, by its checksum. It is kept too."

  if ! is_file "$node_file" "$node_sum"; then
    rm -f "$node_file"
    curl --fail --location --proto '=https' --retry 3 --silent --show-error --output "$node_file.$$" "$node_from" || { rm -f "$node_file.$$"; stop "Node couldn't be downloaded." "Check the internet connection and run this again."; }
    is_file "$node_file.$$" "$node_sum" || { rm -f "$node_file.$$"; stop "the downloaded Node is not the one Studio's code asks for, so it was deleted." "Run this again. If it happens twice, tell Claude."; }
    mv "$node_file.$$" "$node_file"
  fi
  tar -xzf "$node_file" -C "$work"

  name="Loomwright-Studio-$version"
  count=2
  while [ -e "$out/$name.dmg" ]; do name="Loomwright-Studio-$version-$count"; count=$((count + 1)); done
  # Nothing else of this Mac's settings goes along: no key, no npm account, and not the owner's own build values (D134).
  # The steps' own words are long, and matter only when something goes wrong.
  say "Building. This takes several minutes."
  if ! env -i HOME="$HOME" TMPDIR="$work" LANG=en_US.UTF-8 \
    PATH="$work/node-v$node_version-darwin-arm64/bin:/usr/bin:/bin:/usr/sbin:/sbin" \
    npm_config_userconfig="$work/no-npmrc" npm_config_update_notifier=false STUDIO_BUILD_CONFIG="$work/no-build-values" \
    ${HTTPS_PROXY:+HTTPS_PROXY="$HTTPS_PROXY"} CSC_FOR_PULL_REQUEST=true \
    node app/scripts/package-mac-dmg.mjs --node "$node_file" --version "$version" --commit "$commit" --out "$out/$name.dmg" >"$work/build.log" 2>&1; then
    cp "$work/build.log" "$cache/last-failure.log"
    # Without the inside of a program that crashed: it is long, and hides what the program said first.
    grep -vE '^ *[0-9]+: 0x[0-9a-f]+ ' "$work/build.log" | tail -n 25 >&2
    stop "a step of the build failed. Its last lines are above, and all of them are in $cache/last-failure.log." "Run this again. If it fails at the same place, show Claude that file."
  fi
  rm -f "$cache/last-failure.log"

  say "The DMG is ready."
  echo "  File:    $out/$name.dmg"
  echo "  Studio:  $version, from $made, commit ${commit:0:7}"
  echo "  Size:    $(($(stat -f %z "$out/$name.dmg") / 1000000)) MB"
  echo "  Checked: no key, no data and no folder name of this Mac is inside."
  echo
  echo "It is for your own Macs: Claude's tool is inside, so don't pass it on to others."
  echo "On the other Mac, open it and follow \"Read me first\"."
}

# Whether the file is there and has that checksum.
is_file() { [ -f "$1" ] && [ "$(shasum -a 256 "$1" | cut -d' ' -f1)" = "$2" ]; }

main "$@" </dev/null
