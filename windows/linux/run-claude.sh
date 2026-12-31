#!/bin/bash
# Stands in for Claude in run.mjs. It does what a lane's session does on the computer, and nothing is asked of a model.
[ "${1-}" != --help ] || { echo "--permission-prompt-tool --allowedTools --disallowedTools --plugin-dir"; exit 0; }
cat > /dev/null
echo '{"type":"system","subtype":"init","session_id":"stand-in"}'
done_() { echo '{"type":"result","subtype":"success","stop_reason":"end_turn","session_id":"stand-in"}'; }
[ "${PWD##*/}" = L1 ] || { sleep 7777 & trap 'kill $!; exit 143' TERM; wait; exit 143; }
case " $* " in
*" --resume "*)
  [ "${ANTHROPIC_API_KEY-}" = made-up ] && echo yes > .supervisor/signed-in
  set -e
  { git worktree add -q -b feature/one ../L1-work
    ( cd ../L1-work; echo done > result; git add result; git commit -q -m "feat: one"; git push -q -u origin feature/one )
    git worktree remove ../L1-work
    gh pr create --base main --head feature/one --title one --body ""; } > .supervisor/said 2>&1
  done_ ;;
*)
  # Until the kernel that started it is gone.
  while [ ! -e .supervisor/go ]; do sleep 0.3; done
  questions='[{"question":"Which?","header":"One","multiSelect":false,"options":[{"label":"Red","description":"r"},{"label":"Blue","description":"b"}]}]'
  jq -nc --arg d "$PWD" --argjson q "$questions" '{hook_event_name:"PreToolUse",cwd:$d,tool_use_id:"toolu_1",tool_name:"AskUserQuestion",tool_input:{questions:$q}}' |
    bash /opt/check-run/loomwright/scripts/automate-lanes.sh relay-hook > /dev/null
  jq -nc --argjson q "$questions" '{type:"result",subtype:"success",stop_reason:"tool_deferred",session_id:"stand-in",deferred_tool_use:{id:"toolu_1",name:"AskUserQuestion",input:{questions:$q}}}' ;;
esac
