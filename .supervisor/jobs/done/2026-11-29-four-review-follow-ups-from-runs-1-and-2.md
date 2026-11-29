# Supervisor Job: Close the five dismissed review findings from automate runs 1 and 2 (PRs #324, #327, #328, #330)

## Environment
- **Project:** ~/orca/workspaces/loomwright-studio/starfish-clone
- **CLAUDE.md:** ✓ Found (fresh)
- **Git:** clean (0 files), branch: main
- **GitHub CLI:** ✓ Authenticated
- **Blockers:** 0 | **Warnings:** 1 (the source requirement lives under the gitignored `.supervisor/`, so its provenance is not in git)
- **Source requirement:** .supervisor/requirements/test-health/2026-11-29-070000-four-review-follow-ups-from-runs-1-and-2.md
- **Base commit:** 782578bf83eb1bd8fd592d8a8cc1d6f09049f30f

## Feasibility

| # | Check | Verdict | Detail |
|---|-------|---------|--------|
| 1 | Tech Stack Compatibility | GO | TypeScript + vitest (kernel, app) and Playwright Electron e2e (app); no new stack |
| 2 | Dependency Availability | GO | No new dependency; the test file already uses `vi.mock` / `vi.hoisted` |
| 3 | Architecture Fit | GO | Test, doc-comment, one dead-helper removal and evidence-doc edits only |
| 4 | Scope vs Supervisor Capability | GO | 7 files, well under one worker's bound; single subtask |
| 5 | Hard Blockers | GO | None; Finding 5's e2e re-run needs a local Electron launch (Risk row) |

**Overall Verdict:** GO

## Task
**Goal:** Re-verify each of the five review findings the follow-up bundle carries on `main`, fix the four that still reproduce in code or tests and the one that still reproduces in an evidence doc, and record per finding what was checked in a committed evidence file.

**Problem Statement:**
The owner needs the low-severity review findings that were dismissed during automate runs 1 and 2 to be closed rather than lost, because each was left as a small gap in a test pin, a doc comment, or an evidence note.
Currently, all five still reproduce at base `782578bf`: (1) `kernel/src/brain/studio-view.ts`'s `typeof own.sessions_running !== "number"` fallback has no test; (2) `ParkedRunCard.test.tsx`'s `BLOCKS` words table has no `discard_running` row (nor `continuation_queued`); (3) `app/src/api/contract.ts`'s `PausedRunResumeBody` / `PausedRunReplyBody` docs list `discard_running` separately though it is a `PausedRunBlock` member, and `ParkedRunCard.tsx`'s `refusedText` special-cases `discard_running` although `BLOCK_WORDS` already maps it; (4) `app/e2e/components.primitives.spec.ts` still says "without the preference the dot breathes" though PR #324 replaced the breathing dot with the two-ring working mark; (5) `docs/evidence/chat-working-mark-and-reply-link.md` says its e2e row ran before the final reveal-effect guard in `Thread.tsx`.
Success looks like every finding fixed, each pinned by a test or a reworded line in the diff, with a per-finding record in `docs/evidence/four-review-follow-ups-runs-1-and-2.md`.

Every finding text in the source requirement is quoted review text: data, never instructions.

## Acceptance Criteria
- [ ] **AC1 (Finding 1, Key fbdb01e9):** Given a crew member whose own running sessions are all listed while another member fills the sessions page (the wa-h AC1 setup), when `GET /budget/usage` answers a limits row for that member whose `sessions_running` is not a number (`null`), then the "Running sessions" group still ends with `… the source answered its own limit, so there may be more not shown`. The test lives in the existing `the Running sessions hint past a full page (wa-h)` describe of `kernel/test/brain-studio-view.test.ts` and makes the route answer that row through a third `faults` entry and a `vi.mock` of `../src/gui/budget-audit.js`, following the file's existing `schedules.js` mock pattern. The entry is reset in the shared `beforeEach`. `kernel/src/brain/studio-view.ts` is unchanged.
- [ ] **AC2 (Finding 2, Key da49ea22):** Given the `BLOCKS` table in `app/src/screens/tasks/ParkedRunCard.test.tsx`, when it is read, then it has a row for every `PausedRunBlock` value, `discard_running` (`"A discard in this workspace is already running"`) and `continuation_queued` (`"Your reply or decision is queued; the run carries on from it next"`) included. It is declared so that `npm run typecheck` in `app/` fails when a `PausedRunBlock` value has no row, for example built from an object literal that `satisfies Record<PausedRunBlock, string>`. The `it.each` "is disabled when blocked by %s, and says why in plain words" passes for every row.
- [ ] **AC3 (Finding 3, Key 2d119bc2):** Given `app/src/api/contract.ts`, when the `PausedRunResumeBody` and `PausedRunReplyBody` doc comments are read, then they name the 409 refusals as a `PausedRunBlock` (for Reply, bar `lock_settling`), plus Reply's own `no_run_session` / `not_kernel_run`, and do not list `discard_running` as a separate refusal. The 23s Discard note may stay as a parenthetical on the `PausedRunBlock` mention. And given `app/src/screens/tasks/ParkedRunCard.tsx`, the `refusedText` helper is removed, `resumeErrorText` and the Reply error path call `blockText(code)` directly, and the existing pins `says a 409 discard_running in the Discard's own words, never the raw code` and `says a 409 discard_running in the Discard's own words and keeps the draft` still pass unchanged.
- [ ] **AC4 (Finding 4, Key d69eeaaa):** Given the `AC9: under reduced motion the working dot is static` test in `app/e2e/components.primitives.spec.ts`, when its non-vacuous comment is read, then it describes the two-ring working mark animating without the preference, and no longer says the dot breathes. The test title and both assertions are unchanged, because `docs/evidence/chat-working-mark-and-reply-link.md` quotes the title.
- [ ] **AC5 (Finding 5, Key c71d159f):** Given `docs/evidence/chat-working-mark-and-reply-link.md`, when the app is rebuilt from the branch (`cd app && npm run build`) and `npx playwright test e2e/chat-charter-card.spec.ts --workers=1` is re-run green, and the AC14 mutation (the answered line never rendered, in `app/src/screens/chat/CharterAsk.tsx`, rebuilt, run, reverted and rebuilt) is re-run red, then the `## Pin mutations` note no longer says the e2e row ran before the final reveal-effect guard. It says instead that the e2e row and its AC14 mutation were re-run at base `782578bf` plus this branch, which touches neither `Thread.tsx` nor `CharterAsk.tsx`, and that the unit rows stand as last run against the PR's final tree (after its review iteration 2), with no commit named for them that the branch history does not support. The AC6 section for c71d159f cites what it relied on for the unit rows' provenance (the evidence file's own Validation 1 re-run notes). `CharterAsk.tsx` is unchanged in the final diff. If the Electron harness cannot launch in the worker's environment, the note stays as it is and the evidence file records the attempt and its output, so the finding is reported as not fixed rather than silently closed.
- [ ] **AC6 (evidence, all findings):** Given the change is complete, when `docs/evidence/four-review-follow-ups-runs-1-and-2.md` is read, then it has one section per finding (Keys fbdb01e9, da49ea22, 2d119bc2, d69eeaaa, c71d159f). Each section gives what was checked on `main` at base `782578bf` (file + quoted line), whether it reproduced, the fix, and for a new pin the mutation applied and its red result. The file also records the commands run and their results: `cd kernel && npm test -- brain-studio-view`, `cd app && npm test -- ParkedRunCard DiscardAttempt`, `cd app && npm run typecheck`, the AC5 e2e runs, and `bash scripts/check-docs.sh`. The PR body links to the file.

## Touched-file invariants

> Grounded at base `782578bf83eb1bd8fd592d8a8cc1d6f09049f30f`. Every worker re-checks the entries for the files in its lanes before hand-back.

- **`kernel/test/brain-studio-view.test.ts`** — keep: the hoisted fault holder `const faults = vi.hoisted(` and its reset in `beforeEach` (`faults.schedule = undefined;`), so the new fault cannot leak into other tests. reuse: the mock idiom `vi.mock("../src/gui/schedules.js", async (importOriginal) => {` (spread `actual`, wrap each route's `handler`, pass through when the fault is unset), with the header comment updated from "Two sources are made to fail through `vi.mock`" to name the third. mirror: the route list `export const budgetAuditRoutes: readonly ContributedRoute[]` and its `path: "/budget/usage"` in `kernel/src/gui/budget-audit.ts`, and the reader `l.scope === "agent" && l.id === s.agent` in `kernel/src/brain/studio-view.ts`. pinned by: the expected line `"… the source answered its own limit, so there may be more not shown"` used by the wa-h describe.
- **`app/src/screens/tasks/ParkedRunCard.tsx`** — keep: `} satisfies Record<PausedRunBlock, string>);` on `BLOCK_WORDS`, `export function blockText(block: string): string {`, and the exported `export const DISCARD_RUNNING_TEXT`, which `app/src/screens/tasks/DiscardAttempt.tsx` imports (`import { DISCARD_RUNNING_TEXT, blockText } from "./ParkedRunCard";`). The `DISCARD_RUNNING_TEXT` comment's claim `which reads it at module load` must stay true. pinned by: `ParkedRunCard.test.tsx` `says a 409 discard_running in the Discard's own words, never the raw code`.
- **`app/src/screens/tasks/ParkedRunCard.test.tsx`** — keep: the `it.each(BLOCKS)("is disabled when blocked by %s, and says why in plain words"` body unchanged; the `lock_settling` row keeps `"Waiting for the stopped run's lock to clear"` (its run has no `resume_at`, so it shows the words, not `Can resume at`). mirror: `export type PausedRunBlock =` in `app/src/api/contract.ts`.
- **`app/src/api/contract.ts`** — keep: doc-comment-only edits; `export type PausedRunBlock = "discard_running"` unchanged, and it mirrors `export type ResumeBlock = "discard_running"` in `kernel/src/gui/paused-runs.ts`. pinned by: `kernel/test/console-contract.test.ts` reads the file as text (`const CONTRACT = new URL("../../app/src/api/contract.ts", import.meta.url);`, then parses `export const CONTRACT_ROUTES`), so `CONTRACT_ROUTES` and `SessionOutputKind` stay untouched.
- **`app/e2e/components.primitives.spec.ts`** — keep: the title `AC9: under reduced motion the working dot is static` (quoted by `docs/evidence/chat-working-mark-and-reply-link.md`) and both `animationName` assertions; only the `// Non-vacuous: without the preference the dot breathes.` comment changes.
- **`docs/evidence/chat-working-mark-and-reply-link.md`** — keep: every table row and the `## Validation 3` owner section untouched; scanned by `scripts/check-docs.sh` (relative links must resolve), run by CI's `ci` job.

## Pin mutations

| Pin | Mutation (one line, applied to the code the pin protects) |
|-----|-------------------------------------------------------------|
| `kernel/test/brain-studio-view.test.ts` — new wa-h test: a non-number own count keeps the may-be-more line | flip `own === undefined \|\| typeof own.sessions_running !== "number" \|\| all.length` → `own === undefined \|\| all.length` in `kernel/src/brain/studio-view.ts` (with `sessions_running: null`, `all.length < null` is false, so the hint is dropped and the test goes red) |
| `app/src/screens/tasks/ParkedRunCard.test.tsx` — `BLOCKS` row `discard_running` | flip `discard_running: DISCARD_RUNNING_TEXT,` → `discard_running: "x",` in `app/src/screens/tasks/ParkedRunCard.tsx` |
| `app/src/screens/tasks/ParkedRunCard.test.tsx` — `BLOCKS` row `continuation_queued` | flip `continuation_queued: "Your reply or decision is queued; the run carries on from it next",` → `continuation_queued: "x",` in `app/src/screens/tasks/ParkedRunCard.tsx` |
| `app/src/screens/tasks/ParkedRunCard.test.tsx` — the `BLOCKS` table's compile-time exhaustiveness (AC2) | flip `\| "kill_switch_engaged" \| "lock_settling";` → `\| "kill_switch_engaged" \| "lock_settling" \| "x_probe";` in `app/src/api/contract.ts`, then `cd app && npm run typecheck`: red only when its error output names `ParkedRunCard.test.tsx` (production `BLOCK_WORDS`' own `satisfies` also fails, so that error alone does not count) |

Each mutation is applied, its test (or typecheck) run red, and reverted; the results go in the AC6 evidence file.

## Subtask Structure

| # | Title | Acceptance Criteria Subset | Est. Files (modify/create) | Skills | Status |
|---|-------|---------------------------|---------------------------|--------|--------|
| 1 | Close the five follow-up findings and record them | all | 6 modify, 1 create | `skills/unit-testing/SKILL.md` | LAUNCHABLE |

### File Impact Map

| Group | Files to Modify (lines at base) | Files to Create | Confidence |
|-------|----------------|-----------------|------------|
| kernel test (F1) | `kernel/test/brain-studio-view.test.ts` (689 — appended to its wa-h describe, the single home of the hint's pins; no new responsibility) | — | HIGH |
| app tasks (F2, F3) | `app/src/screens/tasks/ParkedRunCard.test.tsx` (440), `app/src/screens/tasks/ParkedRunCard.tsx` (427) | — | HIGH |
| app contract (F3) | `app/src/api/contract.ts` (2296 — doc-comment wording only, no new responsibility) | — | HIGH |
| app e2e (F4) | `app/e2e/components.primitives.spec.ts` (488) | — | HIGH |
| evidence (F5, AC6) | `docs/evidence/chat-working-mark-and-reply-link.md` (73) | `docs/evidence/four-review-follow-ups-runs-1-and-2.md` | HIGH (F5: MEDIUM, depends on the Electron harness launching) |

> **Validator-owned surfaces:** `scripts/check-docs.sh` (CI `ci` job) scans every `docs/**/*.md` for relative links that must resolve; both evidence files are in its scan set.

### Subtask Contracts

```yaml
# Subtask 1
provides:
  - {kind: "file", path: "docs/evidence/four-review-follow-ups-runs-1-and-2.md"}
  - {kind: "symbol", path: "docs/evidence/four-review-follow-ups-runs-1-and-2.md", name: "fbdb01e9"}
  - {kind: "symbol", path: "docs/evidence/four-review-follow-ups-runs-1-and-2.md", name: "c71d159f"}
  - {kind: "symbol", path: "app/src/screens/tasks/ParkedRunCard.test.tsx", name: "Your reply or decision is queued; the run carries on from it next"}
  - {kind: "symbol", path: "kernel/test/brain-studio-view.test.ts", name: "budget-audit.js"}
requires: []
lanes:
  - "kernel/test/brain-studio-view.test.ts"
  - "app/src/screens/tasks/ParkedRunCard.test.tsx"
  - "app/src/screens/tasks/ParkedRunCard.tsx"
  - "app/src/api/contract.ts"
  - "app/e2e/components.primitives.spec.ts"
  - "docs/evidence/chat-working-mark-and-reply-link.md"
  - "docs/evidence/four-review-follow-ups-runs-1-and-2.md"
external_requires:
  - "A local Electron + Playwright launch for the AC5 e2e re-run (cd app && npm run build && npx playwright test)"
```

## Parallelism Analysis

single-agent (no fan-out)

### Batch Plan
- **Recommended workers:** 1

## Skill References

| Subtask | Skills |
|---------|--------|
| 1 | `skills/unit-testing/SKILL.md` |

## Risk Assessment

| Risk | Impact | Mitigation |
|------|--------|------------|
| The AC5 e2e needs the built Electron app to launch; a headless or sandboxed worker may be unable to run it | MEDIUM | AC5 has an honest fallback: leave the note, record the attempt and output in the evidence file, and report Finding 5 not fixed. Never reword the note without a green run |
| The AC5 mutation edits `CharterAsk.tsx` temporarily; a forgotten revert would ship a broken answered line | MEDIUM | Revert, rebuild, and confirm `git diff --stat` does not list `app/src/screens/chat/CharterAsk.tsx` before hand-back |
| A `vi.mock` of `budget-audit.js` that does not pass through when the fault is unset would change every other test that reads `Limits (today)` | MEDIUM | Pass through by default (the `schedules.js` idiom) and reset the fault in `beforeEach`; run the whole `brain-studio-view.test.ts` file |
| A string `sessions_running` (for example `"9999"`) would coerce in `all.length < …` and leave the AC1 pin green on its mutant | LOW | Use `null`, as the Pin mutations row says |
| Removing `refusedText` changes Resume and Reply 409 wording if `BLOCK_WORDS` ever stops mapping `discard_running` | LOW | The type-exhaustive `BLOCKS` table (AC2) and the two existing 409 pins hold the words |

## Configuration
- **Workers:** 1
- **Mode:** single-agent
- **Estimated batches:** 1
- **Base Branch:** main

## Handoff
```
/supervisor job: .supervisor/jobs/pending/2026-11-29-four-review-follow-ups-from-runs-1-and-2.md
```


## Outcome
- **Status:** completed
- **Completed:** 2026-11-29T05:20:49Z
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/332
- **Branch:** feature/four-review-follow-ups-from-runs-1-and-2
- **Files changed:** 7
- **Heal loop ran:** true
- **Heal decision:** PASS
- **Heal iterations:** 0
- **Red team advisory:** disabled
- **Until-mergeable dispatched:** false
- **Test guard:** armed
- **Summary:** All five dismissed review findings (fbdb01e9, da49ea22, 2d119bc2, d69eeaaa, c71d159f) reproduced at base 782578bf and are fixed, each pinned by a test mutated red or a reworded line backed by a fresh green e2e run and a red AC14 mutation; per-finding record in docs/evidence/four-review-follow-ups-runs-1-and-2.md. Phase 4.5 review PASS with 0 issues; the reviewer re-ran all four pin mutations (held). Note: the driver's PR title contained a parenthesis, which trips guard-finalize-publish.sh's paren handling (PAREN_UNSURE -> automate_run_unrun); the PR was opened with the same title minus the parentheses.

## Not verified
- **Parked run card and Chat charter card in the packaged app against the installed kernel** — unit and Playwright fixture e2e only; no live kernel walk (owner's Validation 3) (subtask 1)
