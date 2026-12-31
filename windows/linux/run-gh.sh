#!/bin/bash
# Stands in for GitHub's tool in run.mjs: a pull request is a line in a file, and needs the token's folder.
case "$1 ${2-}" in
"pr create") [ -r "$GH_CONFIG_DIR/token" ] || { echo "no token" >&2; exit 1; }
  echo "$*" > .supervisor/pull-request; echo "https://github.com/box/shop/pull/7" ;;
*) exit 1 ;;
esac
