# lq8 — A page run may pass Loomwright's `--limit`, `--parallel` and `--max-tokens`, and Studio keeps parallel lanes under its controls

## Status: pending

> **Built (branch `claude/lq8-parallel-limit-e68b62`, D60 approved 2026-12-06), not merged, not yet walked live.** Flags through Start, prompt and resume; the api-key and `init-check` gates; `AUTOMATE_PARALLEL_RUN_POLICY` checked against the 18.11.0 fixture (`parallel` kind); the lane watch (link, usage into the budget ledger, billing check, stop on Stop all / owner Stop / Kill); `GET …/lanes` and `POST …/lanes/answer`; the Start Options and the Queue tab's lanes. lq6's live walk checks the Validation list below.

**As the** owner,
**I want** a page Start to pass Loomwright's own `--limit N`, `--parallel N` and `--max-tokens T`,
**so that** Studio stops cutting Loomwright's features (owner, 2026-12-06: "Studio is a UI for Loomwright"), while a parallel run's lanes still count against the Manager's limits, stop on Stop all, and show their state and questions on the page.

## Why
- A page start sends only `/loomwright:automate --backlog <path> --inline-phases` (`pageRunPlan`, `kernel/src/loomwright/actions.ts`; `automateRunPrompt`, `kernel/src/automate/launch.ts`). D40, D43, D44 and D45 each say "no `--parallel`", because lanes run as `nohup claude -p` outside the kernel.
- The owner decided on 2026-12-06: a lane's ordinary push and PR creation going straight out is fine (gaps get fixed in Loomwright; merge and force-push stay blocked, as Loomwright's lane deny list already does); build exact lane cost counting; build Stop all reaching lanes; update the run's allowed-command list for parallel mode.

## Facts checked (Loomwright 18.11.0, CLI 2.1.333, 2026-12-06)
- **Bounds.** `--parallel` 1 to 10 (`init-check`: `parallel_out_of_range`); N > 1 refuses `--inline-phases` (`inline_phases_in_parallel_lane`); `--parallel 1` needs branch mode (`single_lane_requires_branch_mode`); `--auto-merge` is refused with any N. `--max-tokens T` is a whole-run ceiling across lanes. `## Run Config` persists `limit`, `parallel`, `max_tokens`, `cheap`, `auto_gates`; a bare `--resume` keeps them and re-plans waves itself (`plan-waves`). `--inline-phases` is not persisted.
- **Spawn.** `lane-launch` and `phase-launch` run `nohup … env <markers> claude -p --output-format stream-json …` with the coordinator's environment minus `CLAUDE_PID`, `CLAUDECODE` and `LOOMWRIGHT_HOLDER_PID` (`automate-lanes.d/launch.sh`). Lane flags deny `gh pr merge`, `--admin`, the merge API calls, every `git push --force*` form and a push to the base branch.
- **Billing (probed).** A Bash tool child of a CLI session inherits `ANTHROPIC_API_KEY` (`printenv` from a `claude -p` Bash call printed it; `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` unset). In a clean environment, `claude -p` with `ANTHROPIC_API_KEY` set uses it (`apiKeySource: "ANTHROPIC_API_KEY"`; a fake key fails 401, no fallback). With no key it silently uses the stored claude.ai login (`claude auth status`: `authMethod: "claude.ai"`). Every stream's `system/init` line names `apiKeySource`.
- **Usage source.** Each `result` line carries a `uuid`, `session_id`, `modelUsage` (per model, subagents included) and `model_usage_since_last_result` (this result's own share). Assistant lines carry streaming partial usage only. Logs append: a lane's `<primary>-lanes/<parent>/L<n>.stream.log` (kept after removal); its phase sessions' `<lane>/.supervisor/automate/<lane_run>.phase/<phase>/stream.log`, copied into `<primary>-lanes/<parent>/salvage/*/supervisor/…` by `lane-remove` before it deletes the lane. Loomwright's own ledger counts only what SubagentStop saw.
- **Stop.** `lane-remove <lane_dir> --stop` runs every refusal before it signals (`REFUSE-BEFORE-STOP`, `remove.sh`): an open question, a dirty working tree, unpushed commits, unpushed metadata, a `gone` PR, a leftover marker. So it stops and removes only a lane whose work is already safe; an in-flight lane is refused, untouched. `proc-registry.sh reap` never touches a running entry. The one Loomwright-recorded stop for a running lane is its registry stop hint, `kill -TERM <_lane-run wrapper pid>` (the wrapper passes TERM to its session and writes `.died`); the lane is then resumable with `lane-launch --continue`.
- **Kernel reach.** A lane is re-parented to launchd once its `bash` tool call returns, so the kernel's Stop and Kill of the coordinator (its process group and recorded tool groups) do not reach it.

## Acceptance Criteria
- [ ] **Flags.** `pageRunPlan` accepts `["--backlog", <listed plan>]` followed by any of `--limit N` (a positive whole number), `--parallel N` (1 to 10) and `--max-tokens T` (a positive whole number), each at most once, in any order; anything else is `invalid_input`. No Studio default: an absent flag is not sent (invariant 1). The queued payload carries them as checked numbers; the kernel builds the prompt from them, never from text.
- [ ] **Prompt.** Without `--parallel`: `/loomwright:automate --backlog <path> [--limit N] [--max-tokens T] --inline-phases`. With `--parallel N`: the same with `--parallel N` and **no** `--inline-phases`. A page `resume` is unchanged for a sequential run; for a run whose `## Run Config` carries `parallel:`, the resume is a bare `--resume <run_id>` with no `--parallel` and no `--inline-phases` (Loomwright keeps the config and re-plans).
- [ ] **Start row.** Each plan row's Start has three optional owner fields, Limit, Parallel and Max tokens, each empty by default ("Loomwright's default"), checked against the same bounds before sending, with Loomwright's own refusal (from `init-check --parallel N`, read by exact install path) shown in words. Before queueing a `--parallel` start the kernel runs `init-check --parallel N` and refuses with its reason (c).
- [ ] **Cost.** For a kernel-started run with lanes, the kernel totals every lane and lane-phase session's real usage from their stream logs (each `result`'s `model_usage_since_last_result`, once per `uuid`, kept across lane removal through the salvage copy), records it in the `budget` ledger against the run's crew member (the Manager for a page run) with the run's session, so the Manager's `tokens_per_day` and the usage screen include it (D24). A session that ended with no `result` line is counted from what it wrote and marked partial. The Queue tab shows each parallel run's lane total beside its coordinator's.
- [ ] **Billing guard.** Start offers `--parallel` only while the kernel's provider is `api-key` (`parallel_needs_api_key` otherwise). The kernel reads each lane and lane-phase stream's `system/init` `apiKeySource`; any other value stops the run as Stop all does, records `lane_auth_not_api_key` and notifies the owner.
- [ ] **Stop all and Kill.** For a kernel-started run's live lanes (from `lane-status --json`), `lane-remove <lane_dir> --stop` first; for a lane it refuses, `kill -TERM` of the `_lane-run` wrapper only after Loomwright's liveness proof (pid, `ps -o lstart=` equal to the lane table's, command line `_lane-run <lane_dir>`), the lane kept for `lane-launch --continue`. Every lane stop or refusal is one event and shows on the page in words. Never a bare kill of a pid the kernel did not verify.
- [ ] **Run policy.** A parallel run gets its own frozen policy (`AUTOMATE_PARALLEL_RUN_POLICY`): the backlog policy plus the coordinator's documented commands (`skills/automate-loop/lanes.md`) admitted by exact script path and allow-only subcommand, with `automate-wave.sh wave-build` and the close-out's trail pushes admitted (e). Tested against the 18.11.0 instructions fixture as 28q did; every command the fixture names is either admitted or listed as left out with its reason.
- [ ] **Lanes on the page.** The Queue tab shows a parallel run's lanes from `lane-status --json` (read by exact install path): state, item, PR, tokens (from the kernel's own count), and pending questions from `lane-status --inbox --json`. A question is answered on the page through a new owner route that runs `lane-answer <lane_dir> <tool_use_id> --owner-command '<the run's command>'` with the question's own labels only; the API server refuses it to a kernel-started session.
- [ ] Tests for each piece; `cd app && npm test`, `cd kernel && npm test`, both typechecks and `bash scripts/check-docs.sh` pass (except the known `test/loomwright-installed-cockpit.test.ts`).

## Non-goals
- `--auto-merge`, `--cheap`, `--folder`, free prompts (unchanged from lq2).
- Changing Loomwright. Gaps found here are filed to Loomwright (owner, 2026-12-06).
- Merging a wave PR (the owner merges it, as Loomwright says; lq4 stays parked).

## Owner decisions
- 2026-12-06: a lane's ordinary push and PR creation going straight out, without Studio's approval card, is fine; gaps get fixed in Loomwright; merge and force-push stay blocked.
- 2026-12-06: build exact lane cost counting; build Stop all reaching lanes; update the run's allowed-command list for parallel mode.
- 2026-12-06 (D60 approved, "Approve, build"): (a) lane usage counts against the project's Manager; (b) `--parallel` only on the api-key provider, and any lane session whose `apiKeySource` is not `ANTHROPIC_API_KEY` stops the run and notifies; (c) no Studio branch-mode rule, Loomwright's `init-check --parallel N` decides; (d) `lane-remove --stop` first, then for a refused lane Loomwright's recorded stop (TERM the verified `_lane-run` wrapper), lane kept for `--continue`, gap filed to Loomwright; (e) the coordinator's admitted `wave-build` and trail pushes go out without a card.

## Validation (lq6's live walk, `vikashruhilgit/studio-sandbox` only)
- A page Start with `--parallel 2 --limit 2` on a two-item plan: two lanes, each item's PR opened by its lane with no approval card, the wave PR opened, no merge.
- Lane tokens on the Queue tab equal the sum of the lanes' `result` lines; the Manager's usage row grows by the same amount.
- Stop all mid-wave: what each lane did (stopped, or refused with Loomwright's reason) shows on the page.
- A lane question answered from the Queue tab resumes that lane.
- Every lane's `system/init` reads `apiKeySource: "ANTHROPIC_API_KEY"`.

## Touches
- `kernel/src/loomwright/actions.ts`, `kernel/src/automate/launch.ts`, `kernel/src/automate/resume.ts`, a new `kernel/src/automate/lanes.ts` (lane reads, usage, stop), a migration for counted lane results, the cockpit routes, `app/src/screens/loomwright/PageStart.tsx`, `RunQueue.tsx`, `app/src/api/contract.ts`, `docs/DECISIONS.md`, `docs/architecture/automate.md`, `docs/architecture/loomwright-cockpit.md`, tests beside each.

## Depends on
- lq5 (PR #380, branch `claude/lq5-page-controls-c0e5fe`).
