# The Loomwright cockpit engine (lc-2)

The kernel side of the Loomwright cockpit ([D53](../DECISIONS.md)). It runs an install's read-only reports, starts its commands and guarded actions in the mode the owner chose, and checks whether a saved workspace is ready. lc-1 declared the routes and the contract fields ([Loomwright contract v2](loomwright-contract-v2.md)). The screens are lc-3 and Wright's tools are lc-4; neither is part of this engine.

Mechanism only (invariant 1): the kernel ships no refresh interval, no mode other than `manual`, and no playbook. Every value a report or script prints is untrusted data (invariant 3).

## Modules

| Module | What it does |
|---|---|
| `kernel/src/loomwright/reports.ts` | Runs each resolved report as a plain subprocess (never a Claude session). It caches the last good body, records failures, evaluates signals and keeps the owner's schedule file. |
| `kernel/src/loomwright/actions.ts` | Builds the action list from the resolved contract, holds the owner's modes, and starts actions in `manual` / `ask` / `auto`. It applies the fixed exceptions and single drain, and records each run in `loomwright_action_runs`. |
| `kernel/src/loomwright/action-policy.ts` | Holds the frozen per-effect-class session policy for a command run (`read`, `local-write`, `outward`). |
| `kernel/src/loomwright/readiness.ts` | Runs the readiness checks (below). It keeps the latest result per workspace in memory and starts a re-run after a fix ends. |
| `kernel/src/console/loomwright.ts` | The console part: the eleven owner routes, the one due work, and the engine registry. |

### How the CLI-safe console part reaches the engine (Design decision 2)

The `studio` CLI loads every console part, so the part may not import the Agent SDK, the session manager or `kernel.ts` (`kernel/test/feature-seams.test.ts`). A route request and the due-work context do not carry the session manager. So `startKernel` builds the engine deps once, after the session manager has reaped orphans: its one `SessionManager` (start and read only), the session manager's own Loomwright install settings, the kernel clock, the base env, and Wright's model and permission mode, read at each start. It registers them with `registerLoomwrightCockpit(store, deps)`, a module-level `WeakMap<Store, …>`. The routes and the due work read them back. With nothing registered (the CLI), every cockpit route answers `503 cockpit_unavailable` and the due work does nothing. Registering also closes any `running` cockpit run that a stopped kernel left (`reconcileCockpitRuns`). The kernel unregisters before its store closes.

## Routes

Every route is an owner route behind the API's bearer token, which no session holds. The part contributes no tool and no `studio` subcommand, so no session, charter or Wright draft can set a mode or a schedule (AC7).

| Route | Answer |
|---|---|
| `GET /loomwright/overview` | One row per saved workspace. Each row has its folder state, the install that resolves (or why none does), and each report's status, age, reason and staleness. It also has the signals that hold on the last good bodies, the schedule, and the readiness (`{running, result}`). Since lc-3 it also has `running` (read only, `workspaceRunningOf` in `kernel/src/loomwright/catalogue.ts`): the Loomwright run state with the ids of the run files reading `running` (lanes keep their `-L<n>` suffix), or why it can't be read, and the kernel's live sessions whose cwd is inside the workspace. Each report state also carries its declared `scope` (read only; null when the contract doesn't say, as for every pinned 18.3.0 report). |
| `GET /loomwright/workspaces/:id` | The same row, plus each cached body by report name (clipped untrusted data) and which bodies are stale. Since lc-3 it also has `actions` (read only, `cockpitCatalogueOf`): one entry per contract action in contract order, with its declared fields, mode and `forced_manual`, the Ask card's `changes` sentence, its latest run and, for an exclusive action, why single drain refuses a start now; `[]` when no contract resolves. |
| `POST /loomwright/workspaces/:id/refresh` | `{reports?}` (absent: every resolved report). Each run starts asynchronously, and the answer lists `started`, `joined` (already running, no second process) and `skipped`. Refused `409 workspace_unavailable` (the folder is not a ready checkout), `409 kill_switch`, `409 loomwright_unavailable` / `no_host_switch`, `400 unknown_report`. |
| `GET` / `PUT /loomwright/workspaces/:id/modes` | Every cockpit action's mode (no row: `manual`), with `forced_manual`. `PUT {action, mode}` is the only writer of a mode (`set_by = 'owner'`). |
| `POST /loomwright/workspaces/:id/actions/:action/start` | `{args?, input?}`, started by `owner`. In `manual` it answers a plain-words step and runs nothing. In `ask` it answers the `awaiting_approval` run and one approval card. In `auto` it answers the `running` run. A refusal carries its `refused` run. |
| `GET /loomwright/action-runs/:id` | One run. |
| `POST /loomwright/action-runs/:id/stop` / `kill` | The owner's per-run Stop or Kill of a running guarded script (`stopCockpitRun`), answered `{run}` once the run has ended. Refused `409 session_run` with its `session_id` for a command run (its session has the session manager's `POST /sessions/:id/stop` and `/kill`), `409 not_running` for a run that has ended or waits for its card, `409 not_live` for a `running` row this kernel does not run, `404 not_found`. |
| `PUT /loomwright/workspaces/:id/schedule` | `{interval_minutes}`: whole minutes, at least 5, or `null` to turn it off. Anything else is `400 invalid_input`. |
| `POST /loomwright/workspaces/:id/readiness` | Starts readiness in the background, or joins the run in progress. The answer is not the result: the two reads above serve it when the run ends. |

A workspace id that is not a positive integer, or that names no saved workspace, is `404 not_found`.

## The due work

Each loop tick (the loop does not run while the kill switch is engaged at start):

1. **Continue decided Ask cards** (`settleCockpitApprovals`). Only the owner's `once` starts the held run; any other decision ends it `denied`. The run is resolved against the contract again at that point: an action the contract has dropped ends `inert`, and the kill switch and the fixed exceptions are checked again.
2. **The owner's scheduled refreshes** (`runDueReportRefreshes`). Nothing runs without a schedule, which is the default. Nothing runs while the kill switch is engaged, and a workspace that reads `missing` or `unreadable` is skipped.
3. **Signal starts**, only while the kill switch is released. This step runs for each ready workspace whose report rows have changed since the last look. For each signal that holds on a body that is not stale, it calls `startCockpitAction` with `startedBy: "signal"` and the signal's fingerprint. In `manual` (the default) nothing runs. In `ask` or `auto` a run is deduped on signal id + signal fingerprint within one hit episode. The fingerprint (`signalFingerprint`) is a sha256 of the signal's id, field, op and value, the value its field reads in the body, and the op's result, as `canonicalJson` (`kernel/src/approvals/store.ts`). It is not a hash of the whole body, so within an episode a body that changes only elsewhere (janitor's `generated_at`, say) starts nothing new, and a run starts only when the evaluated field changes. The same step ends an episode: for each signal that a fresh (not stale) body reads `clear` or `no_field`, it marks that signal's runs `episode_ended_at` in their envelope (`endSignalEpisode`). A run so marked no longer dedupes once it has ended, so a signal that goes hit, clear, hit at the same value starts a second run. A run still `awaiting_approval` or `running` always dedupes, so a signal never holds two live runs. A `refused` run (kill switch, single drain, a fixed exception) and a run the kill switch ended (`failed`, outcome `kill_switch:`, a guarded script's or a command session stopped while the switch was engaged) do not consume the fingerprint: the same signal starts once the switch is released and its report rows change again. Every other status keeps the dedupe within the episode, including a run the owner stopped or killed.

## The schedule file

The schedule file is `<dataDir>/config/loomwright-schedules.json`: `{"<workspace_id>": {"path", "interval_minutes", "set_at"}}`. It is written atomically. `config/` is a protected data dir, so no session's file tools can write it. An entry whose `path` is not the saved workspace's path is ignored, so a reused id never inherits a schedule. `POST /workspaces/:id/remove` drops the entry after the row delete commits. A failed write never fails the remove, because the path check covers it.

## Readiness (AC11, AC12)

`POST /workspaces` starts readiness in the background and never waits for it: the save answers first. Each check reads `ok`, `missing`, `partial` or `unknown` (`READINESS_STATES`). It carries one line of evidence and its fix, which is either a cockpit action with args (started like any other action, in its mode) or a plain manual step.

| Check | Reads |
|---|---|
| `install` | Whether a Loomwright install resolves with the workspace as the project. |
| `not_protected` | Whether the folder is outside the macOS-protected folders (D31). |
| `github_remote` | The checkout's first GitHub remote, then `gh repo view <repo> --json name`. If gh runs and refuses (non-zero exit), the check reads `partial`. If gh can't start or times out, it reads `unknown`. |
| `base_branch` | `.supervisor/config.json`'s `base_branch`. The fix is the `setup` command with args `base-branch` when the install lists it. |
| `required_checks` | The repo policy's detection, read the way `required-checks.ts` reads it (`detectedChecks`). No detection reads `unknown`. |
| `setup:<module>` | A contract that declares `setup` is read from its status report's cached body, where `modules` is `[{name, state}]` or `{name: state}` with a state word. Otherwise the pinned per-version status scripts are used (`PINNED_SETUP_STATUS`). For 18.3.0 those are `setup-base-branch.sh status`, `setup-memory.sh check`, `setup-routing.sh status` and `setup-statusline.sh check`. They run under the host switch by exact install path. `setup-providers.sh check` is never run, because its smoke check starts each provider's CLI headless, which can spend tokens. That module reads `unknown`. |
| `reports_first_run` | Whether each runnable report has run once and reads `ok`. When none has run, the check starts that first refresh and waits for it. |

A check that cannot run reads `unknown`, never `ok`. Each check runs in its own try/catch, and while the kill switch is engaged readiness starts no process (`gh`, a setup script, the first refresh), so those checks read `unknown`. Readiness writes nothing in the checkout. The lc-2 host-mode probe recorded `git status --porcelain` unchanged, with and without `--ignored`, for every script it runs ([evidence](../evidence/lc-2-cockpit-engine.md)).

When a cockpit run ends (`onRunEnd`) and its action is one the workspace's last readiness result offered as a fix, readiness runs again. If readiness is already running, it runs once more afterwards. `POST /loomwright/workspaces/:id/readiness` re-runs it on demand.

Honest limit: readiness results live in memory, keyed by workspace id and path. A kernel restart forgets them until the next run. Every check only reads, so a re-run rebuilds the same answer.

## The Ask card

An `ask` start holds its run with one approval card from `requestApproval`. The card has agent `wright`, `source: "tool"`, and a null `requesting_session`: the kernel holds the run, not a session. The card names the project, the action, its args, the rows, its effect class and what it changes. The owner decides it on the Approvals screen like any other card (`POST /approvals/:id/approve` / `deny`). The engine reads the decided card from the run row's `approval_id` and starts the run itself. `KERNEL_APPLIED_ACTIONS` is unchanged. The card's payload carries `source: "cockpit"` (`KERNEL_HELD_CARD_SOURCE`). A card with that marker and no requesting session is kernel-held, so `decideApproval` records the decision (`approval_decided`) but queues no message. Deciding a cockpit card wakes no Wright turn, and no turn can read the decision as leave to run the action itself. `docs/architecture/approvals.md` does not yet describe a card with no session; this section is where it is described.

## What a run is

A **command** is a kernel-launched session `/loomwright:<command> <args>`, with agent `wright`, cwd set to the workspace, and the frozen policy for its effect class (`cockpitCommandPolicy`). It runs under the session manager's admission (budget, cap), Stop/Kill, the rail and the approval gate. Its tokens count against Wright. Under every policy, the rail still denies a direct `gh pr merge` (`merge_blocked`). A command whose policy leaves out a script it cannot run without (`cockpitBlockedScripts`, `kernel/src/loomwright/action-policy.ts`) is always `manual` (`forced_manual: "policy_blocked"`): a session of it would be denied its first script call, so none is started, and its start answers a plain step that names the scripts. Under 18.3.0 that is the `janitor` command, which needs `janitor-report.sh` and `proc-registry.sh`; both are left out of every cockpit policy on purpose (`janitor-report.sh act` runs any picked row, a `force-unlock` row included, and `proc-registry.sh` runs `eval`). So the pinned `backlog-stale-runs` signal, which resolves to `janitor`, never starts a run. A **guarded action** runs its script by exact install path. `janitor-act` runs through `actJanitor` as-is; a picked row that janitor would `force-unlock` is refused. A guarded script gets the run's two signals (`runJanitorScript`: `execFile`, a 120-second timeout). The stop signal sends the script's `bash` SIGTERM and, if it has not ended 5 seconds later (`SCRIPT_STOP_GRACE_MS`), SIGKILL; the kill signal sends SIGKILL at once, cutting a stop's grace short. That is the session manager's Stop and Kill shape. Three things end a guarded run. The kill switch: while the script runs, the engine reads it every `GUARDED_KILL_SWITCH_POLL_MS` (1 second), and once it engages the run is stopped. The owner's Stop (`POST /loomwright/action-runs/:id/stop`). The owner's Kill (`…/kill`). After any of them no later step starts (janitor-act's `act` or its confirming read), and the run ends `failed` with an outcome that starts `kill_switch:`, `owner_stop:` or `owner_kill:` (the first reason, when more than one arrives), unless every step had already succeeded. Every run is recorded in `loomwright_action_runs` and marked `source: cockpit` in its args envelope and session events. Its status comes from `LOOMWRIGHT_ACTION_RUN_STATUSES`, which `app/src/api/contract.ts` mirrors as `LoomwrightActionRunStatus`.

Honest limit: a guarded action other than `janitor-act` is confirmed only through a fresh report read (`reportRowIds`). The kernel does not register that read yet: no 18.3.0 action needs it, and Loomwright's report rows have no shared id shape. Until it does, such an action's rows read `unconfirmed`, never `done`.

Honest limit: the kill switch's and the owner's Stop and Kill of a guarded script signal its `bash` only, not a process group (a session's Stop and Kill reach its recorded groups). A process the script started and that ignores its parent's end (a `git` mid-write, say) can outlive it until it finishes. An abort mid-`act` can leave janitor's act half-done, which janitor's own next read shows. A `running` row a stopped kernel left has no process behind it here, so its Stop answers `not_live` and `reconcileCockpitRuns` closes it at the next registration.
