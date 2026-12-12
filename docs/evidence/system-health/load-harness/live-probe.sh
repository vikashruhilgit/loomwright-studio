#!/bin/bash
# Read-only probe: times GET /health and /health/summary against the live kernel, counts machine-health.sh processes.
# Usage: probe.sh <seconds> <outfile>. Never prints the token.
dur=${1:-120}; out=${2:-/dev/stdout}
port=$(python3 -c 'import json,os;print(json.load(open(os.path.expanduser("~/.loomwright-studio/api.json")))["port"])')
TOKEN=$(security find-generic-password -s loomwright-studio-api -w 2>/dev/null)
[ -n "$TOKEN" ] || { echo "no token"; exit 1; }
end=$(( $(date +%s) + dur ))
count() { ps -axo command | grep -c "[m]achine-health.sh --json"; }
( while [ "$(date +%s)" -lt "$end" ]; do echo "$(date -u +%H:%M:%S) mh_procs=$(count) load=$(sysctl -n vm.loadavg | awk '{print $2}')"; sleep 1; done ) >"$out.procs" &
while [ "$(date +%s)" -lt "$end" ]; do
  for p in /health /health/summary; do
    r=$(curl -s -o /dev/null -m 60 -w '%{http_code} %{time_total}' -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:$port$p")
    echo "$(date -u +%H:%M:%S) GET $p -> $r" >>"$out"
  done
  sleep 2
done
wait
