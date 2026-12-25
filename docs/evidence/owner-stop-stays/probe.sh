#!/usr/bin/env bash
# Throwaway probe: real Loomwright 19.2.0 scripts, stub `claude`, one temp dir. Stops only what it starts.
LW="$HOME/.claude/plugins/cache/atelier/loomwright/19.2.0/scripts"
. "$LW/hermetic-test-env.sh"
set -u
R="$(cd "$(mktemp -d "$1/run.XXXX")" && pwd -P)"; RUN=automate-2026-12-25-000001
export HOME="$R/home" XDG_STATE_HOME="$R/state" LOOMWRIGHT_MACHINE_STATE_DIR="$R/machine" LOOMWRIGHT_LANES_SAMPLER="" 
mkdir -p "$HOME" "$R/bin" "$R/primary/.supervisor/automate"
cat > "$R/bin/claude" <<'X'
#!/usr/bin/env bash
case "$*" in *--help*) echo "--permission-prompt-tool --allowedTools --disallowedTools --permission-mode --settings --strict-mcp-config --mcp-config --input-format --output-format --resume --plugin-dir --verbose --include-hook-events"; exit 0;; esac
echo "$$ $*" >> "$STUBLOG"
echo '{"type":"system","subtype":"init","session_id":"stub-'$$'"}'
exec sleep 120
X
printf '#!/bin/sh\necho load1=1.00; echo state=ok\n' > "$R/bin/load"; printf '#!/bin/sh\necho "$@" >> "%s/notify"\n' "$R" > "$R/bin/notify"; chmod +x "$R/bin/"*
export PATH="$R/bin:$PATH" STUBLOG="$R/claude.calls" LOOMWRIGHT_MACHINE_LOAD_CMD="$R/bin/load" LOOMWRIGHT_HOLD_NOTIFY_CMD="$R/bin/notify"; : > "$STUBLOG"
P="$R/primary"; AD="$P/.supervisor/automate"; RF="$AD/$RUN.md"; git init -q "$P"
printf '# Automate Run: %s — t\n## Status: running\n## Source\n- backlog x.md\n## Run Config\n- mode: safe | limit: 9 | trust_unprotected: false\n- parallel: 3\n- wave_mode: off\n## Queue\n- [ ] a.md\n## Current\n- item: null | status: running | pr: null | branch: null\n- pause_reason: null\n## Progress\n- 2026-12-25T00:00:01Z run created\n' "$RUN" > "$RF"
printf '#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\n' > "$AD/$RUN.lanes"
LR="$P-lanes/$RUN"; echo '{"base_branch":"main"}' > "$P/.supervisor/config.json"
for l in L1 L2; do D="$LR/$l"; mkdir -p "$D/.supervisor/automate" "$D/.claude"; git init -q -b lane "$D"; printf ".supervisor/\n.claude/\n" > "$D/.gitignore"; git -C "$D" add .gitignore; git -C "$D" -c user.name=t -c user.email=t@example.invalid commit -qm i; echo '{"base_branch":"main"}' > "$D/.supervisor/config.json"; echo "- [ ] $l" > "$D/.supervisor/lane-backlog.md"
 jq -n --arg l $l --arg r "$RUN-$l" --arg p $RUN --arg pr "$P" '{schema_version:1,lane:$l,run_id:$r,parent_run_id:$p,primary:$pr,item:($l+".md")}' > "$D/.supervisor/lane.json"
 echo '{"hooks":{"PreToolUse":[{"matcher":"AskUserQuestion","hooks":[{"type":"command","command":"bash \"/x/automate-lanes.sh\" relay-hook"}]}]}}' > "$D/.claude/settings.local.json"
 printf '# Automate Run: %s — l\n## Status: running\n## Queue\n- [ ] x\n## Current\n- item: x.md | status: running | pr: null | branch: null\n- pause_reason: null\n## Progress\n- 2026-12-25T00:00:01Z picked x\n' "$RUN-$l" > "$D/.supervisor/automate/$RUN-$l.md"
 printf '%s\t%s\t%s.md\t%s\t-\t-\t-\tcreated\t-\t-\n' $l "$D" $l "$RUN-$l" >> "$AD/$RUN.lanes"; done
A="$LW/automate-lanes.sh"; H="$LW/automate-hold.sh"; OWN=(--owner-command "/loomwright:automate --backlog b --parallel 3")
cd "$P"
st() { bash "$A" lane-status "$RF" --json 2>/dev/null | jq -c '.lanes[]|{lane,state,reason,hold}'; }
run() { echo "\$ $1"; shift; "$@" 2>&1 | cut -c1-260; echo "  exit ${PIPESTATUS[0]}"; }
echo "== launch both"; run "lane-launch L1" bash "$A" lane-launch "$LR/L1" "${OWN[@]}"; run "lane-launch L2" bash "$A" lane-launch "$LR/L2" "${OWN[@]}"; st
pidof_lane() { awk -F'\t' -v l=$1 '$1==l{print $5}' "$AD/$RUN.lanes"; }
echo "== phase launch-pad in L1"; run phase-launch bash "$A" phase-launch "$LR/L1/.supervisor/automate/$RUN-L1.md" launch-pad "${OWN[@]}" --coordinator-session c1 -- plan it
PHP="$(cut -f1 "$LR/L1/.supervisor/automate/$RUN-L1.phase/launch-pad/pid")"
echo "== hold L1 then stop it (TERM the lane wrapper, what stopLane does)"; run hold bash "$H" hold "$RF" --lane L1 --by owner --reason "stopped by the owner (Studio)" "${OWN[@]}"
LP=$(pidof_lane L1); run "lane-remove --stop" bash "$A" lane-remove "$LR/L1" --stop; kill -0 $LP 2>/dev/null && { kill -TERM $LP; sleep 2; }; kill -0 $LP 2>/dev/null && echo "lane wrapper alive" || echo "lane wrapper gone"
kill -0 "$PHP" 2>/dev/null && echo "PHASE wrapper $PHP STILL ALIVE after the stop" || echo "phase wrapper gone"
st
echo "== every launch form on the held lane"
run "--resume-run" bash "$A" lane-launch "$LR/L1" "${OWN[@]}" --resume-run "$RUN-L1"; st
run "--continue" bash "$A" lane-launch "$LR/L1" "${OWN[@]}" --continue
run "plain" bash "$A" lane-launch "$LR/L1" "${OWN[@]}"
run "phase-launch supervisor" bash "$A" phase-launch "$LR/L1/.supervisor/automate/$RUN-L1.md" supervisor "${OWN[@]}" --coordinator-session c1 -- build
echo "claude starts for L1 so far: $(grep -c "$RUN-L1\|/L1/" "$STUBLOG")"; wc -l < "$STUBLOG"
echo "== auto-resume triggers"; for t in load_cleared install; do run "fire $t" bash "$LW/automate-auto-resume.sh" fire "$RF" --trigger $t --lane L1; done
echo "== TERM the phase wrapper"; kill -TERM "$PHP"; sleep 2; kill -0 "$PHP" 2>/dev/null && echo alive || echo "phase wrapper gone"; pgrep -P "$PHP" || echo "no child left"
echo "== release"; LOOMWRIGHT_AUTO_RESUME_ARM=1 run release bash "$H" release "$RF" --lane L1 "${OWN[@]}"; sleep 1; st; ls "$AD" | grep hold; tail -4 "$RF"
echo "== cleanup"; for p in $(pidof_lane L1) $(pidof_lane L2) $PHP; do kill -TERM $p 2>/dev/null; done; sleep 2; while read -r p _; do kill -0 $p 2>/dev/null && { echo "leftover $p"; kill $p; }; done < "$STUBLOG"; echo "$R"
