# Supervisor Job: lc-2 — the kernel runs Loomwright reports, actions and readiness checks

## Environment
- **Project:** loomwright-studio (lane checkout `automate-2026-12-03-162227/L2`)
- **CLAUDE.md:** ✓ Found (fresh)
- **Git:** clean (0 files), branch: main
- **GitHub CLI:** ✓ Authenticated
- **Blockers:** 0 | **Warnings:** 0
- **Source requirement:** .supervisor/requirements/lw-cockpit/2026-12-03-170100-lc-2-the-kernel-runs-loomwright-reports-actions-and-readiness-checks.md
- **Base commit:** 2d565931169648f74ec413d405f5fdda130d5b2a

## Feasibility

**Verdict:** CAUTION

| # | Check | Verdict | Detail |
|---|-------|---------|--------|
| 1 | Tech Stack Compatibility | GO | Strict TypeScript + vitest kernel; `node:child_process` `execFile` already used for Loomwright scripts (`kernel/src/loomwright/attempt-leftovers.ts`). No new dependency. |
| 2 | Dependency Availability | GO | lc-1 is merged (`2d565931`): `resolveCockpitContract`, `PINNED_COCKPIT_CONTRACTS["18.3.0"]`, migration 27 tables and the seven 501 route stubs exist. |
| 3 | Architecture Fit | CAUTION | Console parts are CLI-safe (no session manager import, pinned by `kernel/test/feature-seams.test.ts`); route requests carry `sessions?` but no Loomwright install settings, and due work carries install settings but no session manager. Needs a composition seam in `kernel/src/kernel.ts` (Design decision 2). |
| 4 | Scope vs Supervisor Capability | CAUTION | Three parts (~20 files) in one PR; split by `context-bound` into 3 subtasks (reports ∥ actions, then readiness + routes). |
| 5 | Hard Blockers | CAUTION | (a) Needs files outside the item's Touches (approvals store, kernel.ts, route/contract pins) — recorded under `## Scope widening` for the coordinator (asked once at Phase 6 action 1a, `LP-SCOPE`). (b) This repo lives under `~/Documents` (D31-protected), so the kernel cannot run reports on it; the Validation 2 evidence must use a clone outside protected folders. (c) Live evidence steps (Ask card `once`, `/loomwright:backlog` in Auto spending tokens) need the owner. |

## Task

Build lc-2, the Loomwright cockpit engine, in the kernel: fill in lc-1's seven `501 not_built` cockpit routes (`kernel/src/console/loomwright.ts`) with three separate modules —

1. **Reports** (`kernel/src/loomwright/reports.ts`): run each resolved report (`resolveCockpitContract(...).reports`) as a plain read-only subprocess by exact install path (D53), asynchronously, one run per workspace+report (a second refresh joins), with the contract's host switch env, cwd the workspace, timeout `typical_seconds × 3` clamped to [60 s, 600 s] (a `null` `typical_seconds` uses 600 s), bounded stdout written atomically to `<dataDir>/loomwright-reports/<workspace_id>/<report>.json`; record failures (`failed` / `timeout` / `unreadable`, one-line reason) in `loomwright_report_results` without clearing `result_path` (stale, never nothing); evaluate signals (JSON pointer + op) against the last good body; an owner-set per-workspace refresh interval (whole minutes ≥ 5, no default), stored in the owner-only inspectable file `<dataDir>/config/loomwright-schedules.json` (no new migration), run from a console due work, skipped while the kill switch is engaged or the workspace reads `missing`/`unreadable`. Reports marked `host_mode_safe: false` by the host-mode probe are never run.
2. **Actions** (`kernel/src/loomwright/actions.ts`, `kernel/src/loomwright/action-policy.ts`): every resolved command and declared action is a cockpit action (Studio adds none; a dropped one is inert, its stored mode kept); start by `owner` / `wright` / `signal` in the action's mode (manual → plain-words step, no run; ask → one approval card holding the run, started on `once`; auto → start, no card); `manual_only`, `never_from_host` or a secret input → always manual; signal starts deduped on signal id + report fingerprint; guarded actions run their script by exact path like `actJanitor` (each row confirmed by a fresh report read); commands run as kernel-launched sessions `/loomwright:<command> <args>` agent `wright` under a frozen per-effect-class policy (`read` / `local-write` / `outward` = the existing D44/D45 policies) with `bash` admitted only for declared scripts by exact path; fixed exceptions in every mode (no merge except Loomwright's `--auto-merge` gate — `gh pr merge` stays `merge_blocked`; no force-unlock; no protected kernel file; an `exclusive` action refused while run state reads live or unreadable); every run under the budget, cap, Stop/Kill and kill switch, attributed to Wright, marked `source: cockpit`, recorded in `loomwright_action_runs`.
3. **Readiness** (`kernel/src/loomwright/readiness.ts`): started without blocking by `POST /workspaces` (18c) and on demand; each check `ok | missing | partial | unknown` with one line of evidence and its fix (an action or a plain manual step); checks: install resolves for this cwd, cwd not D31-protected, GitHub remote exists and `gh` can read it, base branch pinned, default branch has required checks (read as `kernel/src/loomwright/required-checks.ts` reads them), each setup module (contract, or 18.3.0's `setup-*.sh status`), and the reports' first run; a check that can't run is `unknown`, never `ok`; nothing in the checkout changes; re-run after any of its fixes ends.

Plus the routes and wiring (`kernel/src/console/loomwright.ts`, `kernel/src/console/workspaces.ts`, `kernel/src/kernel.ts`), the architecture doc `docs/architecture/loomwright-cockpit.md`, and the evidence page `docs/evidence/lc-2-cockpit-engine.md`. Non-goals: any screen (lc-3), any Wright tool (lc-4), installing Loomwright, user-scope reports beyond `scope: project`.

## Design decisions

- decision: how the report and guarded-action subprocesses are run (T2: new modules `reports.ts` / `actions.ts`)
  chosen: reuse the repo's existing injectable-runner idiom from `kernel/src/loomwright/attempt-leftovers.ts` (`JanitorRunner = (script, args, cwd) => Promise<string>`, `execFile("bash", …, {timeout, maxBuffer})`) — a new `ReportRunner` type of the same shape plus env and timeout, and `actJanitor` called as-is for `janitor-act`
  rejected: a new process library (e.g. execa) — fails "already in the lockfile" and "fits the stack" (no such dependency; `node:child_process` is the house idiom)
  rejected: a Claude session per report — D53 rejects it (spends tokens on a read a subprocess does)
  evidence: `grep -n "export type JanitorRunner" kernel/src/loomwright/attempt-leftovers.ts` → `62:export type JanitorRunner = (script: string, args: readonly string[], cwd: string) => Promise<string>;`; D53 row in `docs/DECISIONS.md`
  revisit when: a report needs streaming output or stdin, which `execFile` with a bounded buffer cannot give
  status: confirmed
- decision: how the CLI-safe console part reaches the session manager and the install settings (T2: `actions.ts`, `readiness.ts`)
  chosen: the engine functions of `reports.ts` / `actions.ts` / `readiness.ts` take injected deps (`sessions` start, Loomwright install settings, clock, runners); `kernel/src/kernel.ts` builds those deps once from its one `SessionManager` and install settings and registers them per store through `registerLoomwrightCockpit(store, deps)` exported from `kernel/src/console/loomwright.ts` (a module-level `WeakMap<Store, deps>`, read back by the routes and the part's due work); the console part takes only type imports of the session manager, and answers `503 cockpit_unavailable` when nothing is registered (the `studio` CLI)
  rejected: extending `ContributedRouteRequest` / `DueWorkContext` with new fields — partial on "blast radius" (touches `kernel/src/features/contribution.ts` 705 lines, `kernel/src/api/server.ts` 1001 lines and every contribution test) and still leaves signal starts in due work without a session manager
  rejected: importing the session manager from the console part — breaks the CLI-safe module graph pinned by `kernel/test/feature-seams.test.ts`
  evidence: `kernel/src/features/contribution.ts` `readonly sessions?: SessionManager;` on the route request; `kernel/src/loop/types.ts` `DueWorkContext` has `loomwright?: LoomwrightInstallSettings` but no sessions; `kernel/src/kernel.ts:545` `loomwright: { configured: options.sessions?.loomwrightPath, installedPluginsPath: options.sessions?.installedPluginsPath }`
  revisit when: a second feature needs the same route-level access to the session manager — then promote it to a `ContributedRouteRequest` field
  status: confirmed
- decision: where the per-command-effect session policies live (T2: `action-policy.ts`)
  chosen: a new `kernel/src/loomwright/action-policy.ts` holding two new frozen `ToolPolicy` constants (`read`: Claude read tools + `Skill` + `AskUserQuestion`, no `Write`/`Edit` outside the data dir, bash only for declared scripts by exact path; `local-write`: adds `Write`/`Edit` and the local git subcommands, no push and no `gh` write) and, for `outward`, re-exporting the existing `AUTOMATE_RUN_POLICY` / `REVIEW_PR_RUN_POLICY` / `MERGE_PARKED_RUN_POLICY` from `kernel/src/automate/launch.ts` unchanged (`cockpitCommandPolicy(effect, command)` picks one)
  rejected: adding the read / local-write policies to `kernel/src/automate/launch.ts` — no on "blast radius" (944-line file outside the map, a separate concern: `/automate` runs, not cockpit commands)
  rejected: one generic policy for all classes — no on the requirement (each effect class has its own frozen policy) and widens `read` commands to writes
  evidence: `grep -rn ": ToolPolicy = Object.freeze" kernel/src` → only `kernel/src/automate/launch.ts:344,378,403,418` (the D44/D45 outward run policies); no read or local-write run policy exists to reuse
  revisit when: Loomwright's contract declares per-command allowed scripts or tools, which would replace the hand-written lists
  status: confirmed
- decision: where the owner's per-workspace refresh interval is stored (no new store table)
  chosen: the owner-only inspectable file `<dataDir>/config/loomwright-schedules.json` (`{"<workspace_id>": {"path": "<resolved path>", "interval_minutes": N, "set_at": "<iso>"}}`), written with the repo's `writeFileAtomic` (`kernel/src/tools/handoff.ts`) like `config/away.json`; `config/` is in `PROTECTED_DATA_DIRS`, so no session's file tools can write it; an entry whose `path` differs from the saved workspace's path is ignored (a reused workspace id never inherits a schedule), and `POST /workspaces/:id/remove` drops the entry
  rejected: a migration 28 table — no on "blast radius": nine test files pin migration 27 as the last migration (`kernel/test/store.test.ts`, `auth.test.ts`, `brain-threads.test.ts`, `console-workspaces.test.ts`, `integrations-foundation.test.ts`, `integrations-github-app-migration.test.ts`, `integrations-github-declared.test.ts`, `phase-8-foundation.test.ts`, `playbooks-target-repo.test.ts`), and a migration number can collide with the other lane of this parallel run
  evidence: `kernel/src/console/away.ts` `export const AWAY_SETTING_FILE = join("config", "away.json");` and `writeFileAtomic(join(req.store.dataDir, AWAY_SETTING_FILE)`; `kernel/src/sessions/policy.ts` `export const PROTECTED_DATA_DIRS: readonly string[] = ["config", "app"];`; Plan Review attempt 1 listed the migration-27 pins
  revisit when: the cockpit needs a transactional join between schedules and other cockpit rows (then a migration, serialized across lanes)
  status: confirmed

## Acceptance Criteria

**Reports (Part 1)**
- [ ] AC1 — Given each pinned 18.3.0 report and each 18.3.0 `setup-*.sh status`, when the host-mode probe runs it on a real saved workspace (a clone outside D31-protected folders) with and without the contract's host switch env, then `docs/evidence/lc-2-cockpit-engine.md` records per script the output shape, the time taken and `git status --porcelain` before and after; a script that writes to the checkout is recorded `host_mode_safe: false`, the engine never runs it (a kernel-side set of probe-found unsafe reports, tested), and the evidence page names it for the owner's Loomwright side.
- [ ] AC2 — Given a saved workspace, when `POST /loomwright/workspaces/:id/refresh` names reports (or none: every resolved report), then each starts asynchronously and the response lists `started` and `joined`; a second refresh while one runs joins it (no second process); each run executes the resolved script by exact install path (admitted by `isInsideResolved`), cwd the workspace, the contract's host switch env, a timeout of `typical_seconds × 3` clamped to [60 s, 600 s] (null → 600 s), and a bounded stdout written atomically (temp file + rename) to `<dataDir>/loomwright-reports/<workspace_id>/<report>.json`.
- [ ] AC3 — Given a report run that exits non-zero, times out, prints non-JSON or answers a top-level `error`, when it ends, then its `loomwright_report_results` row records `failed` / `timeout` / `unreadable` with a one-line reason clipped to `LOOMWRIGHT_REPORT_REASON_MAX`, and the previous `result_path` and body are kept and served as stale (never replaced by nothing).
- [ ] AC4 — Given no interval is stored, when due work ticks, then no report runs (scheduled refresh off by default, no kernel default); given the owner sets an interval (`PUT /loomwright/workspaces/:id/schedule`, whole minutes ≥ 5, or null to turn it off; anything else 400 `invalid_input`), stored in `<dataDir>/config/loomwright-schedules.json` and dropped when the workspace is removed, then refreshes run on that interval and are skipped while the kill switch is engaged or the workspace reads `missing`/`unreadable`.
- [ ] AC5 — Given cached results, when `GET /loomwright/overview` is called, then per saved workspace it returns each report's status and age and the evaluated signal hits; `GET /loomwright/workspaces/:id` adds the cached bodies; every report value is treated as untrusted data: strings clipped, never run, followed or rendered as markup.

**Actions (Part 2)**
- [ ] AC6 — Given the resolved contract, when modes are read (`GET /loomwright/workspaces/:id/modes`), then every command and every declared action is a cockpit action and Studio adds none; a command the contract drops is inert (start refused `action_unknown`) and its stored mode row is kept.
- [ ] AC7 — Given any session tool, charter or Wright draft, when it tries to set a mode, then it cannot: the only writer is the owner console route `PUT /loomwright/workspaces/:id/modes` (`set_by = 'owner'`), and the part contributes no tool and no `studio` subcommand that sets a mode (tested).
- [ ] AC8 — Given an action started by `owner`, `wright` or `signal`, when its mode is `manual`, then nothing runs and the response returns a plain-words step plus any non-secret input it needs (never a kernel id or a CLI line to paste); when `ask`, then exactly one approval card holds the run, naming project, action, args, effect class and what it changes, and the run starts only on the owner's `once` (deny ends it `denied`); when `auto`, then it starts with no card. An action marked `manual_only`, `never_from_host` or needing a secret input is always manual whatever its stored mode; a `signal` start is deduped on signal id + report fingerprint (a run starts only on a changed report state).
- [ ] AC9 — Given a guarded action, when it runs, then its script runs by exact install path as `actJanitor` does and each row's outcome is confirmed by a fresh report read; given a command, when it runs, then it is a kernel-launched session `/loomwright:<command> <args>` under a frozen policy for its effect class with `bash` admitted only for declared scripts by exact path — `read`: no write outside the data dir; `local-write`: no push and no `gh` write; `outward`: the existing D44/D45 run policies; an interactive command's `AskUserQuestion` is held in Approvals.
- [ ] AC10 — Given any mode, when an action would merge (other than through Loomwright's `--auto-merge` gate), force-unlock, or write a protected kernel file, then it is refused (`gh pr merge` stays `merge_blocked`); an `exclusive` action is refused while the workspace's run state reads live or unreadable (single drain). Every run is under the budget, the cap, Stop/Kill and the kill switch, attributed to Wright (agent `wright`), marked `source: cockpit` on its `loomwright_action_runs` row and its session events, and recorded in `loomwright_action_runs` with a closed status set.

**Readiness (Part 3)**
- [ ] AC11 — Given the owner saves a workspace (`POST /workspaces`), when the save answers, then it has not waited for the readiness check, which runs in the background; given a check run, then each check reports `ok | missing | partial | unknown`, one line of evidence and its fix (an action name, or a plain manual step); the checks are: install resolves for this cwd; cwd not D31-protected; a GitHub remote exists and `gh` can read it; base branch pinned; default branch has required checks (read as `required-checks.ts` reads them); each setup module (contract `setup`, else 18.3.0 `setup-*.sh status`); the reports' first run.
- [ ] AC12 — Given a check that cannot run, then it reads `unknown`, never `ok`; given any check run, then `git status --porcelain` of the workspace is unchanged; given a fix action whose run ends, then readiness re-runs; and `POST /loomwright/workspaces/:id/readiness` re-runs it on demand, its result served on `GET /loomwright/workspaces/:id` and the overview.

**Validation**
- [ ] AC13 — Given the kernel suite, when `cd kernel && npm ci && npm test` runs, then it passes, with injected runners covering each report outcome, join-on-refresh, stale results kept, schedule off by default, each mode, each fixed exception, single drain, signal dedupe, no tool setting a mode, and each readiness state.
- [ ] AC14 — Given the running system on a clone of this repo outside D31-protected folders, when the lc-2 walk is done, then `docs/evidence/lc-2-cockpit-engine.md` records: the host-mode probe (AC1); a refresh whose overview shows janitor's actionable count and backlog's follow-up count with `git status` unchanged; one janitor row run in Ask (a card, `once`, the row gone on the next read); `/loomwright:backlog` in Auto completing as a kernel session; a fresh clone with no pinned base branch showing that check `missing`, then `ok` after its fix runs. A step that needs the owner (the `once` decision, the token spend) is recorded `owner-pending` with its exact steps, never claimed done.

## Scope widening
- kernel/src/approvals/store.ts
- kernel/src/kernel.ts
- kernel/test/console-foundation.test.ts
- kernel/test/console-contract.test.ts
- app/src/api/contract.ts
- app/src/api/contract.test.ts
- docs/ARCHITECTURE.md
- accepted: LP-SCOPE 2026-12-03

## Touched-file invariants

Stamped at base commit `2d565931169648f74ec413d405f5fdda130d5b2a`.

- **`kernel/src/console/loomwright.ts`** — keep: CLI-safe imports only (`never the Agent SDK, the session manager or \`kernel.ts\``), owner-only (`this part contributes no tool and no \`studio\``); mirror: the seven paths in `LOOMWRIGHT_COCKPIT_ROUTES` and their shapes in `app/src/api/contract.ts` (`LoomwrightOverviewResponse`, `LoomwrightActionStartResponse`); pinned by: `kernel/test/console-foundation.test.ts` (`is not built yet` — must be rewritten to the built behaviour) and `kernel/test/console-contract.test.ts` (`lc-1's seven routes are the Loomwright cockpit's`), `kernel/test/feature-seams.test.ts` (`SDK_IN_GRAPH`).
- **`kernel/src/console/workspaces.ts`** — keep: refusal before any write (`protected_folder`), the delete transaction (`if (removed) deleteLoomwrightCockpitRows(store, id);`); the readiness kick-off must not delay or fail the save answer; the remove route also drops the workspace's schedule entry (after the row delete commits; a failed file write never fails the remove — the path check covers it); CLI-safe value imports only (`never the Agent SDK, the session manager or \`kernel.ts\``); pinned by: `kernel/test/console-workspaces.test.ts` (`LOOMWRIGHT_COCKPIT_TABLES`).
- **`kernel/src/approvals/store.ts`** — keep: `KERNEL_APPLIED_ACTIONS` closed and unchanged (the cockpit card is not a kernel-applied tool: the engine reads the decided card and starts the run itself); one transaction per request (`return store.transaction(() => {`); allow `requesting_session` null for a kernel-held cockpit card (the column is nullable: `requesting_session INTEGER REFERENCES sessions(id)` in migration 11) without changing any session-backed request's behaviour; the decide path's `const launch = row.requesting_session === null ? undefined : runLaunchOf(store, row.requesting_session);` must stay null-safe; pinned by: `kernel/test/approvals.test.ts`.
- **`kernel/src/kernel.ts`** — keep: it stays the single composition root; reuse: the existing install settings `loomwright: { configured: options.sessions?.loomwrightPath, installedPluginsPath: options.sessions?.installedPluginsPath }` and the one `SessionManager` (`const manager = new SessionManager(`); pinned by: `kernel/test/feature-seams.test.ts` (`expect(kernel.contributions.contributors).toEqual(`).
- **`app/src/api/contract.ts`** — keep: the lc-1 section header (`// ---- lc-1: the Loomwright cockpit's seams`) and existing type names; mirror: every new kernel route and field (schedule, readiness) — `kernel/test/console-contract.test.ts` checks each kernel route against this file.
- **`app/src/api/contract.test.ts`** — keep: the closed PUT and DELETE lists (`holds a PUT only on the memory write`, `"PUT /loomwright/workspaces/:id/modes lc-1",`) and the path regex; extend the PUT list and its title with `"PUT /loomwright/workspaces/:id/schedule lc-2"` only; run with the app's own test command, since AC13 runs the kernel suite only.
- **`docs/ARCHITECTURE.md`** — keep the table rows for the three lc-1 cockpit tables (`filled by the cockpit engine, lc-2`); add one line pointing to `docs/architecture/loomwright-cockpit.md` and naming `config/loomwright-schedules.json` beside the data-dir files.
- **`kernel/test/console-foundation.test.ts`, `kernel/test/console-contract.test.ts`** — keep every unrelated pin (the three-table loop `for (const table of ["loomwright_report_results", "loomwright_action_modes", "loomwright_action_runs"])` stays as is: no table is added); rewrite only the `501 not_built` pin (`each of the seven routes answers 501`), the console contribution's due-work pin (`the away part's one due work`) and the route lists (now nine routes). No migration is added, so no migration-list pin moves.

## Closed enumerations touched

No store table or migration is added (Design decision 4). `grep -nF '"GET /loomwright/overview"' kernel/test/*.ts` → `kernel/test/console-contract.test.ts:314`, `kernel/test/console-foundation.test.ts:117`.

- **routes `PUT /loomwright/workspaces/:id/schedule`, `POST /loomwright/workspaces/:id/readiness`** (sibling: `PUT /loomwright/workspaces/:id/modes`) — must be named in: `LOOMWRIGHT_COCKPIT_ROUTES` (extend), `app/src/api/contract.ts` `CONTRACT_ROUTES` (extend), `app/src/api/contract.test.ts` closed PUT list (extend, the `PUT …/schedule` only; the `POST …/readiness` route is no PUT), `kernel/test/console-contract.test.ts` route table + lc-1 list (extend), `kernel/test/console-foundation.test.ts:117` list (extend).
- **`loomwright_action_runs.status` values** (new closed set in code, e.g. `awaiting_approval | running | done | failed | denied | refused | inert`; `status` is free TEXT in SQL — migration 27: "closed in code by lc-2, not in SQL") — must be named in: one exported const in `kernel/src/loomwright/actions.ts` and the `LoomwrightActionRun.status` type in `app/src/api/contract.ts` (extend from `string`).
- **readiness check states `ok | missing | partial | unknown`** — one exported const in `kernel/src/loomwright/readiness.ts`, mirrored in `app/src/api/contract.ts`.

## Pin mutations

| Pin | Mutation |
|-----|----------|
| `kernel/test/loomwright-reports.test.ts` join-on-refresh (one process for two refreshes) | delete the in-flight map lookup in `kernel/src/loomwright/reports.ts` so each refresh spawns |
| `kernel/test/loomwright-reports.test.ts` stale result kept on failure | set `result_path` to null on a failed run in `kernel/src/loomwright/reports.ts` |
| `kernel/test/loomwright-reports.test.ts` timeout clamp (null → 600 s, 5 s × 3 → 60 s) | remove the `Math.max(60_000, …)` clamp in `kernel/src/loomwright/reports.ts` |
| `kernel/test/loomwright-reports.test.ts` schedule off by default | make due work treat a missing schedule entry as a 5-minute interval |
| `kernel/test/loomwright-reports.test.ts` a schedule entry for another path is ignored | drop the `path` comparison in the schedule reader in `kernel/src/loomwright/reports.ts` |
| `kernel/test/loomwright-actions.test.ts` `manual_only` forces manual | delete the `manual_only` check in `kernel/src/loomwright/actions.ts` |
| `kernel/test/loomwright-actions.test.ts` ask holds until `once` | start the run before the approval is decided |
| `kernel/test/loomwright-actions.test.ts` signal dedupe | drop the fingerprint from the dedupe key |
| `kernel/test/loomwright-actions.test.ts` exclusive refused while run state live/unreadable | treat an unreadable run state as not live |
| `kernel/test/loomwright-actions.test.ts` `gh pr merge` stays `merge_blocked` under every effect-class policy | add `gh pr merge` to the outward policy's bash prefixes in `kernel/src/loomwright/action-policy.ts` |
| `kernel/test/loomwright-readiness.test.ts` a check that cannot run is `unknown` | return `ok` from the remote check when `gh` throws |
| `kernel/test/loomwright-readiness.test.ts` save does not wait for readiness | `await` the readiness run inside the `POST /workspaces` handler |
| `kernel/test/console-foundation.test.ts` routes answer built shapes (no `not_built`) | restore `notBuilt` as one route's handler in `kernel/src/console/loomwright.ts` |
| `kernel/test/loomwright-actions.test.ts` no tool or subcommand sets a mode (AC7) | add a `studio` subcommand to the loomwright console part that writes `loomwright_action_modes` |
| `kernel/test/loomwright-actions.test.ts` a denied Ask card starts nothing | start the run on any decided card, not only an approved `once` one, in `kernel/src/loomwright/actions.ts` |
| `kernel/test/loomwright-actions.test.ts` a dropped command is inert (`action_unknown`) | resolve the start against the stored mode rows instead of the resolved contract |
| `kernel/test/loomwright-readiness.test.ts` the check leaves `git status --porcelain` unchanged | have the base-branch check write `.supervisor/config.json` when it reads `missing` |
| `kernel/test/console-contract.test.ts` route lists now nine | drop `PUT /loomwright/workspaces/:id/schedule` from `LOOMWRIGHT_COCKPIT_ROUTES` in `kernel/src/console/loomwright.ts` |
| `app/src/api/contract.test.ts` closed PUT list includes the schedule write | drop the `PUT /loomwright/workspaces/:id/schedule` entry from `CONTRACT_ROUTES` in `app/src/api/contract.ts` |

## Subtask Structure

| # | Title | Acceptance Criteria Subset | Est. Files (modify/create) | Skills | Status |
|---|-------|---------------------------|---------------------------|--------|--------|
| 1 | Reports engine + schedule file | AC1 (kernel side), AC2, AC3, AC4 (engine + schedule file), AC5 (engine data), AC13 (reports) | 0 modify, 2 create | `skills/unit-testing/SKILL.md`, `skills/error-handling/SKILL.md` | LAUNCHABLE |
| 2 | Actions engine + per-effect policies | AC6, AC7 (engine), AC8, AC9, AC10, AC13 (actions) | 1 modify, 3 create | `skills/unit-testing/SKILL.md` | LAUNCHABLE |
| 3 | Readiness, routes, wiring, docs, evidence | AC1 (evidence), AC4 (route), AC5 (routes), AC7 (route), AC11, AC12, AC13 (readiness + route pins), AC14 | 8 modify, 4 create | `skills/unit-testing/SKILL.md` | BLOCKED (by #1, #2) |

### Subtask Contracts

```yaml
# Subtask 1
provides:
  - {kind: "file", path: "kernel/src/loomwright/reports.ts"}
  - {kind: "symbol", path: "kernel/src/loomwright/reports.ts", name: "refreshReports"}
  - {kind: "symbol", path: "kernel/src/loomwright/reports.ts", name: "evaluateSignals"}
  - {kind: "symbol", path: "kernel/src/loomwright/reports.ts", name: "reportTimeoutMs"}
  - {kind: "symbol", path: "kernel/src/loomwright/reports.ts", name: "LOOMWRIGHT_SCHEDULES_FILE"}
  - {kind: "symbol", path: "kernel/src/loomwright/reports.ts", name: "setReportSchedule"}
  - {kind: "file", path: "kernel/test/loomwright-reports.test.ts"}
requires: []
lanes:
  - "kernel/src/loomwright/reports.ts"
  - "kernel/test/loomwright-reports.test.ts"
external_requires:
  - "Loomwright 18.3.0 install (pinned report scripts) for the host-mode probe"

# Subtask 2
provides:
  - {kind: "file", path: "kernel/src/loomwright/actions.ts"}
  - {kind: "symbol", path: "kernel/src/loomwright/actions.ts", name: "startCockpitAction"}
  - {kind: "symbol", path: "kernel/src/loomwright/actions.ts", name: "cockpitActionsOf"}
  - {kind: "symbol", path: "kernel/src/loomwright/actions.ts", name: "LOOMWRIGHT_ACTION_RUN_STATUSES"}
  - {kind: "file", path: "kernel/src/loomwright/action-policy.ts"}
  - {kind: "symbol", path: "kernel/src/loomwright/action-policy.ts", name: "cockpitCommandPolicy"}
  - {kind: "file", path: "kernel/test/loomwright-actions.test.ts"}
requires: []
lanes:
  - "kernel/src/loomwright/actions.ts"
  - "kernel/src/loomwright/action-policy.ts"
  - "kernel/src/approvals/store.ts"
  - "kernel/test/loomwright-actions.test.ts"
external_requires: []

# Subtask 3
provides:
  - {kind: "file", path: "kernel/src/loomwright/readiness.ts"}
  - {kind: "symbol", path: "kernel/src/loomwright/readiness.ts", name: "runReadiness"}
  - {kind: "symbol", path: "kernel/src/loomwright/readiness.ts", name: "READINESS_STATES"}
  - {kind: "symbol", path: "kernel/src/console/loomwright.ts", name: "registerLoomwrightCockpit"}
  - {kind: "file", path: "kernel/test/loomwright-readiness.test.ts"}
  - {kind: "file", path: "docs/architecture/loomwright-cockpit.md"}
  - {kind: "file", path: "docs/evidence/lc-2-cockpit-engine.md"}
requires:
  - {from: "1", kind: "symbol", path: "kernel/src/loomwright/reports.ts", name: "refreshReports"}
  - {from: "1", kind: "symbol", path: "kernel/src/loomwright/reports.ts", name: "evaluateSignals"}
  - {from: "1", kind: "symbol", path: "kernel/src/loomwright/reports.ts", name: "setReportSchedule"}
  - {from: "2", kind: "symbol", path: "kernel/src/loomwright/actions.ts", name: "startCockpitAction"}
  - {from: "2", kind: "symbol", path: "kernel/src/loomwright/actions.ts", name: "cockpitActionsOf"}
lanes:
  - "kernel/src/loomwright/readiness.ts"
  - "kernel/src/console/loomwright.ts"
  - "kernel/src/console/workspaces.ts"
  - "kernel/src/kernel.ts"
  - "kernel/test/loomwright-readiness.test.ts"
  - "kernel/test/console-foundation.test.ts"
  - "kernel/test/console-contract.test.ts"
  - "app/src/api/contract.ts"
  - "app/src/api/contract.test.ts"
  - "docs/ARCHITECTURE.md"
  - "docs/architecture/loomwright-cockpit.md"
  - "docs/evidence/lc-2-cockpit-engine.md"
external_requires:
  - "a clone of this repo outside D31-protected folders, a running kernel and the owner for the live evidence steps (AC14)"
```

### File Impact Map

| Group | Files to Modify (lines at base) | Files to Create | Confidence |
|-------|----------------|-----------------|------------|
| reports (#1) | — | `kernel/src/loomwright/reports.ts`, `kernel/test/loomwright-reports.test.ts` | HIGH |
| actions (#2) | `kernel/src/approvals/store.ts` (974 — the single authority for approval rows; a small null-session allowance only) | `kernel/src/loomwright/actions.ts`, `kernel/src/loomwright/action-policy.ts`, `kernel/test/loomwright-actions.test.ts` | MEDIUM |
| readiness + routes (#3) | `kernel/src/console/loomwright.ts` (47), `kernel/src/console/workspaces.ts` (240), `kernel/src/kernel.ts` (634 — the single composition root; one wiring block), `kernel/test/console-foundation.test.ts` (372), `kernel/test/console-contract.test.ts` (461), `app/src/api/contract.ts` (2581 — the single authority for the app API contract; extend its lc-1 section), `app/src/api/contract.test.ts` (40), `docs/ARCHITECTURE.md` (332, supporting doc link) | `kernel/src/loomwright/readiness.ts`, `kernel/test/loomwright-readiness.test.ts`, `docs/architecture/loomwright-cockpit.md`, `docs/evidence/lc-2-cockpit-engine.md` | MEDIUM |

Module layout: each new responsibility has its own CREATE module (reports + schedule file, actions, per-effect-class policies, readiness); the schedule file reuses `writeFileAtomic` from `kernel/src/tools/handoff.ts` (as `config/away.json` does); the subprocess runner reuses `attempt-leftovers.ts`'s `JanitorRunner` idiom and `actJanitor` (no third copy); run-state liveness reuses `readRunState` / `summarizeRuns` from `kernel/src/automate/run-state.ts`; outward command policy reuses `AUTOMATE_RUN_POLICY` / `REVIEW_PR_RUN_POLICY` / `MERGE_PARKED_RUN_POLICY` from `kernel/src/automate/launch.ts`; required checks reuse `kernel/src/loomwright/required-checks.ts`; protected paths reuse `isProtectedPath` / `isInsideResolved` from `kernel/src/protected-paths.ts`.

## Parallelism Analysis

### Dependency Graph

```
Subtask 1 ──→ Subtask 3
Subtask 2 ──→ Subtask 3
```

### File Overlap Matrix

| Group A | Group B | Overlapping Files | Serialization Required |
|---------|---------|-------------------|----------------------|
| #1 | #2 | none | NO |
| #1 | #3 | none (#3 consumes #1's exports) | YES (requires) |
| #2 | #3 | none (#3 consumes #2's exports) | YES (requires) |

### Batch Plan
- **Batch 1:** Subtask 1, Subtask 2 (parallel — both have empty `requires`, no file overlap)
- **Batch 2:** Subtask 3 (after 1 and 2)
- **Recommended workers:** 2
- **Estimated batches:** 2

## Configuration
- **Workers:** 2
- **Mode:** parallel
- **Base Branch:** main
- **Estimated batches:** 2
- **Split reason:** context-bound

## Risk Assessment

| Risk | Impact | Source | Mitigation |
|------|--------|--------|-----------|
| Needs 7 files outside the item's Touches (approvals store, kernel.ts, two kernel route-pin test files, app contract and its test, ARCHITECTURE.md) | MEDIUM | Feasibility (Phase 2.5) | Recorded under `## Scope widening` as `pending-coordinator`; each is the minimal seam (Design decision 2 keeps `contribution.ts` / `server.ts` untouched; Design decision 4 adds no migration, so no migration-list pin moves and no migration number can collide with the other lane) |
| The console part is CLI-safe but must reach the session manager and install settings | MEDIUM | Feasibility (Phase 2.5) | Per-store engine registry composed in `kernel.ts`; console part imports types + registry only; `feature-seams.test.ts` stays green; no engine registered ⇒ `503 cockpit_unavailable` |
| Three parts in one PR | HIGH | Feasibility (Phase 2.5) | `context-bound` split into 3 subtasks with separate modules and test files (the requirement's own mitigation) |
| An Auto signal action loops | MEDIUM | Source requirement | Dedupe on signal id + report fingerprint (hash of the evaluated field values); pinned by a test |
| An Ask card has no requesting session; `decideApproval` posts the decision as a `message` to the card's agent | MEDIUM | Analysis (Phase 3) | The engine reads the decided card (by `approval_id` on its run row) and starts the run itself; the card carries agent `wright` so the message reaches Wright's thread as a notice only; tested that `deny` starts nothing |
| This repo is under `~/Documents` (D31): the kernel refuses to save or run there | MEDIUM | Feasibility (Phase 2.5) | AC14 evidence uses a clone outside protected folders; the probe records the path used |
| Live evidence needs the owner (the `once` decision, tokens for `/loomwright:backlog` in Auto) | MEDIUM | Feasibility (Phase 2.5) | AC14: such steps are recorded `owner-pending` with exact steps, never claimed done |
| `janitor-report.sh --json` took 73 s; pinned `typical_seconds` is null | LOW | Source requirement | null ⇒ 600 s ceiling; the async refresh never blocks a route |
| Attributing owner-started runs to Wright vs D24 | LOW | Source requirement assumption | Checked: D24 sets limits per agent in tokens and sessions; counting cockpit runs against Wright's budget is consistent with it — no conflict |

## Skill References
- `skills/unit-testing/SKILL.md` — vitest with injected runners and fake clocks for each outcome
- `skills/error-handling/SKILL.md` — never-throw report/run recording with one-line reasons

## Handoff
```
/supervisor job: .supervisor/jobs/pending/2026-12-03-lc-2-loomwright-cockpit-engine.md
```

## Outcome
- **Status:** completed_with_escalation
- **Completed:** 2026-12-03T15:05:02Z
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/353
- **Branch:** feature/lc-2-loomwright-cockpit-engine
- **Files changed:** 25
- **Heal loop ran:** true
- **Heal decision:** ESCALATED
- **Heal iterations:** 1
- **Heal reason:** needs_human
- **Heal remaining issues:** 4
- **Red team advisory:** disabled
- **Until-mergeable dispatched:** false
- **Test guard:** unarmed (marker_missing)
- **Summary:** lc-2 cockpit engine (reports, actions, readiness, nine routes, kernel wiring, docs, evidence) built in 3 subtasks and merged into PR #353. The Phase 4.5 review returned NEEDS_HUMAN twice. The owner needs to decide on the AC14 janitor row in Ask, which can't be reached under 18.3.0 (janitor-act is manual_only, and the janitor command's local-write policy excludes janitor-report.sh). One fix round (876b6753) fixed 4 MEDIUM findings. Round 2 found a new HIGH introduced by that fix: signal dedupe has no hit-episode bound, so hit -> clear -> hit at the same value never starts again. Two MEDIUMs are also still open: no per-run Stop for guarded scripts, and the sortedJson copy. All are itemised in the PR escalation comment. The kernel suite passes (5995 passed); all 19 pin mutations were applied by hand and held. AC14 live steps are owner-pending.

## Not verified
- **console routes + kernel.ts wiring** — exercised by subtask 3, not by subtask 1's worker (subtask 1)
- **real 18.3.0 scripts in host mode** — probe run by subtask 3 (subtask 1)
- **subtask 3 routes + kernel.ts composition** — built after this subtask (subtask 2)
- **live cockpit session under read/local-write policies** — no token spend (subtask 2)
- **janitor-act against real janitor-report.sh** — injected runners only (subtask 2)
- **running kernel daemon + app UI** — the walk ran the engine in-process (subtask 3)
- **AC14 Ask janitor row, Auto /loomwright:backlog, cockpit-run base-branch fix** — owner-pending (subtask 3)
- **setup-providers.sh check** — may spend tokens, owner-pending (subtask 3)
