# Supervisor Job: 23s — a failed run attempt can be discarded from Studio

## Environment
- **Project:** starfish-clone (Loomwright Studio)
- **CLAUDE.md:** ✓ Found (fresh)
- **Git:** clean (0 files), branch: main
- **GitHub CLI:** ✓ Authenticated
- **Blockers:** 0 | **Warnings:** 0
- **Source requirement:** .supervisor/requirements/phase-8-23/2026-11-18-030000-s-a-failed-run-attempt-can-be-discarded-from-studio.md
- **Base commit:** f646e7313f61300b253fb4c3cdbf3ef578958a18

## Feasibility

| # | Check | Verdict | Detail |
|---|-------|---------|--------|
| 1 | Tech Stack Compatibility | GO | Strict TypeScript kernel (vitest) and the React app; no new language or framework. |
| 2 | Dependency Availability | GO | No new dependency: `node:child_process` `execFileSync` is already used by `kernel/src/loomwright/run-lock.ts` and `run-state-checkout.ts`. |
| 3 | Architecture Fit | CAUTION | The kernel has never deleted a branch or run `git push`. Invariant 3 needs the owner's separate confirm for the remote delete. `kernel/test/automate-merge-check.test.ts` scans `kernel/src/automate/` for any process start, so the git and Loomwright-script calls go under `kernel/src/loomwright/`. |
| 4 | Scope vs Supervisor Capability | CAUTION | 23 files (16 modify, 7 create), over the 12-file one-worker bound, so it is split `context-bound` into kernel, then app. |
| 5 | Hard Blockers | CAUTION | Two things are unverified. (a) How `janitor-report.sh --json` and `act --confirm` behave when the kernel process runs them. (b) Whether the service environment has git push credentials (23h: `gh` was not on the service `PATH`). Gap 2 is still open in Loomwright 18.1.2: `close-stranded-run.sh` runs only as a SessionEnd hook, and janitor lists no stale `running` `state.md`. |

**Overall Verdict:** CAUTION

## Task
**Goal:** Add a "Discard attempt" action to a Parked or stranded run card. It removes exactly what the failed attempt left: its local branch, and its remote branch after a separate confirm. It withdraws the attempt's pending approvals without queuing any continuation. It clears Loomwright leftovers only through Loomwright's own janitor `act`, and shows (and files a finding for) anything Loomwright has no sanctioned step for. The next Resume then runs the item fresh.

**Problem Statement:**
The owner needs to start a failed run attempt over from Studio, because today that takes hand steps in an agent shell.
Currently a Parked or stranded card offers only Resume, Reply and Retire. After 23r's attempt, starting `automate-2026-11-17-001` cleanly took several hand steps. The owner ran `git branch -D` and `git push origin --delete` for `feature/cheer-sh`. Duplicate approval 56 was left undecided, because deciding it would continue superseded session 226 (the 23o path in `decideApproval`). A scratch file was removed by hand, and a stale Supervisor `state.md` was left as it was. This causes product gaps that only a shell can close.
Success looks like this: from a run card in a state like 23r's, one Discard leaves no attempt branch (local or remote) and no pending approval from that attempt, starts no session by withdrawing it, and the next Resume reaches the driver's `run` spawn on a clean checkout.

## Design decisions
- decision: where the kernel's git calls for the discard live (local branch delete, remote existence read, remote delete)
  chosen: a new module `kernel/src/loomwright/attempt-branch.ts` with one `runGit`-shaped helper (`git -C <checkout> -c safe.bareRepository=explicit <fixed args>`, `execFileSync`, a timeout), mirroring `kernel/src/loomwright/run-state-checkout.ts`
  rejected: exporting `runGit` from `kernel/src/loomwright/run-state-checkout.ts` — blast radius partial: it is 562 lines and the session gate's lookup module, and a write path (`branch -D`, `push --delete`) does not belong beside its read-only lookups
  rejected: a file under `kernel/src/automate/` — fits the CLAUDE.md stack: no; `kernel/test/automate-merge-check.test.ts` "scans: nothing under kernel/src/automate/ … a way to start a process" refuses `execFile` there
  rejected: having a kernel run session (an LLM) do the cleanup — fits the CLAUDE.md stack: no; invariant 2 (an LLM never owns lifecycle), and every run policy denies a push (`LOOMWRIGHT_DENIED_SUBCOMMANDS`)
  reuse: AC1's local-branch existence check imports the read-only `isLocalBranch` that `kernel/src/loomwright/run-state-checkout.ts` already exports, instead of a new lookup; only the writes and the `ls-remote` / worktree reads are new
  evidence: `grep -rln execFile kernel/src` → `loomwright/run-state-checkout.ts`, `loomwright/run-lock.ts`, `sessions/spawner.ts`, `auth/keychain.ts`; none under `automate/`
  revisit when: a shared kernel git module exists that both the session gate and the discard can import
  status: confirmed
- decision: how the attempt's pending approvals are withdrawn without being decided
  chosen: a new `withdrawForDiscard` in the existing `kernel/src/approvals/replace.ts`, which reuses its `withdrawReplaced` idiom. The kernel denies each row (`decided_by: "kernel"`, `WHERE id = ? AND status = 'pending'`) and writes one `approval_decided` event carrying `withdrawn_for_discard: <run_id>`. It queues no message and no `continue`. `ApprovalView` surfaces `withdrawn_for_discard` the way it surfaces `replaced_by`.
  rejected: a new `withdrawn` value in `APPROVAL_STATUSES` — blast radius no: a closed enum across the kernel store, routes, CLI, the app's `ApprovalStatus` and every status-reading screen, for no behaviour that `decided_by: kernel` plus an event field does not already give
  rejected: `decideApproval(…, "deny")` — fits the stack no: it always `enqueueEvent`s a message or, for a run session, a `continue` (23o), which is exactly the stray session 229 the requirement forbids
  evidence: `kernel/src/approvals/replace.ts` "A withdraw only ever denies (invariant 3): it never approves, never uses or consumes a grant, and queues no decision message"
  revisit when: Approvals needs to filter withdrawn rows separately from denied ones
  status: confirmed
- decision: how Loomwright leftovers are cleared
  chosen: a new module `kernel/src/loomwright/attempt-leftovers.ts`. It runs Loomwright's own `janitor-report.sh --json --root <checkout>` (read) and `janitor-report.sh act --confirm --root <checkout> <row id>…` (act) from the newest kernel run session's `loomwright_path`, through an injectable `ScriptRunner` the way `kernel/src/loomwright/run-lock.ts` runs `run-lock.sh`. It also reads (never writes) `<checkout>/.supervisor/state.md` and reports a non-terminal `status` as `no_sanctioned_step` (gap 2).
  rejected: Studio deleting or rewriting `.supervisor/` files itself — fits the CLAUDE.md stack no: invariant 4, and the requirement says "It never edits Loomwright's files itself"
  rejected: writing a `session_end` into `state.md` — the requirement says this "would forge Loomwright's log"
  rejected: acting on every matching janitor row — blast radius no: `sweep-apply` and `worktree-prune` have no per-path filter ("picking ANY sweep row applies the WHOLE sweep"; "picking ANY wtp row prunes every prunable record"), so one row would remove other runs' worktrees the confirm never showed. Discard acts only on the per-row actions in `DISCARD_ACTIONS` (`config-restore`, `lock-reclaim`). Every other matching row (`sweep-apply`, `worktree-prune`, `lane-remove`, `wave-prune`, `reap`, `stop-unregistered`) is shown under `unsupported` as `not_acted_by_discard: <action>` (use /janitor), and `force-unlock` is never used.
  evidence: Loomwright 18.1.2 `scripts/janitor-report.sh` header: "`act`, which runs ONLY the rows the owner picked, each through its existing guarded helper after a re-check", "ROW IDS … A row whose identity changes … gets a NEW id, so `act` with the old id refuses it", and "ALWAYS exits 0, a refusal too" (refusals are `janitor: refused <id> — <why>` lines; with `CI` set it prints one report-only line and acts on nothing; `--json` needs `jq`, present at `/usr/bin/jq` on the owner's Mac)
  revisit when: Loomwright ships a sanctioned manual close for a stranded Supervisor run (then the `state.md` row becomes actionable)
  status: confirmed
- decision: where the Discard routes live
  chosen: a new GUI part in `kernel/src/gui/discard-attempt.ts` (`discardAttemptPart`, appended to `GUI_PARTS`). It imports the read helpers it needs from `kernel/src/gui/paused-runs.ts`, which exports them.
  rejected: appending the routes to `kernel/src/gui/paused-runs.ts` — blast radius partial: it is 453 lines and would pass the 500-line threshold with a separate concern (writes that delete branches)
  evidence: `kernel/src/gui/index.ts` `GUI_PARTS` lists one part per concern; `kernel/test/gui-foundation.test.ts` `PART_NAMES` pins the order
  revisit when: the paused-runs part is split into its own folder
  status: confirmed
- decision: what "files a Loomwright finding" means
  chosen: an inspectable markdown file under the Studio data dir (`<dataDir>/loomwright-findings/<YYYY-MM-DD>-<run_id>-<kind>.md`, written once and never overwritten) plus one `loomwright_finding_filed` event that names its path. Nothing leaves the machine.
  rejected: opening an issue on the Loomwright GitHub repo — fits the CLAUDE.md stack no: invariant 5 (integrations are optional; Studio must work with none), and it is an outward action the requirement did not ask the kernel to take
  evidence: CLAUDE.md invariant 8 ("Memory is inspectable files (markdown under the Studio data dir)"); `grep -rni "loomwright finding" kernel/src docs` → no existing mechanism
  revisit when: the owner wants findings sent upstream through the GitHub connector (an approval-gated action)
  status: confirmed
- decision: where the card's Discard confirm lives in the app
  chosen: a new component `app/src/screens/tasks/DiscardAttempt.tsx` (plan fetch, the itemised confirm, the separate remote confirm, the outcome list). `ParkedRunCard.tsx` mounts it with one button, and the callback is wired the same optional way as `onRetire`.
  rejected: inlining it into `app/src/screens/tasks/ParkedRunCard.tsx` — blast radius partial: it is 406 lines, and a two-stage confirm with its own fetch and outcome list would push it past the 500-line threshold with a separate concern
  rejected: a shared confirm-dialog component — already in the repo: no; `grep -rnE "export function \w*Confirm\w*|ConfirmDialog" app/src` finds none, and Retire's confirm is inline in the card
  evidence: the Retire wiring in `TasksViews.tsx` (`{...(onRetire === undefined ? {} : { onRetire })}`) and `TasksScreen.tsx` (`const result = await retirePausedRun(api, run);`)
  revisit when: a third card action needs the same two-stage confirm (then extract a shared component)
  status: confirmed

## Acceptance Criteria
- [ ] **AC1 (the plan lists exactly what will go).** Given a run listed by `GET /automate/paused-runs` (parked or `stranded: true`), when the owner calls `GET /automate/paused-runs/:run_id/discard-plan?agent=&checkout=`, then the 200 body lists every one of these and changes nothing:
  - `local_branch`: the run file's `## Current` `branch:` and, when different, `.supervisor/state.md`'s `branch:`, each only if `refs/heads/<b>` exists;
  - `remote_branch`: the same name if `origin` has it (`git ls-remote --heads origin refs/heads/<b>`), else `null`, marked `needs_separate_confirm: true`;
  - `approvals`: the ids of pending approvals whose requesting session is a kernel run session of this run in this checkout. The session is found with `runLaunchOf`, as `runApprovalPending` finds it, and then matched on the run id: a launch that names a `run_id` must name this run's, and only a launch that names none (a backlog launch) is matched by checkout alone;
  - `leftovers`: the janitor rows (`id`, `what`, `action`) whose `what` or `evidence` names the run id or the attempt branch and whose `action` is in `DISCARD_ACTIONS` (`config-restore`, `lock-reclaim`: each acts on its own row only);
  - `unsupported`: things Discard does not clear, shown with their reason. These are a non-terminal `state.md` (`no_sanctioned_step`), every other matching janitor row with an action other than `none` (`not_acted_by_discard: <action>`, e.g. `sweep-apply`, whose act applies the whole sweep), every matching row whose action is `none` (`janitor_no_action: <janitor's reason>`, e.g. the run's config backup while its run is not done), and the untracked paths outside `.supervisor/` (`untracked_not_removed`: shown, never deleted);
  - `plan_id`: a hash of all of the above.

  A branch that equals the resolved base branch or `main`, or is checked out in the checkout or in any worktree (`git worktree list --porcelain`), is never listed for deletion. The plan reports it under `refused` with its reason (`base_branch` / `checked_out` / `checked_out_worktree`). Every git and janitor call has a timeout. A janitor `--json` failure (no `jq`, `CI` set, unparseable output) makes `leftovers` empty and adds one `unsupported` entry `janitor_unreadable: <why>`.
- [ ] **AC2 (one Discard does exactly the plan).** Given that plan, when the owner sends `POST /automate/paused-runs/:run_id/discard` with exactly `{agent, checkout, plan_id, remote}` and `remote: false`, the kernel recomputes the plan **outside** the store transaction (the git, `ls-remote` and janitor reads). It then opens one short transaction that re-checks the AC4 blocks, compares `plan_id`, withdraws the approvals and appends the events. A changed plan answers 409 `plan_changed` with nothing done. Only after that commit does it run the slow actions, in this order:
  - **withdraw** (in the transaction): `withdrawForDiscard` sets each listed approval to `denied` with `decided_by: "kernel"`, and its `approval_decided` event carries `withdrawn_for_discard: <run_id>`. No `event_queue` row and no session is created for it;
  - **janitor**: `janitor-report.sh act --confirm --root <checkout>` on exactly the listed leftover ids. Each row's outcome is read from act's output, since act always exits 0. A `janitor: refused <id> — <why>` line is `failed: <why>`. A `janitor: act <id> — …` line that reports a failure (`config-restore: failed`, `lock-reclaim: acquire refused`) is `failed: <the line's text>`. Any other `janitor: act <id> —` line is `done` only when a fresh `--json` re-read no longer lists that row id, and is `failed: row_still_listed` otherwise. A report-only line or a missing line is `skipped`;
  - **local branch**: `git branch -D <b>`, after the janitor step;
  - **findings**: one finding file per `no_sanctioned_step` entry only, with a `loomwright_finding_filed` event (untracked paths, `not_acted_by_discard` and `janitor_no_action` rows are shown, never filed);
  - **record**: one `automate_attempt_discarded` event `{checkout, run_id, branch, remote_deleted, approvals, leftovers, findings}`.

  It answers 200 with a per-step outcome (`done` / `failed: <reason>` / `skipped`). The remote branch is untouched.
- [ ] **AC3 (the remote delete needs its own confirm).** Given a plan with a `remote_branch`, when the POST carries `remote: true`, then the kernel also runs `git push origin --delete refs/heads/<b>` after the local branch step. It does this only for that exact name, never for a `refused` branch, and reports a failure (no credentials, network, timeout) as that step's `failed:` outcome without undoing the local steps. With `remote: false` nothing is pushed.
- [ ] **AC4 (refused while anything could still run).** Given a run that is live, has a resume or continuation queued, or whose run state can't be read, when the owner sends the POST, then it answers 409 (`run_live` / `resume_queued` / `continuation_queued` / `run_state_unreadable`) with nothing deleted, withdrawn, acted on or written. A run that is not listed, or is retired, answers 404. A pending approval does not block a Discard, because the Discard withdraws it. An approval held by another run's session in the same checkout is neither listed nor withdrawn.
- [ ] **AC5 (the next Resume runs fresh, and Loomwright's files are untouched).** Given a 23r-like fixture (stranded run file naming `feature/cheer-sh`, that branch local and on a bare `origin`, a pending approval held by an ended kernel run session of the run, and a superseded session), when the owner discards with `remote: true` and then calls `POST …/resume`, then:
  - neither `refs/heads/feature/cheer-sh` nor the bare remote's branch exists;
  - no approval of that run is pending, and no session started between the discard and the resume;
  - the resume answers 200, and its launch reaches the `automate-run` spawn (the fake spawner records one start) in a checkout whose `git status --porcelain` lists no tracked change;
  - the run file and `.supervisor/state.md` are byte for byte unchanged.
- [ ] **AC6 (the card).** Given a Parked or stranded run card whose run is not live or queued, when the owner presses "Discard attempt", then:
  - the card fetches the plan and shows a confirm that lists each local branch, approval id, janitor row, unsupported item and refused branch as text (run-file and janitor text shown as data, escaped);
  - the remote branch has its own unchecked "Also delete `<b>` on origin" control, and pressing it opens a second confirm before `remote: true` is sent;
  - "Keep it" sends nothing, and the result lists each step's outcome; a 409 `plan_changed` re-reads the plan;
  - Approvals shows a withdrawn approval as "Withdrawn: its attempt was discarded", not "Denied". The audit log has sentences for `automate_attempt_discarded` and `loomwright_finding_filed`. Those two sentences are delivered by **Subtask 1**, together with the kernel writers, because `app/src/screens/budget/audit-sentences.test.ts` scans `kernel/src` for every written kind, so both subtasks stay green on their own.
- [ ] **AC7 (evidence and docs).** Given the merged change, when a reader opens the docs, then:
  - a committed evidence file `docs/evidence/23s-discard-attempt.md` maps each Exit check line of the source requirement to the test that pins it, with the `npx vitest run` command and its pass counts for `kernel/test/automate-discard.test.ts` and `app/src/screens/tasks/DiscardAttempt.test.tsx`, and the PR body links to it;
  - `docs/architecture/automate.md` has a **Discard attempt (phase 8 item 23s)** paragraph (what it removes, the separate remote confirm, the withdrawal, janitor-only leftovers, findings, honest limits), and `docs/architecture/approvals.md` describes `withdrawn_for_discard`;
  - `docs/OPEN_QUESTIONS.md` lists the owner's live exit check as an unchecked to-do: a real 23r-like run, plus the service-env git push credentials and `jq`, and whether the real `--resume` runs the item fresh after its branch is gone. It also records, for the owner to accept or reject at that check, that "clean checkout" is built as "no tracked change", with untracked paths shown and never removed;
  - the evidence file records one real (non-stubbed) `janitor-report.sh --json` and `act` run from a non-TTY process against a temp checkout.

## Owner conditions (LP-SAVE-NOTE answer, 2026-11-28, binding, verbatim)

> Owner conditions (binding for the build, put them in the brief verbatim; the PR body must show each one with a test): This feature deletes branches, so the build must keep these properties and show each one in the PR body with a test: it only ever deletes the attempt's own recorded feature branch, never the base, main or default branch, or any branch with an open PR; the remote delete happens only after its own separate owner confirm and never as a side effect; every delete and every janitor act writes an audit event; and no agent session can trigger a discard (owner route only). Close the MEDIUM note in the build: add the invariant entries for audit-sentences.test.ts and ApprovalsScreen.test.tsx.

## Plan Review: PASS (attempt 3/3)

| # | Severity | Section | Description | Resolution |
|---|----------|---------|-------------|------------|
| 1 | MEDIUM | Touched-file invariants | No entry for `app/src/screens/budget/audit-sentences.test.ts` (keep `const CALLS = "(?:appendEvent|recordSafely|settleGroup)";`, `expect(kinds.size).toBeGreaterThan(60);`, never add the new kinds to `RUN_TIME_KINDS`; only append the new sentence case) or `app/src/screens/approvals/ApprovalsScreen.test.tsx` (existing denied cases unchanged) | deferred (closed in the build per the owner's condition above) |
| 2 | LOW | Acceptance Criteria (AC1) | With no `jq`, `janitor-report.sh --json` exits 0 with `{"schema_version":1,"error":"jq not found …"}`; `CI` guards only `act` | deferred: treat a top-level `error` key or a missing `groups` array as `janitor_unreadable` |
| 3 | LOW | Feasibility | Remote delete credentials, the real non-TTY janitor run and the real `--resume` stay unverified until the owner's live exit check | warning (AC7) |

## Touched-file invariants

> Grounded at base `f646e7313f61300b253fb4c3cdbf3ef578958a18`. Every worker re-checks the entries for the files in its lanes before hand-back.

- **`kernel/src/gui/paused-runs.ts`**
  - keep: every write route re-reads the list inside one transaction (`return req.store.transaction((): ContributedRouteResponse => {`, `// Read again now, as Resume does: only a run the list shows is retired.`); exact body key checks (`Object.keys(body).length !== 2`); the file is never written (`It reads the run file and never writes, moves or`). The discard route keeps that re-read, but its git and janitor calls run outside the transaction (AC2).
  - reuse: export `runSessionLive`, `queuedLaunchOf`, `unnamedContinuationQueued` and `runApprovalPending`'s matcher for the discard instead of copying them. Turn `runApprovalPending` into an id list plus a boolean wrapper, so Retire's behaviour is unchanged. Discard adds its run-id filter on top of the list; Retire does not use it.
  - pinned by: `kernel/test/automate-retire.test.ts` and `kernel/test/automate-resume.test.ts` (unchanged and green).
- **`kernel/src/gui/index.ts`**
  - keep: `export const GUI_PARTS: readonly GuiPart[] = Object.freeze([tasksPart, playbookHistoryPart, schedulesPart, memoryPart, budgetAuditPart, settingsPart, pausedRunsPart]);`. Append `discardAttemptPart` last and keep the freeze.
  - pinned by: `kernel/test/gui-foundation.test.ts` `const PART_NAMES = ["tasks", "playbook-history", "schedules", "memory", "budget-audit", "settings", "paused-runs"];` (extend with `"discard-attempt"`) and `kernel/test/gui-schedules.test.ts` `expect(GUI_PARTS[2]).toBe(schedulesPart);` (indices unchanged).
- **`kernel/src/approvals/replace.ts`**
  - keep: `A withdraw only ever denies`, the pending guard `WHERE id = ? AND status = 'pending'`, and `export const WITHDRAWN_BY = "kernel";`.
  - reuse: `appendEvent` from `../loop/internal.js`. Import nothing that creates a cycle with `store.ts`.
  - pinned by: `kernel/test/approvals-replace.test.ts`.
- **`kernel/src/approvals/store.ts`**
  - keep: `decideApproval` unchanged (it alone queues `enqueueEvent(store, { kind: "message", payload, sourceRef: \`approval:${id}\` }, now);`).
  - mirror: surface the new field exactly as `const replaced = typeof decided?.replaced_by === "number" ? { replaced_by: decided.replaced_by } : {};` does.
  - pinned by: `kernel/test/approvals-replace.test.ts`, `kernel/test/automate-resume.test.ts`.
- **`kernel/test/gui-foundation.test.ts`**
  - keep: `expect(Object.isFrozen(GUI_PARTS)).toBe(true);` and the "names its seven parts" assertion, renamed to eight.
- **New `kernel/src/loomwright/*.ts` modules**
  - mirror: `function runGit(cwd: string, args: readonly string[]): string {` and `safe.bareRepository=explicit` from `kernel/src/loomwright/run-state-checkout.ts`, and `export type ScriptRunner = (script: string, args: readonly string[], cwd: string) => string;` from `kernel/src/loomwright/run-lock.ts`. Fixed argument shapes only; a branch name is passed only after `git check-ref-format --branch` accepts it and it does not start with `-`.
  - keep: nothing under `kernel/src/automate/` starts a process. `kernel/test/automate-merge-check.test.ts` pins this with `["a process", /\bchild_process\b|\bexecFile|\bexecSync\b|\bspawn(Sync)?\b|\bfork\s*\(/]`.
- **`app/src/api/contract.ts`**
  - mirror: the kernel's response shapes exactly; add `withdrawn_for_discard?: string` beside `readonly replaced_by?: number;`; keep `export type PausedRunBlock =` unchanged (discard refusals are their own type).
- **`app/src/screens/tasks/ParkedRunCard.tsx`, `TasksViews.tsx`, `TasksScreen.tsx`**
  - keep: the Retire wiring pattern (`{...(onRetire === undefined ? {} : { onRetire })}`, `const result = await retirePausedRun(api, run);`, `"Couldn't reach the kernel; nothing was retired."`) and focus handling (`onFocusLost`). Add `onDiscard` the same optional way.
  - pinned by: `app/src/screens/tasks/ParkedRunCard.test.tsx` (green).
- **`app/src/screens/approvals/ApprovalsScreen.tsx`**
  - keep: `if (a.status === "denied") return "denied";` for every other denial. The withdrawn wording applies only when `withdrawn_for_discard` is present.
  - pinned by: `app/src/screens/approvals/ApprovalsScreen.test.tsx`.
- **`app/src/screens/budget/audit-sentences.ts`**
  - reuse: the `fields(p)` / `plain(...)` idiom of `automate_run_retired: (p) => {`.
  - pinned by: `app/src/screens/budget/audit-sentences.test.ts`.

## Closed enumerations touched

> Sibling grep at base `f646e731`: `grep -rnF 'automate_run_retired' --exclude=CHANGELOG.md kernel/src app/src docs` → 7 hits in 5 files. `grep -rnF '"paused-runs"' kernel/test` → `PART_NAMES` in `kernel/test/gui-foundation.test.ts`.

- **`automate_attempt_discarded`, `loomwright_finding_filed`** (sibling: `automate_run_retired`) — must be named in:
  - `app/src/screens/budget/audit-sentences.ts` — the per-kind sentence map (`automate_run_retired: (p) => {`) — extend (in Subtask 1).
  - `app/src/screens/budget/audit-sentences.test.ts` — its scan of `kernel/src` for kinds written through `appendEvent(store, "kind"|CONST` or `INSERT INTO events … VALUES (?, 'kind'`, with the "every kind has an entry" and "no entry is for a kind the kernel does not write" checks — closed list. The kernel writers use a scanned form (`export const ATTEMPT_DISCARDED_EVENT = "automate_attempt_discarded";` and `export const FINDING_FILED_EVENT = "loomwright_finding_filed";` passed to `appendEvent`), and the sentences land in the same subtask, so the scan stays green (Subtask 1).
  - `kernel/src/automate/retired-runs.ts` — defines its own constant `RUN_RETIRED_EVENT` — no change: the new constants live in `kernel/src/gui/discard-attempt.ts`; this is no list of kinds.
  - `kernel/src/gui/paused-runs.ts`, `app/src/api/contract.ts`, `docs/architecture/automate.md` — prose and doc comments — no change: not closed lists (automate.md gains its own paragraph under AC7).
- **`"discard-attempt"`** (sibling: `"paused-runs"`) — must be named in:
  - `kernel/test/gui-foundation.test.ts` — `const PART_NAMES = [...]` — extend.
- **`withdrawn_for_discard`** (sibling: `replaced_by`) — must be named in:
  - `kernel/src/approvals/store.ts` `approvalApply` (`replaced_by?: unknown`) — extend.
  - `app/src/api/contract.ts` (`readonly replaced_by?: number;`) — extend.

## Pin mutations

> The literals below are prescribed: the worker writes these exact lines in the code under test, so each row is machine-applicable (`run-pin-mutations.sh`). Row 1 is the one reviewer-applied row.

| Pin | Mutation (one line, applied to the code the pin protects) |
|-----|-------------------------------------------------------------|
| `kernel/test/automate-discard.test.ts` — "withdrawing queues no continuation and starts no session" | reviewer-applied: in `kernel/src/gui/discard-attempt.ts` replace the `withdrawForDiscard(` call with a loop calling `decideApproval(…, "deny")` per id. The pin must go red, because a `continue` row appears in `event_queue` |
| `kernel/test/automate-discard.test.ts` — "withdrawn rows carry decided_by kernel and withdrawn_for_discard" | flip `withdrawn_for_discard: runId` → `withdrawn_for_discard: null` in `kernel/src/approvals/replace.ts` |
| `kernel/test/automate-discard.test.ts` — "an approval of another run in the same checkout is neither listed nor withdrawn" | flip `launch.run.run_id === runId` → `true` in `kernel/src/gui/discard-attempt.ts` |
| `kernel/test/automate-discard.test.ts` — "a changed plan answers plan_changed and does nothing" | delete `if (body.plan_id !== fresh.plan_id) return { status: 409, body: { error: "plan_changed" } };` in `kernel/src/gui/discard-attempt.ts` |
| `kernel/test/automate-discard.test.ts` — "remote: false pushes nothing" | flip `const pushRemote = body.remote === true` → `const pushRemote = true` in `kernel/src/gui/discard-attempt.ts` |
| `kernel/test/automate-discard.test.ts` — "live, queued and unreadable runs are refused 409 with nothing changed; a retired run is 404" | delete `if (block !== null) return { status: 409, body: { error: block } };` in `kernel/src/gui/discard-attempt.ts` |
| `kernel/test/automate-discard.test.ts` — "the base branch, main and a branch checked out in a worktree are refused, never deleted" | delete `if (name === base \|\| name === "main") return "base_branch";` in `kernel/src/loomwright/attempt-branch.ts` |
| `kernel/test/automate-discard.test.ts` — "a whole-set janitor row is shown under unsupported, never acted" | flip `["config-restore", "lock-reclaim"]` → `["config-restore", "lock-reclaim", "sweep-apply", "worktree-prune"]` in `kernel/src/loomwright/attempt-leftovers.ts` |
| `kernel/test/automate-discard.test.ts` — "act runs exactly the listed ids, and a refused line is failed" | flip `janitor: refused ` → `janitor: rejected ` in `kernel/src/loomwright/attempt-leftovers.ts` |
| `kernel/test/automate-discard.test.ts` — "an act line reading config-restore: failed comes out failed, not done" | flip `["config-restore: failed", "lock-reclaim: acquire refused"]` → `[]` in `kernel/src/loomwright/attempt-leftovers.ts` |
| `kernel/test/automate-discard.test.ts` — "a matching janitor row with action none is shown as janitor_no_action" | flip `"janitor_no_action"` → `"hidden"` in `kernel/src/loomwright/attempt-leftovers.ts` |
| `kernel/test/automate-discard.test.ts` — "23r fixture: discard then resume reaches the automate-run spawn with no attempt branch" | flip `["branch", "-D", name]` → `["branch", "--list", name]` in `kernel/src/loomwright/attempt-branch.ts` |
| `kernel/test/gui-foundation.test.ts` — `PART_NAMES` | flip `pausedRunsPart, discardAttemptPart]` → `pausedRunsPart]` in `kernel/src/gui/index.ts` |
| `app/src/screens/tasks/DiscardAttempt.test.tsx` — "the remote delete needs its own second confirm" | flip `remote: remoteConfirmed` → `remote: true` in `app/src/screens/tasks/DiscardAttempt.tsx` |
| `app/src/screens/approvals/ApprovalsScreen.test.tsx` — "a withdrawn-for-discard approval says Withdrawn, not Denied" | delete `if (a.withdrawn_for_discard !== undefined) return "withdrawn";` in `app/src/screens/approvals/ApprovalsScreen.tsx` |
| `app/src/screens/budget/audit-sentences.test.ts` — "automate_attempt_discarded and loomwright_finding_filed have sentences" | flip `automate_attempt_discarded: (p) =>` → `automate_attempt_discarded_x: (p) =>` in `app/src/screens/budget/audit-sentences.ts` |

## Subtask Structure

| # | Title | Acceptance Criteria Subset | Est. Files (modify/create) | Skills | Status |
|---|-------|---------------------------|---------------------------|--------|--------|
| 1 | Kernel: discard plan + discard routes, git branch module, janitor leftovers, approval withdrawal, findings, the two audit sentences (scan-coupled), tests, docs, evidence | AC1, AC2, AC3, AC4, AC5, AC6 (the two audit sentences), AC7 (kernel half) | 10 modify, 5 create | `skills/unit-testing/SKILL.md`, `skills/error-handling/SKILL.md` | LAUNCHABLE |
| 2 | App: Discard attempt confirm on the run card, separate remote confirm, withdrawn wording, tests, evidence app section | AC6 (except the audit sentences), AC7 (app half) | 7 modify, 2 create | `skills/frontend-ui/SKILL.md`, `skills/unit-testing/SKILL.md` | BLOCKED (by #1) |

### File Impact Map

| Group | Files to Modify (lines at base) | Files to Create | Confidence |
|-------|----------------|-----------------|------------|
| kernel routes | `kernel/src/gui/paused-runs.ts` (453 — export the read helpers only), `kernel/src/gui/index.ts` (53) | `kernel/src/gui/discard-attempt.ts` (home: the plan + discard routes, the finding writer, the event constants) | HIGH |
| kernel git / Loomwright | — | `kernel/src/loomwright/attempt-branch.ts` (home: branch lookups and deletes), `kernel/src/loomwright/attempt-leftovers.ts` (home: janitor read/act, `state.md` read) | HIGH |
| kernel approvals | `kernel/src/approvals/replace.ts` (93 — home of `withdrawForDiscard`, beside `withdrawReplaced`), `kernel/src/approvals/store.ts` (902 — one field in `approvalApply`: the single authority for `ApprovalView`'s decided fields) | — | HIGH |
| kernel tests | `kernel/test/gui-foundation.test.ts` (66), `app/src/screens/budget/audit-sentences.ts` (514 — the single per-kind sentence map; Subtask 1 because its test scans `kernel/src`), `app/src/screens/budget/audit-sentences.test.ts` (272) | `kernel/test/automate-discard.test.ts` (home: every kernel AC; fixture reuses `automate-retire.test.ts`'s setup shape, with a temp git repo and a bare `origin`) | HIGH |
| docs | `docs/architecture/automate.md` (271), `docs/architecture/approvals.md` (315), `docs/OPEN_QUESTIONS.md` (320) | `docs/evidence/23s-discard-attempt.md` | HIGH |
| app | `app/src/api/contract.ts` (2184 — the single API contract file; types appended beside `PausedRunRetireResponse`), `app/src/screens/tasks/ParkedRunCard.tsx` (406 — one button + mount), `app/src/screens/tasks/TasksViews.tsx` (357), `app/src/screens/tasks/TasksScreen.tsx` (482), `app/src/screens/approvals/ApprovalsScreen.tsx` (1124 — `decisionWord`/`decisionSentence` are the single authority for decision wording) | `app/src/screens/tasks/DiscardAttempt.tsx` (home: plan fetch, confirm, second remote confirm, outcome list) | MEDIUM |
| app tests | `app/src/screens/approvals/ApprovalsScreen.test.tsx` (1439 — one case appended beside its denied cases, the screen's single test file) | `app/src/screens/tasks/DiscardAttempt.test.tsx` | HIGH |

### Subtask Contracts

```yaml
# Subtask 1
provides:
  - {kind: "file", path: "kernel/src/gui/discard-attempt.ts"}
  - {kind: "symbol", path: "kernel/src/gui/discard-attempt.ts", name: "discardAttemptPart"}
  - {kind: "symbol", path: "kernel/src/gui/discard-attempt.ts", name: "discardPlanOf"}
  - {kind: "file", path: "kernel/src/loomwright/attempt-branch.ts"}
  - {kind: "file", path: "kernel/src/loomwright/attempt-leftovers.ts"}
  - {kind: "symbol", path: "kernel/src/approvals/replace.ts", name: "withdrawForDiscard"}
  - {kind: "file", path: "kernel/test/automate-discard.test.ts"}
  - {kind: "file", path: "docs/evidence/23s-discard-attempt.md"}
requires: []
lanes:
  - "kernel/src/gui/discard-attempt.ts"
  - "kernel/src/gui/paused-runs.ts"
  - "kernel/src/gui/index.ts"
  - "kernel/src/loomwright/attempt-branch.ts"
  - "kernel/src/loomwright/attempt-leftovers.ts"
  - "kernel/src/approvals/replace.ts"
  - "kernel/src/approvals/store.ts"
  - "kernel/test/automate-discard.test.ts"
  - "kernel/test/gui-foundation.test.ts"
  - "docs/architecture/automate.md"
  - "docs/architecture/approvals.md"
  - "docs/OPEN_QUESTIONS.md"
  - "docs/evidence/23s-discard-attempt.md"
  - "app/src/screens/budget/audit-sentences.ts"
  - "app/src/screens/budget/audit-sentences.test.ts"
external_requires:
  - "Loomwright >= 18.1.2 scripts/janitor-report.sh (--json, act --confirm)"
  - "git on the kernel service PATH; push credentials for origin (remote delete only)"
```

```yaml
# Subtask 2
provides:
  - {kind: "file", path: "app/src/screens/tasks/DiscardAttempt.tsx"}
  - {kind: "symbol", path: "app/src/screens/tasks/DiscardAttempt.tsx", name: "DiscardAttempt"}
  - {kind: "type", path: "app/src/api/contract.ts", name: "DiscardPlan"}
  - {kind: "file", path: "app/src/screens/tasks/DiscardAttempt.test.tsx"}
requires:
  - {from: "1", kind: "symbol", path: "kernel/src/gui/discard-attempt.ts", name: "discardPlanOf"}
  - {from: "1", kind: "file", path: "docs/evidence/23s-discard-attempt.md"}
lanes:
  - "app/src/api/contract.ts"
  - "app/src/screens/tasks/DiscardAttempt.tsx"
  - "app/src/screens/tasks/DiscardAttempt.test.tsx"
  - "app/src/screens/tasks/ParkedRunCard.tsx"
  - "app/src/screens/tasks/TasksViews.tsx"
  - "app/src/screens/tasks/TasksScreen.tsx"
  - "app/src/screens/approvals/ApprovalsScreen.tsx"
  - "app/src/screens/approvals/ApprovalsScreen.test.tsx"
  - "docs/evidence/23s-discard-attempt.md"
external_requires: []
```

## Parallelism Analysis

### Dependency Graph
```
Subtask 1 ──→ Subtask 2
```

### File Overlap Matrix

| Group A | Group B | Overlapping Files | Serialize? |
|---------|---------|-------------------|------------|
| Subtask 1 | Subtask 2 | `docs/evidence/23s-discard-attempt.md` (2 appends the app section) | YES (already ordered by `requires`) |

### Batch Plan
- **Batch 1:** Subtask 1
- **Batch 2:** Subtask 2 (after Subtask 1)
- **Recommended workers:** 1
- **Estimated batches:** 2

## Skill References

| Subtask | Skills |
|---------|--------|
| 1 | `skills/unit-testing/SKILL.md`, `skills/error-handling/SKILL.md` |
| 2 | `skills/frontend-ui/SKILL.md`, `skills/unit-testing/SKILL.md` |

## Risk Assessment

| Risk | Impact | Mitigation |
|------|--------|------------|
| Feasibility (Phase 2.5): the kernel deletes a remote branch for the first time (an outward action) | HIGH | Only with `remote: true` after the card's second confirm, only the exact `plan_id`-bound name, never a base, `main` or checked-out branch. AC3 and pin rows 3–4 cover this. |
| Feasibility (Phase 2.5): `janitor-report.sh` `--json`/`act --confirm` behaviour from a kernel (non-TTY) process is unverified. `act` always exits 0 (refusals are output lines), acts on nothing when `CI` is set, and `--json` needs `jq` | MEDIUM | Each row's outcome is parsed from act's lines (AC2), never from the exit code. A `--json` failure becomes `janitor_unreadable` under `unsupported` (AC1). Inject the `ScriptRunner` in tests. The worker runs the real script once from a non-TTY process against a temp checkout and records the output in the evidence file. `jq` on the service `PATH` is part of the owner's live to-do. |
| A slow git or janitor call blocks the kernel inside the SQLite transaction (`execFileSync`, a 15 s timeout per script as in `run-lock.ts`) | MEDIUM | The plan's reads and every action run outside the transaction, and each call has a timeout. The transaction holds only the database re-checks, the `plan_id` compare, the withdrawals and the events (AC2). |
| Janitor `sweep-apply` / `worktree-prune` act on their whole set, not on one row | HIGH | They are never acted by Discard: only `DISCARD_ACTIONS` (`config-restore`, `lock-reclaim`) are, and the rest are shown as `not_acted_by_discard` (AC1, pin row 8). |
| Feasibility (Phase 2.5): Loomwright gap 2 is still open in 18.1.2 (no sanctioned close of a stale `running` `state.md`) | MEDIUM | List it under `unsupported` (`no_sanctioned_step`) and file a finding. Never write `state.md`. Honest limit documented in `automate.md`. |
| Feasibility (Phase 2.5): service-env git push credentials (23h-like PATH or credential gaps) | MEDIUM | The remote step reports `failed: <git stderr first line>` and keeps the local results. Live check is an owner to-do in `OPEN_QUESTIONS.md`. |
| Feasibility (Phase 2.5): 23-file scope | MEDIUM | `context-bound` split: kernel first, then app. |
| A backlog launch names no run id (the 23s honest limit), so its sessions' approvals are matched by checkout only | LOW | Same rule as Retire's `unnamedContinuationQueued`: one checkout drains one run at a time. Documented. |
| Untracked scratch files in the checkout (a 23r hand step) are not removed | LOW | Studio deletes no file it did not create. AC5's "clean checkout" is `git status --porcelain` with no tracked change. Untracked paths are listed under `unsupported` (shown, never removed, never filed as a finding), and the narrowing is an owner to-do in `docs/OPEN_QUESTIONS.md` (AC7). |
| After a discard the run file's `## Current` still names the deleted branch, and whether Loomwright's real `--resume` RECONCILE then runs the item fresh (rather than stalling on the missing branch) is Loomwright's and unverified. AC5 proves only the kernel side (the fake spawner starts the run) | MEDIUM | Named in the owner's live exit-check to-do in `docs/OPEN_QUESTIONS.md` (AC7). A stall found live is filed as a Loomwright finding, and the kernel never edits the run file. |
| An attempt branch checked out in a lane worktree makes `git branch -D` fail | LOW | The plan refuses it as `checked_out_worktree`, and the owner clears that worktree with /janitor first. Pin row 7 covers it. |

## Configuration
- **Workers:** 1
- **Mode:** sequential
- **Estimated batches:** 2
- **Base Branch:** main
- **Split reason:** context-bound

## Handoff
```
/supervisor job: .supervisor/jobs/pending/2026-11-28-23s-discard-failed-run-attempt.md
```

## Outcome
- **Status:** completed_with_escalation
- **Completed:** 2026-11-28T19:27:17Z
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/322
- **Branch:** feature/23s-discard-failed-run-attempt
- **Files changed:** 32
- **Heal loop ran:** true
- **Heal decision:** ESCALATED
- **Heal iterations:** 3
- **Heal reason:** max_iterations_reached
- **Heal remaining issues:** 2
- **Red team advisory:** disabled
- **Until-mergeable dispatched:** false
- **Test guard:** armed
- **Summary:** Kernel discard-plan + discard routes (attempt-branch, attempt-leftovers, withdrawForDiscard, findings, audit events) and the app's Discard attempt card with a separate remote confirm. Review r1 FAIL (open-PR branch deletable via state.md; focus drop; launch bypassed guard) and r2 FAIL (launch skip consumed another run's approval continuation) were fixed and confirmed; r3 PASS with 2 MEDIUM (config.json write before the last discard_running check; raw discard_running code on Resume/Reply), fixed in a54e7815 on the final iteration and not re-reviewed (Supervisor re-ran kernel 210/210 and app 645/645 targeted tests, both tsc clean). Pin-mutation script reported every row unsupported_pin_runner; reviewers applied the safety rows by hand and they held.

## Not verified
- **Discard routes via the real HTTP API server and the app card** — tested by calling the handlers; card in jsdom only (subtask 1)
- **remote push --delete to GitHub with service-env credentials** — only a local bare origin in tests; owner live check (subtask 1)
- **studio approvals --all for a withdrawn-for-discard row** — approvals/cli.ts out of lane; prints a kernel denial (subtask 1)
- **The Discard attempt card in the running Electron app against a real kernel** — no e2e spec; jsdom component tests only (subtask 2)
- **The 600 s main-process deadline against a real slow janitor act** — unit-tested with a fake fetch only (subtask 2)
