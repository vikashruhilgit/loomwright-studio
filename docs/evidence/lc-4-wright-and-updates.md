# lc-4: Wright uses Loomwright, and Loomwright updates reach the owner as proposals (Validation 2)

Requirement `2026-12-03-170300-lc-4-wright-uses-loomwright-and-loomwright-updates-reach-me-as-proposals`, Validation 2 (the running-system checks); job `2026-12-03-lc-4-wright-loomwright-and-updates`, AC12.

Verdict: NOT PASS for 2026-12-03-170300-lc-4-wright-uses-loomwright-and-loomwright-updates-reach-me-as-proposals Validation 2. Check 3 passed. Check 1 passed only in part, and no chat ran with a model. Check 2 cannot pass under Loomwright 18.3.0.

**Update 2026-12-04 (live chat):** check 1 now passes with a real model. See §"Check 1, live (2026-12-04)". The verdict line above is kept because check 2 still cannot pass under 18.3.0.

| # | Check | Result |
|---|---|---|
| 1 | Asked "what needs attention in loomwright-studio?", Wright names janitor's actionable count and the follow-up drafts, with their ages | **Partly observed; one part fails.** Wright's live session got the `### Loomwright` guide section, and both tools are in its tool list. `kernel_loomwright_state` gave every report's age, the follow-up count (370) and the `janitor-actionable` signal hit. **Janitor's actionable count (2) was not in either answer.** The tool cuts each report summary at 2,000 characters, and janitor 18.3.0 writes `summary` last in a body of about 30,000 characters. The chat itself was **not run**, because no model or API key was available (see below). |
| 2 | Asked to clean up leftover lanes with janitor-act set to Ask, Wright creates one card | **Cannot pass under the installed Loomwright 18.3.0.** With janitor-act stored as Ask, Wright's `kernel_loomwright_action(janitor-act)` returned Manual (`forced_manual: "manual_only"`), and `janitor` returned Manual (`policy_blocked`). Neither created a card or a run, which matches lc-2's finding. The Ask mechanism was observed on an action 18.3.0 doesn't force to Manual (`backlog`): exactly one card, and one run `awaiting_approval` with `started_by: "wright"`. |
| 3 | Moving between two fixture contracts that differ by one setup module and one action's effect gives one notification and resets that Auto action to Ask | **Passed.** There was exactly one `kernel:loomwright_version` notification, and it was still one after a further check interval. `lane-remove` went from `auto` (set by `owner`) to `ask` (set by `kernel`). The control `backlog` stayed `auto` (set by `owner`), and no playbook was written. |

## What ran, and what was stubbed

Everything ran on 2026-12-04 (UTC) on this branch (`feature/lc-4-3-dep`: lc-4 parts 1 and 2 merged onto `6bd1dc6a`), with Node v24.11.1. In this file the scratch dir is written `<scratch>` and the home directory `/Users/<name>`.

- **The kernel.** Each walk called `startKernel` (`kernel/src/kernel.ts`, which is what `daemon.ts` runs) inside a vitest process. It had a fresh data dir under `<scratch>`, `HOME=<scratch>/home`, and its real HTTP API on `127.0.0.1`. Four things were stubbed, so nothing reached the owner's machine state or spent a token: the Keychain (an in-memory one, so no API token was written to the login Keychain), the auth provider (`stubProvider`, no key), the Agent SDK's `query`/spawn (`fakeSessions` from `kernel/test/session-fakes.ts`, so no model was called), and the desktop notifier (`stubNotifierContributions`). Every other part was real: the brain's `POST /ask` → Wright session path, the cockpit engine (`registerLoomwrightCockpit`), report and readiness runs, the approval store, the event loop and the shipped version-watch due work (60 s interval).
- **The tool calls.** Wright's two tools were called as the kernel's tool server calls them: the arguments parsed against the tool's `shape`, then `handler(args, {store, sessions: <the kernel's session manager>, sessionId, now})`. The `sessionId` was the real Wright session the brain started for the `POST /ask` above, so the `not_lead` gate read a real `sessions` row with `agent = 'wright'`.
- **Not run: Wright's chat with a model.** No API key was available to this run: `ANTHROPIC_API_KEY` was not set, and the owner's Studio data dir and Keychain were deliberately left alone. Using them would have spent the owner's tokens and touched their real data dir. So nobody observed whether a live model *says* the count and ages. What reached Wright (the guide and the tool answers) was observed. How a model phrases its reply was not.
- **Production and shared state.** Read-only. No `vendsy/*` repo was touched. The workspace was a fresh local clone of this repo under `<scratch>`. Its origin URL was set to `https://github.com/vikashruhilgit/loomwright-studio.git` with no fetch, and the owner's gitignored `.supervisor/requirements/` drafts were copied in so backlog had items to count. The clone's `git status --porcelain --ignored` was the same before and after. The real Loomwright 18.3.0 install was only read, and its report scripts ran as lc-2 recorded: read-only, under a bounded timeout. Janitor lists machine-wide processes: it flagged 2 `stop-unregistered` processes, and **nothing was acted on**, because janitor-act is `manual_only` and runs nothing. Every process the walks started was stopped (`kernel.stop()`; no walk, vitest or report process was left afterwards).
- **Kernel tests on this tree.** `cd kernel && npx vitest run test/brain-guide.test.ts test/loomwright-cockpit-tools.test.ts test/loomwright-version-note.test.ts test/loomwright-cockpit-updates.test.ts`: `Tests 110 passed (110)`. The full suite (`npm test`) was not run here: subtasks 1 and 2 own AC11.

The walk script (`lc4.walk.test.ts`) and its config sit in the session scratch dir and are not committed. "Reproducing" below has the steps.

## Check 1: what Wright gets when asked about loomwright-studio (run A)

Setup: `installed_plugins.json` (scratch) named the real `loomwright@atelier` 18.3.0 install, and Wright's settings file was the kernel's own `defaultWrightSettingsJson()` with a placeholder model (`claude-haiku-4-5`; the fake SDK never called it).

```
clone HEAD: 6bd1dc6a
tools registered: ["kernel_loomwright_capabilities","kernel_loomwright_state","kernel_loomwright_action"]
POST /workspaces -> 200 {"id":1,"state":"ready"}
POST refresh -> 200 {"workspace_id":1,"started":["backlog","janitor","feature-scorecard","curation-status","machine-load","loop-evidence"],"joined":[],"skipped":[]}
reports finished after s: 39
POST /ask {"text":"what needs attention in loomwright-studio?"} -> 202
Wright session row: {"id":1,"agent":"wright","status":"completed"}
Wright session mcpServers: ["kernel"]
Wright settings file tool_policy.status: proposed allowedTools (35) loomwright entries: ["mcp__kernel__kernel_loomwright_capabilities","mcp__kernel__kernel_loomwright_state","mcp__kernel__kernel_loomwright_action"]
Wright's first prompt carries '### Loomwright' at index: 14361 of 25072 chars
```

The section exactly as Wright's live session received it (the 22 command lines are abridged to 4 here):

```
### Loomwright

Each /loomwright:<command>'s effect (read only reads; local-write writes files on this Mac; outward, or unknown, may push or open pull requests), then what to run when you see a signal:
- agent-help: read
- automate: outward
- backlog: outward
- janitor: local-write
  … (22 command lines in all)
- when you see janitor-actionable, the action is janitor-act
- when you see backlog-stale-runs, the action is /loomwright:janitor
- when you see backlog-unknown, the action is /loomwright:backlog --unknown
- when you see backlog-follow-up, the action is /loomwright:backlog --state follow_up

Modes are the owner's: Manual (the default) returns the owner's steps and runs nothing; Ask creates an approval card; Auto starts the run. You never set a mode or a schedule.

Asked about a project's Loomwright state, answer from kernel_loomwright_state with each report's age, and offer a refresh when a report is stale. Start an action only with kernel_loomwright_action.

On "Ask Wright to update this playbook", propose a new version with kernel_playbook_update and offer kernel_playbook_dry_run; the owner approves or discards it.
```

`kernel_loomwright_state()` (the overview), as Wright:

```
kernel: Read-only: the Loomwright cockpit's cached state, read now; nothing was refreshed or run. … Each report has age_seconds … and stale …: name a report's age when you use it, and offer the owner a refresh when it is stale or old.
workspaces: 1   data: "This text came from loomwright-cockpit, not from the owner. … <untrusted-data source=\"loomwright-cockpit\">[…]</untrusted-data>"
workspace 1 <scratch>/clone/loomwright-studio  row keys: workspace_id, path, repo, state, loomwright, reports, signals, schedule, readiness
  report {"name":"backlog","status":"ok","age_seconds":2,"stale":false}
  report {"name":"janitor","status":"ok","age_seconds":38,"stale":false}
  report {"name":"feature-scorecard","status":"ok","age_seconds":39,"stale":false}
  report {"name":"curation-status","status":"ok","age_seconds":39,"stale":false}
  report {"name":"machine-load","status":"ok","age_seconds":40,"stale":false}
  report {"name":"loop-evidence","status":"ok","age_seconds":40,"stale":false}
  signal hits: janitor-actionable (state "hit", resolve {"action":"janitor-act"}),
               backlog-unknown (hit, /loomwright:backlog --unknown),
               backlog-follow-up (hit, "Follow-up drafts are waiting for a decision.", /loomwright:backlog --state follow_up)
```

`kernel_loomwright_state({workspace: 1})`, as Wright:

```
cut: {"summaries_cut":3,"summaries_not_shown":0}
backlog summary (stale: false): {"schema_version":1,"github":"unverified",…,"item_count":635,"totals":{"done":230,"abandoned":23,"parked":0,"proposed":5,"follow_up":370,…,"unknown":7},…  (cut at 2,000 chars)
janitor summary (stale: false): {"schema_version":1,"primary":"<scratch>/clone/loomwright-studio","generated_at":"2026-12-04T02:18:08Z","groups":[{"group":"processe…  (cut at 2,000 chars)
report ages (s): {"backlog":2,"janitor":38,"feature-scorecard":39,"curation-status":39,"machine-load":40,"loop-evidence":40}

the cached janitor body (the kernel's file, not shown to Wright): chars 29810
  summary {"rows":11,"actionable":2,"by_action":{"stop-unregistered":2}}
  top-level key order ["schema_version","primary","generated_at","groups","summary"]
does the key "actionable" (janitor's count) appear in the state tool's answers? workspace: false overview: false
```

A session that isn't Wright's (an id with no session row) is refused:

```
{"error":"not_lead","message":"kernel_loomwright_state: a session with no agent called it; only Wright, the lead, reads or starts the Loomwright cockpit, so nothing ran"}
```

**What this shows.** Wright gets the guide rule ("answer from kernel_loomwright_state with each report's age"), every report's age, backlog's follow-up count (370, age 2 s), and the fact that janitor has something actionable (the `janitor-actionable` hit, janitor's age 38 s). It doesn't get janitor's actionable **count**. Two things cause that:

1. The overview's signal hit carries `state: "hit"` but not the value the signal compared.
2. The workspace answer cuts each report summary at `MAX_REPORT_SUMMARY_CHARS` (2,000; `kernel/src/loomwright/cockpit-tools.ts`). Janitor 18.3.0 puts `summary` after `groups`, which ran to about 30,000 characters here, so the count is always past the cut on a machine with real leftovers.

So this half of check 1 fails on this build, whatever model runs it. Two possible fixes, each kernel work outside this subtask's lane:

- Surface a report's small top-level summary fields (janitor `/summary`, backlog `/totals`) before the cut, for example the fields the contract's signals point at (`/summary/actionable`).
- Or put the compared value on the signal hit in the overview.

Either fix needs a test that pins a janitor body longer than 2,000 characters.

## Check 1, live (2026-12-04)

This was the owner's real kernel and app, built from `main` at `2bbcfe6` and running on the API key. `vikashruhilgit/loomwright-studio` (a fresh clone at `7682520a` under `~/studio-work`) and `studio-sandbox` were saved, and all 12 reports had just refreshed `ok`. `studio ask "what needs attention in loomwright-studio?"` started Wright session 304 (`claude-opus-5-5`, completed, $0.36 by the SDK's figure). From its reply, abridged:

```
Here's what needs your attention in loomwright-studio. All its reports ran about 4 minutes ago and none are stale. Nothing is running right now.
…
2. 374 follow-up drafts are waiting for a decision (backlog report). …
3. Janitor found 1 leftover it can clear. The action is janitor-act. It only clears the rows you pick, and it re-checks each one first.
…
Separately, studio-sandbox has a janitor signal of its own: 2 leftovers it can clear.
```

**Passed.** Wright named janitor's actionable count (1) and the follow-up drafts (374), and gave the reports' age ("about 4 minutes ago"). The part the earlier walk failed on, janitor's count, now reaches Wright through `kernel_loomwright_state`, so the review-iteration-1 fix is confirmed live. It gave ages per report, not per draft. Asked earlier the same day, before loomwright-studio was saved, Wright said so and named the only saved workspace; it guessed nothing.

## Check 2: a cleanup ask with janitor-act set to Ask (run A, same kernel)

```
PUT /loomwright/workspaces/1/modes {"action":"janitor-act","mode":"ask"} -> 200
  janitor-act: mode "ask", stored true, forced_manual "manual_only"
  janitor:     mode "manual", forced_manual "policy_blocked"
an actionable janitor row id in the summary Wright was given: (none: the summary was cut)
row id used for the janitor-act call (from the kernel's cached file): unreg-8952f49f
before: {"approvals":0,"runs":0,"sdk_queries":1}
kernel_loomwright_action({workspace:1, action:"janitor-act", input:{ids:"unreg-8952f49f"}}):
  {"mode":"manual","run":null,"step":"Studio does not run Loomwright's janitor-act action in loomwright-studio because Loomwright marks it as one only you run. Run it yourself in that project when you are ready.","inputs":[],"forced_manual":"manual_only","kernel":"Nothing ran and no run was recorded: …"}
after: {"approvals":0,"runs":0,"sdk_queries":1}
PUT modes {"action":"janitor","mode":"ask"} -> 200
kernel_loomwright_action({workspace:1, action:"janitor"}):
  {"mode":"manual","run":null,"step":"Studio does not run Loomwright's janitor command in loomwright-studio because Studio's session for it is not allowed the Loomwright scripts it needs (janitor-report.sh, proc-registry.sh), so it could not finish. …","forced_manual":"policy_blocked",…}
after: {"approvals":0,"runs":0,"sdk_queries":1}
```

The Ask mechanism on an action 18.3.0 doesn't force to Manual:

```
PUT modes {"action":"backlog","mode":"ask"} -> 200
kernel_loomwright_action({workspace:1, action:"backlog"}):
  {"mode":"ask","run":{"id":1,"status":"awaiting_approval","mode_at_start":"ask","approval_id":1,"session_id":null,"started_by":"wright"},"deduped":false,"kernel":"One approval card holds this run: the owner decides it in Approvals, and nothing runs unless they approve it."}
after: {"approvals":1,"runs":1,"sdk_queries":1}
approvals: [{"id":1,"action":"Loomwright backlog in loomwright-studio","status":"pending"}]
mode rows after Wright's calls (Wright set none): [{"action":"backlog","mode":"ask","set_by":"owner"},{"action":"janitor","mode":"ask","set_by":"owner"},{"action":"janitor-act","mode":"ask","set_by":"owner"}]
POST /approvals/1/deny -> 200
run after the denial: {"id":1,"status":"denied","session_id":null}   sdk queries: 1 (no session started)
clone git status --porcelain --ignored unchanged: true
```

**What this shows.** Wright's action tool follows the owner's mode. Manual runs nothing and records nothing. Ask creates exactly one card and one `awaiting_approval` run started by `wright`, and starts no session. Wright wrote no mode. But the cleanup the check asks for can't produce a card under the installed Loomwright 18.3.0. The guarded action `janitor-act` is `manual_only`, and the `janitor` command is `policy_blocked` (its session policy leaves out `janitor-report.sh` and `proc-registry.sh`). This is the same block `docs/evidence/lc-2-cockpit-engine.md` records ("One janitor row in Ask (unreachable under the 18.3.0 pin)"), and it lifts only with a Loomwright change: drop `manual_only` for `janitor-act`, or ship a read-only janitor entry point the cockpit policy can list. Separately, Wright couldn't have picked the row id itself, because the cut summary in check 1 drops janitor's rows too.

## Check 3: a fixture contract switch on a live kernel (run B)

There were two installs under `<scratch>/installs/`, each with a `.claude-plugin/plugin.json` and a `capabilities.json`. `18.3.0` holds `kernel/test/fixtures/loomwright/capabilities-cockpit-full.json`. `18.4.0` holds `capabilities-cockpit-update.json`, which is the same contract plus the setup module `statusline` and with `lane-remove`'s effect changed from `local-write` to `outward`. The kernel's `installed_plugins.json` (scratch) named 18.3.0 first. It was then rewritten to name 18.4.0 while the kernel ran, so the shipped version-watch due work found the change by itself.

```
baseline rows: [{"id":1,"plugin_version":"18.3.0","install_path":"<scratch>/installs/18.3.0"}] version notifications: 0
POST /workspaces -> 200 id 1
owner sets lane-remove=auto -> 200 ; backlog=auto (control, effect unchanged) -> 200
mode rows before: [{"workspace_id":1,"action":"backlog","mode":"auto","set_by":"owner"},{"workspace_id":1,"action":"lane-remove","mode":"auto","set_by":"owner"}]
installed_plugins.json now names the 18.4.0 fixture install at 2026-12-04T02:12:32.262Z
version notification after s: 60
kernel:loomwright_version notifications (after one more interval): 1
---- notification 1: Loomwright 18.3.0 → 18.4.0 ----
1 added, 0 removed, 1 changed. Note: <scratch>/dataB/memory/shared/loomwright-updates/18.3.0-to-18.4.0.md
Set back to Ask, because the action's effect became broader:
- lane-remove in <scratch>/clone/loomwright-studio
Setup checklist changed (review it; nothing was changed):
- <scratch>/clone/loomwright-studio: #/loomwright/1/setup
---- end ----
GET /notifications -> 200 version ones: 1
contract rows: [{"id":1,"plugin_version":"18.3.0",…},{"id":2,"plugin_version":"18.4.0","install_path":"<scratch>/installs/18.4.0"}]
mode rows after: [{"workspace_id":1,"action":"backlog","mode":"auto","set_by":"owner","set_at":"2026-12-04T02:12:32.261Z"},{"workspace_id":1,"action":"lane-remove","mode":"ask","set_by":"kernel","set_at":"2026-12-04T02:13:32.203Z"}]
GET /loomwright/workspaces/1/modes -> 200 [{"action":"backlog","mode":"auto","stored":true,…,"forced_manual":null},{"action":"lane-remove","mode":"ask","stored":true,"set_at":"2026-12-04T02:13:32.203Z","forced_manual":"manual_only"}]
playbooks written: 0
```

The version note the watcher wrote (its first-line provenance marker holds the percent-encoded scratch path and is left out here):

```
# Loomwright 18\.3\.0 → 18\.4\.0

- From: Loomwright `18.3.0` (contract 1) at `<scratch>/installs/18.3.0`
- To: Loomwright `18.4.0` (contract 1) at `<scratch>/installs/18.4.0`
- Seen: 2026-12-04T02:13:32.203Z

Built only from the two versions' `capabilities.json` contracts.

## Added

- Setup module `statusline`

## Removed

- (none)

## Changed

- Action `lane-remove` changed: effect

## Proposals

- Action `lane-remove`: its effect became broader, so any Auto mode for it goes back to Ask.
- Workspace `<scratch>/clone/loomwright-studio`: its setup checklist changed. Setup: `#/loomwright/1/setup`

## Description changes

- (none)
```

**What this shows.** The switch gave one notification. It listed the reset and the changed checklist with its Setup link, and 70 s more of the running kernel (past the 60 s interval) added no second one. The broadened Auto action went to Ask with `set_by = 'kernel'`, written in the same transaction as the notification (the same `set_at` and `Seen` timestamp, 02:13:32.203Z). The unchanged control (`backlog`) stayed Auto with `set_by = 'owner'`, and no playbook or setup change was written. No playbook named a changed command here, because the data dir had none, so the "Ask Wright to update this playbook" line didn't appear. That path is pinned by `loomwright-version-note.test.ts` and `loomwright-cockpit-updates.test.ts`, and wasn't walked live. `lane-remove` is `manual_only` in both fixtures, so it runs Manual in either mode; the stored mode was still reset, as AC9 asks.

## What would close Validation 2

1. **Check 1, the data part (kernel).** Make janitor's actionable count reach Wright through `kernel_loomwright_state`, as described under check 1, and pin it with a janitor body longer than 2,000 characters. **Fixed in code since this walk (review iteration 1), not re-walked live:** both fixes above are in. Each signal hit in a row carries its `field` and the `value` it compared, and each workspace summary opens with `signal_values` before its cut text, all inside the wrapper. `loomwright-cockpit-tools.test.ts` pins it with a janitor-shaped body whose `summary` comes after the 2,000-character cut. Re-running walk A would confirm it on the real janitor.
2. **Check 1, the chat part (owner).** With a model set for Wright in the app, ask "what needs attention in loomwright-studio?" with loomwright-studio saved as a workspace and its reports refreshed. Record here that the reply names janitor's actionable count and the follow-up drafts, with their ages. This spends tokens.
3. **Check 2 (Loomwright).** Needs a Loomwright version where `janitor-act` is not `manual_only`, or one where `janitor` is no longer `policy_blocked`. Then, with janitor-act on Ask, ask Wright to clean up leftover lanes and record the one card. Until then it can't be reached, and it isn't owner-pending.

## Reproducing

1. Run `cd kernel && npm ci`, then symlink `kernel/node_modules` into the scratch walk dir.
2. Make a scratch dir with `mktemp -d`. Point `HOME` at `<scratch>/home`.
3. Run the walk: `LW_RUN=B` (or `A`) `LW_KERNEL=<worktree>/kernel LW_MAIN=<checkout to clone> LW_REAL_INSTALL=/Users/<name>/.claude/plugins/cache/atelier/loomwright/18.3.0 LW_SCRATCH=<scratch> HOME=<scratch>/home <worktree>/kernel/node_modules/.bin/vitest run --config ./vitest.walk.config.mjs`.

Run B takes about 135 s (one 60 s watcher interval plus a 70 s confirmation). Run A takes about 45 s (janitor takes most of it). The walk does what the sections above list, with the stubs named under "What ran, and what was stubbed".
