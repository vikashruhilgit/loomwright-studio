# Supervisor Job: 23s-2 — the run card disables Discard while a Discard of that checkout runs

## Environment
- **Project:** ~/orca/workspaces/loomwright-studio/starfish-clone
- **CLAUDE.md:** ✓ Found (fresh)
- **Git:** clean (0 files), branch: main
- **GitHub CLI:** ✓ Authenticated
- **Blockers:** 0 | **Warnings:** 0
- **Source requirement:** .supervisor/requirements/phase-8-23/2026-11-29-020000-s2-the-run-card-disables-discard-while-a-discard-runs.md
- **Base commit:** 91b05b694b2d9ddbca41e7a04d72c868208176a8

## Feasibility

| # | Check | Verdict | Detail |
|---|-------|---------|--------|
| 1 | Tech Stack Compatibility | GO | Strict TypeScript + vitest (kernel), React + vitest/testing-library (app); no new dependency |
| 2 | Dependency Availability | GO | `discardRunningIn` (`kernel/src/automate/discard-guard.ts`) is already imported by `kernel/src/gui/paused-runs.ts` (line 78) |
| 3 | Architecture Fit | GO | Mechanism only (a read of an existing kernel mark into an existing list field); the POST guards stay server-side (AC4) |
| 4 | Scope vs Supervisor Capability | GO | 8 small edits, one concern; single-agent default |
| 5 | Hard Blockers | GO | None; every path exists and is in the requirement's Touches |

**Overall Verdict:** GO

## Task
**Goal:** `GET /automate/paused-runs` reports `blocked: "discard_running"` for every run in a checkout whose Discard is running, and the Parked run card then turns Discard attempt, Resume and Reply off and says why in plain words.

**Problem Statement:**
While a Discard runs, the kernel holds an in-memory per-checkout mark (`beginDiscard` / `endDiscard` / `discardRunningIn` in `kernel/src/automate/discard-guard.ts`) and the Resume, Reply and second-Discard POSTs answer 409 `discard_running`. But `listPausedRuns` (`kernel/src/gui/paused-runs.ts`, `const blocked = blockOf(store, status, live, settling, run.run_id, checkout, owner.source);` at line 247) never reads the mark, so the card still offers Discard (its `off` is `retireOff`, which ignores it), Resume and Reply, and only words the 409 after the click.

**Approach (chosen, and why):** `blockOf` gains a first check, `if (discardRunningIn(checkout)) return "discard_running";`, ahead of `no_kernel_run`, so **every** run in checkout C reads it (AC1 says every run; a lower rank would let `no_kernel_run`/`kill_switch_engaged` etc. hide it), matching the POST routes, which already test `discardRunningIn(checkout)` before `view.blocked`. Precedence is stated in a comment on `ResumeBlock`/`blockOf` and in the docs. The value is added to the kernel's `ResumeBlock` and the app's `PausedRunBlock`; the app's `BLOCK_WORDS` table (`satisfies Record<PausedRunBlock, string>`, so typecheck forces the entry) maps it to the existing `DISCARD_RUNNING_TEXT`, and `ParkedRunCard` passes `off={retireOff || blocked === "discard_running"}` to `DiscardAttempt`. Resume is already `disabled={blocked !== null}` and `canReply` already offers no reply unless `blocked` is `null` or `lock_settling`, so both follow from the value. Retire is unchanged: the kernel's retire route does not refuse during a Discard (no `discardRunningIn` call in it), and the requirement does not ask for it.

## Acceptance Criteria
- [ ] AC1. Given a Discard of checkout C is running (the `discard-guard` mark is held for C), when the board reads `GET /automate/paused-runs`, then every run in checkout C reads `blocked: "discard_running"` (with `resume_at: null`); runs in other checkouts are unchanged.
- [ ] AC2. Given that `blocked` value, then the run card's Discard attempt button is disabled, and so are Resume and Reply (Resume `disabled`; Reply not offered, as `canReply` already does for every block but `lock_settling`). The card says in plain words that a Discard of this checkout is running (`parked-run-blocked` reads `DISCARD_RUNNING_TEXT`, "A discard in this workspace is already running"; no raw code).
- [ ] AC3. Given the Discard ends (the mark is released, including on failure — `endDiscard` runs in the route's `finally`), then the next read of `GET /automate/paused-runs` no longer reports `discard_running` for C.
- [ ] AC4. The POST routes keep their own server-side checks: the 409 `discard_running` refusal stays (`if (discardRunningIn(checkout)) return { status: 409, body: { error: "discard_running" } };` in resume and reply, `beginDiscard` returning `null` in the Discard POST), so the list field is a convenience, never the guard.
- [ ] AC5. `blocked`'s precedence with the existing values (`lock_settling` and the others) is stated in the code (comment on `ResumeBlock` / `blockOf` in `kernel/src/gui/paused-runs.ts`: `discard_running` first, then `no_kernel_run`, `kill_switch_engaged`, `agent_not_active`, `playbook_not_live`, `run_live`, `resume_queued`, `continuation_queued`, `lock_settling`) and docs (`docs/architecture/automate.md` — the 23j paragraph's `blocked` value list and the 23s paragraph's "While those steps run…" sentence), and the app's contract type (`app/src/api/contract.ts` `PausedRunBlock`) lists the new value.

**Tests:**
- [ ] AC6. A kernel test in `kernel/test/automate-discard.test.ts` holds the mark for one checkout (`beginDiscard(co)`, released with `endDiscard` in a `finally` so the module-level set never leaks into later tests) and asserts AC1 (every run in `co` reads `discard_running` — including a run with no kernel run source, which would otherwise read `no_kernel_run`, pinning the precedence — and a run in a second checkout does not) and AC3 (after `endDiscard`, `listPausedRuns` no longer reports it). An app test in `app/src/screens/tasks/DiscardAttempt.test.tsx` renders a `ParkedRunCard` with `blocked: "discard_running"`, an ended `last_session` (so the reply box would show with `blocked: null` — assert that control case too), and `onDiscard`/`onReply` wired, and asserts AC2 (Discard open button disabled, Resume disabled, no reply form, `parked-run-blocked` text equals `DISCARD_RUNNING_TEXT`). Each new pin is shown to fail under its `## Pin mutations` row: the AC1/AC3, Discard-button and plain-words pins fail when the change is reverted; the Resume and no-reply assertions are regressions on existing code, shown red by their own mutation.
- [ ] AC7. Validation passes: `cd kernel && npm ci && npm test`; `cd app && npm run typecheck && npm test`; `bash scripts/check-docs.sh`.

## Touched-file invariants

> Grounded at base `91b05b694b2d9ddbca41e7a04d72c868208176a8`. The worker re-checks these before hand-back.

- **`kernel/src/gui/paused-runs.ts`** — keep: the POST routes' own checks before `view.blocked` (`if (discardRunningIn(checkout)) return { status: 409, body: { error: "discard_running" } };` at lines 294 and 323) — AC4; the reply route's `view.blocked !== "lock_settling"` exemption; `resume_at: blocked === "lock_settling" ? resumeAt : null` (so `discard_running` carries `resume_at: null`); `runActivityBlockOf` must NOT read the mark — the Discard POST calls it while holding its own mark (`const block: DiscardBlock | null = runActivityBlockOf(...)` in `discard-attempt.ts`), so adding it there would make every Discard refuse itself.
  Also keep `runActivityBlockOf`'s doc comment premise (`read directly rather`, line 392): Retire and the Discard read their blocks directly, never from the list's `blocked`.
- **`kernel/src/gui/discard-attempt.ts`** (not modified; consumer) — `computePlan` and the POST read `listPausedRuns` **while holding the mark** but use only the run's presence (`const view = list.runs.find(` line 166; `list.runs.some((r) => r.agent === agent && r.checkout === checkout && r.run_id === runId)` line 362), never `view.blocked`. Keep it that way: the change is safe only because no Discard path reads the list's `blocked`.
- **`app/src/screens/tasks/DiscardAttempt.tsx`** — comment-only edit (the `off` prop's doc comment). Keep `discard_running: DISCARD_RUNNING_TEXT,` in `DISCARD_WORDS`, `disabled={off}` on `discard-attempt-open`, and the existing import `import { DISCARD_RUNNING_TEXT, blockText } from "./ParkedRunCard";` — this file and `ParkedRunCard.tsx` import each other, so add no new cross-import and no new module-load read across the cycle; the new `BLOCK_WORDS` entry reads `DISCARD_RUNNING_TEXT` from its own module only.
- **`kernel/test/automate-discard.test.ts`** — keep: the module-level `discarding` set clean between tests — `beginDiscard` returns the mark, released with `endDiscard(mark as string)` (the idiom at line 824) in a `finally`; reuse the file's existing checkout/run-file fixtures (`writeRun`, `co`); every existing test unchanged.
- **`app/src/screens/tasks/DiscardAttempt.test.tsx`** — keep: the existing `run()` fixture (it has no `last_session`, so the new case passes one, e.g. `last_session: { id: 1, status: "completed", message: "…" }`), the existing `calls()` helper; every existing test unchanged.
- **`kernel/src/automate/discard-guard.ts`** — keep: a leaf ("no import but path resolution, no process"; `kernel/test/automate-merge-check.test.ts` scans the folder's file list); only the header comment changes, to name `GET /automate/paused-runs` as a reader of the mark.
- **`app/src/screens/tasks/ParkedRunCard.tsx`** — keep: `BLOCK_WORDS = table<string>({...} satisfies Record<PausedRunBlock, string>)`; `export const DISCARD_RUNNING_TEXT` is today declared **after** `BLOCK_WORDS` — referencing it inside the table requires moving the `const` above it (a `const` read before its declaration throws at module load); keep `refusedText`'s 409 wording; keep `retireBlocked`/`RETIRE_BLOCKS` unchanged (Retire is not refused during a Discard by the kernel); `canReply` unchanged.
- **`app/src/api/contract.ts`** — keep: `PausedRunBlock` and the kernel `ResumeBlock` (minus `null`) are mirror lists; the 409 doc comments for resume/reply still name `discard_running`.

## Closed enumerations touched

**`discard_running`** (sibling: `lock_settling`) — `grep -rn "lock_settling" --exclude-dir=node_modules --exclude-dir=.git . | grep -v "^./.supervisor"` at base `91b05b69`:

| Hit | Action | Reason |
|-----|--------|--------|
| `kernel/src/gui/paused-runs.ts:85` `export type ResumeBlock` | extend | the kernel's list of block values |
| `app/src/api/contract.ts:1981` `export type PausedRunBlock` | extend | the wire contract mirror (AC5) |
| `app/src/screens/tasks/ParkedRunCard.tsx:110-119` `BLOCK_WORDS` | extend | `satisfies Record<PausedRunBlock, string>`; typecheck fails without the entry |
| `docs/architecture/automate.md:53` 23j `blocked` list | extend | rewrite the full list in precedence order; it also omits `continuation_queued` at base, so add that too |
| `app/dist/…` | no change | build output |
| `app/src/screens/tasks/ParkedRunCard.test.tsx:123` | no change | an `it.each` word table outside Touches; the new app pin covers the word |
| `kernel/src/automate/launch.ts:735` | no change | a launch skip reason, a separate enum |
| `docs/DECISIONS.md` D46 | no change | settled decision history |
| `kernel/test/automate-resume.test.ts:489,519` | no change | assertions of `lock_settling` itself |

## Pin mutations

| Pin | Mutation (one line, applied to the code the pin protects) |
|-----|-------------------------------------------------------------|
| `kernel/test/automate-discard.test.ts` — AC1 (runs in the marked checkout read `discard_running`) | delete `if (discardRunningIn(checkout)) return "discard_running";` in `kernel/src/gui/paused-runs.ts` |
| `kernel/test/automate-discard.test.ts` — AC1 precedence (a run with no kernel source in the marked checkout reads `discard_running`, not `no_kernel_run`) | flip `if (discardRunningIn(checkout)) return "discard_running";` → `if (source !== undefined && discardRunningIn(checkout)) return "discard_running";` in `kernel/src/gui/paused-runs.ts` |
| `kernel/test/automate-discard.test.ts` — AC3 (after `endDiscard`, no longer reported) | flip `if (discardRunningIn(checkout)) return "discard_running";` → `if (true) return "discard_running";` in `kernel/src/gui/paused-runs.ts` |
| `app/src/screens/tasks/DiscardAttempt.test.tsx` — AC2 Discard button disabled | flip `off={retireOff \|\| blocked === "discard_running"}` → `off={retireOff}` in `app/src/screens/tasks/ParkedRunCard.tsx` |
| `app/src/screens/tasks/DiscardAttempt.test.tsx` — AC2 plain words | flip `discard_running: DISCARD_RUNNING_TEXT,` → `discard_running: "discard_running",` in `app/src/screens/tasks/ParkedRunCard.tsx` |
| `app/src/screens/tasks/DiscardAttempt.test.tsx` — AC2 Resume disabled (regression assertion on existing behaviour) | flip `disabled={blocked !== null}` → `disabled={false}` in `app/src/screens/tasks/ParkedRunCard.tsx` |
| `app/src/screens/tasks/DiscardAttempt.test.tsx` — AC2 no reply form (regression assertion on existing behaviour) | flip `(run.blocked === null \|\| run.blocked === "lock_settling")` → `true` in `app/src/screens/tasks/ParkedRunCard.tsx` |

The last two rows guard existing code (`disabled={blocked !== null}`, `canReply`) that already yields them from the new value; they are regression assertions, shown red by their own mutation, not by reverting this change.

## Subtask Structure

| # | Title | Acceptance Criteria Subset | Est. Files (modify/create) | Skills | Status |
|---|-------|---------------------------|---------------------------|--------|--------|
| 1 | Report `discard_running` in the paused-runs list and turn the card off on it, with tests and docs | all | 8 modify, 0 create | `skills/unit-testing/SKILL.md`, `skills/frontend-ui/SKILL.md` | LAUNCHABLE |

### Subtask Contracts

```yaml
# Subtask 1
provides:
  - {kind: "symbol", path: "kernel/src/gui/paused-runs.ts", name: "ResumeBlock"}
  - {kind: "symbol", path: "app/src/api/contract.ts", name: "PausedRunBlock"}
  - {kind: "file", path: "kernel/test/automate-discard.test.ts"}
  - {kind: "file", path: "app/src/screens/tasks/DiscardAttempt.test.tsx"}
  - {kind: "file", path: "docs/architecture/automate.md"}
requires: []
lanes:
  - "kernel/src/gui/paused-runs.ts"
  - "kernel/src/automate/discard-guard.ts"
  - "kernel/test/automate-discard.test.ts"
  - "app/src/api/contract.ts"
  - "app/src/screens/tasks/ParkedRunCard.tsx"
  - "app/src/screens/tasks/DiscardAttempt.tsx"
  - "app/src/screens/tasks/DiscardAttempt.test.tsx"
  - "docs/architecture/automate.md"
external_requires: []
```

### File Impact Map

| Group | Files to Modify (lines at base) | Files to Create | Confidence |
|-------|----------------|-----------------|------------|
| kernel | `kernel/src/gui/paused-runs.ts` (478 — one line in `blockOf`, the type and a precedence comment; the single home of `blocked`) | — | HIGH |
| kernel | `kernel/src/automate/discard-guard.ts` (37 — header comment only) | — | HIGH |
| kernel tests | `kernel/test/automate-discard.test.ts` (1051 — appending one `describe` to the single home of the 23s tests and their checkout/run-file fixtures; a new file would copy those fixtures) | — | HIGH |
| app | `app/src/api/contract.ts` (2290 — one union member; the single authority for the wire contract) | — | HIGH |
| app | `app/src/screens/tasks/ParkedRunCard.tsx` (422 — a `BLOCK_WORDS` entry, the `DISCARD_RUNNING_TEXT` move, the `off` prop) | — | HIGH |
| app | `app/src/screens/tasks/DiscardAttempt.tsx` (425 — update the `off` prop's doc comment to name a running Discard; no logic) | — | MEDIUM |
| app tests | `app/src/screens/tasks/DiscardAttempt.test.tsx` (416 — one case next to the existing "the button, off while the run is live or queued" test that renders `ParkedRunCard`) | — | HIGH |
| docs | `docs/architecture/automate.md` (323 — two sentences in the existing 23j and 23s paragraphs) | — | HIGH |

No new responsibility needs a new module; no helper is copied across siblings.

> **Validator-owned surfaces:** `scripts/check-docs.sh` checks relative links and decision numbers in `docs/`; the doc edit adds neither.

## Parallelism Analysis

single-agent (no fan-out)

### Batch Plan
- **Recommended workers:** 1

## Skill References

| Subtask | Skills |
|---------|--------|
| 1 | `skills/unit-testing/SKILL.md`, `skills/frontend-ui/SKILL.md` |

## Risk Assessment

| Risk | Impact | Mitigation |
|------|--------|------------|
| A Discard path reads the list's `blocked` and starts refusing itself | HIGH | Verified at base: `computePlan` and the POST read only presence; `runActivityBlockOf` stays mark-free (Touched-file invariants); the existing 23s Discard tests in `automate-discard.test.ts` must stay green |
| The module-level `discarding` set leaks a held mark into later tests | MEDIUM | `endDiscard` in a `finally` in the new test |
| `DISCARD_RUNNING_TEXT` referenced in `BLOCK_WORDS` before its `const` declaration (TDZ throw at import) | MEDIUM | Move the `const` above `BLOCK_WORDS` |
| The board shows `discard_running` only on its next read; a card already on screen keeps its old state until then | LOW | Out of scope: the POST still answers 409 and the card words it (AC4); the list is a convenience |
| Retire stays enabled during a Discard | LOW | Matches the kernel (retire is not refused during a Discard) and the requirement's scope; noted in the PR |

## House Rules

Advisory rules consulted (`read-rules.sh --with-ids`): only the e2e Electron-harness rule, which this change does not touch (no e2e spec).

## Configuration
- **Workers:** 1
- **Mode:** single-agent
- **Estimated batches:** 1
- **Base Branch:** main

## Handoff
```
/supervisor job: .supervisor/jobs/pending/2026-11-29-23s-2-discard-running-blocks-card.md
```

## Outcome
- **Status:** completed
- **Completed:** 2026-11-29T00:45:39Z
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/328
- **Branch:** feature/23s-2-discard-running-blocks-card
- **Files changed:** 8
- **Heal loop ran:** true
- **Heal decision:** PASS
- **Heal iterations:** 0
- **Red team advisory:** disabled
- **Until-mergeable dispatched:** false
- **Test guard:** armed
- **Summary:** blockOf reports discard_running ahead of every other block while the discard-guard mark is held; the app contract, BLOCK_WORDS and the card's Discard off follow; Resume/Reply off via existing code; precedence documented. Code review PASS round 1 (one LOW nit dismissed), all 7 pin mutations red in the reviewer's scratch run, required CI green. No dispatch marker: .auto_review is false in config (the /automate run owns the drain).

## Not verified
- **Parked run card in the running Electron app during a real Discard** — no live app/kernel session; covered by jsdom render and kernel route test only (subtask 1)
