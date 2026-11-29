# Supervisor Job: wa-h — a crew member's "Running sessions" hint counts only its own sessions

## Environment
- **Project:** ~/orca/workspaces/loomwright-studio/starfish-clone
- **CLAUDE.md:** ✓ Found (fresh)
- **Git:** clean (0 files), branch: main
- **GitHub CLI:** ✓ Authenticated
- **Blockers:** 0 | **Warnings:** 0
- **Source requirement:** .supervisor/requirements/wright-aware/2026-11-28-140000-wa-h-a-crew-members-running-sessions-hint-counts-only-its-own-sessions.md
- **Base commit:** 9d5fc655eec5e8ce2a6bfb83b28242b7a883928d

## Feasibility

| # | Check | Verdict | Detail |
|---|-------|---------|--------|
| 1 | Tech Stack Compatibility | GO | Strict TypeScript + vitest in `kernel/`; no new dependency |
| 2 | Dependency Availability | GO | Uses only the route arrays `studio-view.ts` already imports (`sessionOutputRoutes`, `budgetAuditRoutes`) |
| 3 | Architecture Fit | GO | Keeps wa-d's rule: every fact read through the owner route's handler; no new SQL, no new import |
| 4 | Scope vs Supervisor Capability | GO | 3 files, well under the single-agent threshold |
| 5 | Hard Blockers | GO | None; all three paths exist and are the requirement's Touches |

**Overall Verdict:** GO

## Task
**Goal:** A crew member's "Running sessions" group in `## Studio right now` says "may be more" only when that member's own running/starting sessions may lie beyond the rows read; Wright's group keeps today's global rule.

**Problem Statement:**
The owner needs a crew member's Studio view to tell it the truth about its own running-sessions list, because a crew member told to distrust a complete list may act on a false premise.
Currently, `kernel/src/brain/studio-view.ts` (the `Running sessions` group) reads `GET /sessions?status=running` and `?status=starting` with `limit: SESSIONS_LIMIT` (500, newest first), filters to the member's rows, and sets `atLeast` from the **unfiltered** lengths (`running.length >= SESSIONS_LIMIT || starting.length >= SESSIONS_LIMIT`). With 500+ Studio-wide sessions, every crew member's group says "… the source answered its own limit, so there may be more not shown" even when all of its own sessions are listed.
Success looks like: the member's hint fires only when its own rows may be beyond the page (page full AND it has more running+starting sessions than were listed); Wright unchanged; three tests pin AC1–AC3.

**Approach (chosen, and why):** `GET /sessions` has no agent filter and no cursor (checked: `listSessions` in `kernel/src/console/output.ts` takes only `status` and `limit`). Adding one would change `kernel/src/console/output.ts`, outside this item's Touches, and the route's contract (a non-goal). Instead, for a crew member only, and only when the global page is full, compare the member's listed own rows with its own running+starting count from `GET /budget/usage?days=1` — the owner route the view already reads (memoized `budget()`) for its Limits group. That count is `rosterOf`'s `sessions_running` (`SELECT COUNT(*) FROM sessions WHERE agent = ? AND status IN ('starting', 'running')`), i.e. exactly the set the group lists. Rows are newest first, so every own row with an id inside the page is listed; own rows beyond exist iff listed < count. Any failure to get that count (route not 200, no agent row for the member, non-number) keeps the hint (`true`) — never present a possibly truncated list as complete.

## Acceptance Criteria
- [ ] AC1. Given a crew member whose own running and starting sessions are all listed, and all of Studio has at least `SESSIONS_LIMIT` running (or starting) sessions, when its Studio view is built, then its "Running sessions" group lists its sessions with no "may be more" or "at least" line.
- [ ] AC2. Given a crew member that has more running or starting sessions than the group can show (own sessions beyond the full global page), when its view is built, then its group still says more may exist (the existing `atLeast` / hidden-count wording: `… the source answered its own limit, so there may be more not shown` or `… and at least <n> more not shown`).
- [ ] AC3. Given Wright, when its view is built with at least `SESSIONS_LIMIT` running sessions, then the "Running sessions" group lists all of Studio's sessions (capped at `MAX_STUDIO_GROUP_ITEMS`) and its hint keeps today's global rule (`… and at least <n> more not shown`).
- [ ] AC4. Given the crew hint, then it is decided from crew-scoped data, in this code shape inside the `Running sessions` guard of `kernel/src/brain/studio-view.ts`:
  - `const pageFull = running.length >= SESSIONS_LIMIT || starting.length >= SESSIONS_LIMIT;` (today's global expression, kept literally)
  - `const ownMayBeBeyond = ...` — computed only when `!s.wright && pageFull` (otherwise `false`, so `budget()` is not called earlier than today when the page is not full): the `GET /budget/usage` `limits` row with `scope === "agent"` and `id === s.agent`; `true` when that row is missing, its `sessions_running` is not a number, or the read throws/rejects (caught inside the guard); else `all.length < sessions_running`.
  - `atLeast: s.wright ? pageFull : pageFull && ownMayBeBeyond,`
  The memoized `usage` / `budget()` declarations move above the `Running sessions` group (unchanged text) so both groups share the one read; no new import, no new SQL, every fact still read through the owner route's handler (`routeBody`), and `MAX_STUDIO_VIEW_CHARS` still bounds the section.
- [ ] AC5. Given `kernel/test/brain-studio-view.test.ts`, then it gains (a) an AC1 test: a store seeded with `SESSIONS_LIMIT` running sessions of another agent plus one newer running session of the crew member, asserting the member's group equals exactly `["Running sessions:", <its one session line>]` (no `… ` line); (b) an AC2 test: the member's one session is the OLDEST, followed by `SESSIONS_LIMIT` running sessions of another agent, asserting the member's group ends with `… the source answered its own limit, so there may be more not shown`; (c) an AC3 test: Wright with `SESSIONS_LIMIT` running sessions, asserting the group's last line is `… and at least ${SESSIONS_LIMIT - MAX_STUDIO_GROUP_ITEMS} more not shown`. Each pin turns red under its `## Pin mutations` row. `SESSIONS_LIMIT` is imported as `MAX_SESSIONS_LIMIT` from `../src/console/output.js` (never hard-coded 500); seed the 500 rows inside one `store.transaction`.
- [ ] AC6. Given a crew member's view, then it still contains only its own items (the existing "a crew member sees only its own items (AC3)" test stays green unchanged) and building it writes nothing to the store (the existing "the view writes nothing of its own (AC9)" tests stay green unchanged).
- [ ] AC7. Given `docs/architecture/brain.md` §"Studio right now", then its `Running sessions` row (or the Bounds paragraph) states that a crew member's "may be more" hint fires only when its own running/starting sessions may lie beyond the page read, decided from its own count in `GET /budget/usage`; Wright's follows the global page.
- [ ] AC8. Given the change, then `cd kernel && npm ci && npm test` passes and `bash scripts/check-docs.sh` passes.

## Touched-file invariants

> Grounded at base `9d5fc655eec5e8ce2a6bfb83b28242b7a883928d`. Every worker re-checks the entries for the files in its lanes before hand-back.

- **`kernel/src/brain/studio-view.ts`** — keep: never throws/rejects — each source under its own guard (`async function guarded(name: string, empty: string, max: number`), so the new count read must be caught inside the Running sessions guard and fall back to `true`, never turn the group `unavailable`; keep the imports list exactly (the module comment's `Never the Agent SDK, the session manager, \`../budget/cap.js\``; no import of `../agents/roster.js`) and no new SQL (`Only the four "Recent mistakes" queries are this module's own SQL`); keep the one memoized budget read (`usage ??= routeBody(budgetAuditRoutes, "/budget/usage", { days: "1" }, store, s.now)`) — moving it is allowed, duplicating it is not (wa-c's audited upgrade must still run once per view); keep Wright's global rule (`running.length >= SESSIONS_LIMIT || starting.length >= SESSIONS_LIMIT`); keep the render wording (`… the source answered its own limit, so there may be more not shown`); reuse: `routeBody`, `arrayOf`, `isObject`, `str`; mirror: the count comes from `kernel/src/agents/roster.ts` `status IN ('starting', 'running')` via `kernel/src/gui/budget-audit.ts` `sessions_running: entry.sessions_running,`, the same statuses the group reads; update the module comment if it describes the hint; pinned by: `kernel/test/brain-studio-view.test.ts` (`group(v, "Running sessions")`) and `kernel/test/brain-guide.test.ts` (imports `MAX_STUDIO_VIEW_CHARS`).
- **`kernel/test/brain-studio-view.test.ts`** — keep: the existing fixtures (`function session(agent: string, status: string`, `function member(id: string`, `function group(section: string, name: string)`) — reuse them, add no parallel helper; the `vi.mock` fault seams (`faults.approvals`, `faults.schedule`) unchanged; every existing test unchanged.

## Pin mutations

| Pin | Mutation (one line, applied to the code the pin protects) |
|-----|-------------------------------------------------------------|
| `kernel/test/brain-studio-view.test.ts` — AC1 test (crew list complete, page full, no `… ` line) | flip `s.wright ? pageFull : pageFull && ownMayBeBeyond` → `pageFull` in `kernel/src/brain/studio-view.ts` |
| `kernel/test/brain-studio-view.test.ts` — AC2 test (crew own row beyond the page keeps the hint) | flip `pageFull && ownMayBeBeyond` → `false` in `kernel/src/brain/studio-view.ts` |
| `kernel/test/brain-studio-view.test.ts` — AC3 test (Wright keeps `… and at least <n> more not shown`) | flip `s.wright ? pageFull :` → `s.wright ? false :` in `kernel/src/brain/studio-view.ts` |

## Subtask Structure

| # | Title | Acceptance Criteria Subset | Est. Files (modify/create) | Skills | Status |
|---|-------|---------------------------|---------------------------|--------|--------|
| 1 | Crew-scoped Running sessions hint + tests + doc | all | 3 modify, 0 create | `skills/unit-testing/SKILL.md` | LAUNCHABLE |

### Subtask Contracts

```yaml
# Subtask 1
provides:
  - {kind: "symbol", path: "kernel/src/brain/studio-view.ts", name: "ownMayBeBeyond"}
  - {kind: "symbol", path: "kernel/src/brain/studio-view.ts", name: "pageFull"}
  - {kind: "file", path: "kernel/test/brain-studio-view.test.ts"}
  - {kind: "file", path: "docs/architecture/brain.md"}
requires: []
lanes:
  - "kernel/src/brain/studio-view.ts"
  - "kernel/test/brain-studio-view.test.ts"
  - "docs/architecture/brain.md"
external_requires: []
```

### File Impact Map

| Group | Files to Modify (lines at base) | Files to Create | Confidence |
|-------|----------------|-----------------|------------|
| studio-view | `kernel/src/brain/studio-view.ts` (474) | — | HIGH |
| tests | `kernel/test/brain-studio-view.test.ts` (632 — appending three cases to the file that already holds every wa-d fixture and the crew-scoping tests; the single home for this module's tests) | — | HIGH |
| docs | `docs/architecture/brain.md` (516 — one sentence in the existing §"Studio right now", the single home for this section's description) | — | HIGH |

New responsibility "crew-scoped hint": home is the existing `Running sessions` guard in `studio-view.ts` (474, below the threshold). No helper is copied across siblings.

> **Validator-owned surfaces:** `scripts/check-docs.sh` scans `docs/`, `CLAUDE.md`, `README.md` for relative links and decision numbers; the doc edit adds no link, so no further surface changes.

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
| Count and page are two reads at slightly different times; a session ending between them could make listed > count | LOW | Then `all.length < count` is false and every listed row is real — no hidden rows are claimed complete wrongly; a session starting between reads makes count larger → hint stays (conservative) |
| Calling `budget()` earlier changes when wa-c's audited upgrade runs, or runs it twice | MEDIUM | Call it only for `!s.wright && pageFull`; keep the single memoized `usage` promise; the existing "runs wa-c's audited upgrade once (one event, one backup)" test must stay green |
| A rejected `budget()` promise is memoized and would now be first observed in Running sessions | LOW | Catch inside the Running sessions guard → `ownMayBeBeyond = true`; the Limits group still reports it `unavailable` as today |
| Seeding 500 sessions slows the suite | LOW | One `store.transaction` around the inserts |
| `rosterOf` lists a member only from the `agents` table; a test that skips `member("<id>")` gets no agent row and thus the conservative hint | LOW | Seed the crew member with `member(...)` in AC1/AC2 tests |

## Configuration
- **Workers:** 1
- **Mode:** single-agent
- **Estimated batches:** 1
- **Base Branch:** main

## Handoff
```
/supervisor job: .supervisor/jobs/pending/2026-11-29-wa-h-crew-running-sessions-hint.md
```

## Outcome
- **Status:** completed
- **Completed:** 2026-11-29T00:05:32Z
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/327
- **Branch:** feature/wa-h-crew-running-sessions-hint
- **Files changed:** 3
- **Heal loop ran:** true
- **Heal decision:** PASS
- **Heal iterations:** 1
- **Red team advisory:** disabled
- **Until-mergeable dispatched:** false
- **Test guard:** armed
- **Summary:** A crew member's Running sessions hint now fires only when the page is full and its own running/starting count from GET /budget/usage exceeds the listed rows (unreadable count keeps the hint); Wright keeps the global rule. 3 pin tests (each held under its mutation) + 2 fail-safe tests from heal round 1; brain.md row updated; kernel suite 5660 passed, check-docs OK.

## Not verified
- **a real crew session's prompt with 500+ Studio-wide running sessions** — covered only at the reader level (studioView); not run live (subtask 1)
