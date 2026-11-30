# Supervisor Job: The tracker panel shows only the chosen tracker's row

## Environment
- **Project:** ~/orca/workspaces/loomwright-studio/starfish-clone
- **CLAUDE.md:** ✓ Found (fresh)
- **Git:** clean (0 files), branch: main
- **GitHub CLI:** ✓ Authenticated
- **Blockers:** 0 | **Warnings:** 0
- **Source requirement:** .supervisor/requirements/followups-2026-11-30/2026-11-30-180000-the-tracker-panel-shows-only-the-chosen-trackers-row.md
- **Base commit:** 7cd58f54cecfe6fe344bd999d19b25c12d679ba4

## Feasibility
- **Verdict:** GO
- Tech stack: React + TypeScript app (`app/`), vitest + Testing Library, the same stack the panel's existing item 23d tests use. GO.
- Dependencies: none new. GO.
- Architecture fit: a renderer-only state fix inside `app/src/screens/chat/CharterCard.tsx`, with no kernel, IPC or API change. GO.
- Scope: one hook, two callers, and tests in two files. Single agent. GO.
- Hard blockers: none. GO.

## Task
**Goal:** When the owner switches the open tracker panel from one tracker kind to the other (ClickUp ↔ Jira), the panel starts from "loading" for the new kind and never shows the previous kind's row, capabilities, error or Retry under the new kind's label, in both places the panel is mounted.

**Problem Statement:**
The owner, approving a held crew create or update, needs the tracker panel to show only the chosen tracker's tools, because they tick access against what the panel shows.
Currently `useTrackerConnection(api, kind)` in `app/src/screens/chat/CharterCard.tsx` re-runs its effect when `kind` changes but never resets its `state`. Both callers, `CharterCard.tsx` (`kind={trackerOpen}`) and `app/src/screens/approvals/ApprovalsScreen.tsx` (`kind={trackerOpen}`), switch `trackerOpen` between kinds without unmounting `TrackerPanel`. So until the new `GET /connectors` read answers, the panel shows ClickUp's row (or its error and Retry) under the "Jira" label. PR #337 capped that window at its 30 s deadline but did not close it, so the owner can choose access against the wrong tracker's tools.
Success looks like this: a test that switches kinds with the new read still pending is red on base `7cd58f54` and green after the change, in both callers' suites.

**Verified on base `7cd58f54` (Finding 1, Key 2374a64f, re-verify):** the code still reproduces it. `const [state, setState] = useState<TrackerConnection>({ status: "loading" });` is never reset on a `kind` change; the effect's deps are `[api, kind, attempt]`; and the effect's cleanup (`live = false; clearTimeout(deadline);`) already drops the old read's answer and timer. The defect is the stale render between the switch and the new read's answer. The worker re-checks this on the worker's base with the AC1 test (red first).

**Required shape:** reset inside `useTrackerConnection`, so that one change covers both callers and any future one. For example, tag the stored state with the kind it was read for and treat a mismatch as `loading`, or reset `state` to loading when `kind` changes. Keying `<TrackerPanel key={trackerOpen} …>` at the callers may be added ON TOP, never INSTEAD: keying alone leaves the `TrackerPanel`-level AC1 case red. Each guard must be the one its pin's mutation removes (see `## Pin mutations`).

## Acceptance Criteria
- [ ] AC1. Given base `main` at `7cd58f54`, when a test opens the panel for one kind (ClickUp), lets its read answer, then switches the same mounted panel to the other kind (Jira) with the new `GET /connectors` read still hung, then the panel shows Jira's loading status (`Reading Jira's tools…`, role `status`). Because the stale state is drawn under the NEW kind's label and test ids on base (the alert text comes from `label`, the list's ids from `` `charter-tracker-${kind}` ``, and `data-kind={kind}` already reads "jira"), the negative checks assert what the bug actually shows: while the Jira read hangs the panel has no checkbox at all (`queryAllByRole("checkbox")` is empty), no `charter-tracker-jira-*` test id, none of the first read's capability labels (for example "Read tickets"), no `role="alert"` and no Retry button. Two cases are covered: a first read that answered OK (the stale list), and a first read that failed or hit the deadline (the stale alert and Retry). The test is written first and fails on today's `main` on these negative checks, not only on the loading text. It exists at the `TrackerPanel` level (re-render with a new `kind` prop) and through both callers: `app/src/screens/chat/CharterCard.test.tsx` (the Chat card, with a display carrying both a ClickUp and a Jira no-access line, pressing each line's Choose access) and `app/src/screens/approvals/ApprovalsScreen.test.tsx` (the approvals detail's charter card, the same two lines).
- [ ] AC2. Given the panel open for one kind, when the owner switches to the other kind, then the panel starts from loading for the new kind, in both callers (`CharterCard.tsx`, `ApprovalsScreen.tsx`), because `useTrackerConnection` itself resets on a `kind` change (caller keying is optional and only additional). And when the previous kind's read answers after the switch, then that answer is dropped: the panel stays loading until the new kind's own read answers, and then shows the new kind's row.
- [ ] AC3. Given #337's per-read deadline (`TRACKER_READ_DEADLINE_MS`), its Retry and its `console.warn` log line, when a read for the old kind is pending (or a Retry for it was pressed) and the owner switches kinds, then the old kind's deadline never fires into the new kind: no error state and no log line naming the old kind after the switch. The new kind gets its own full deadline, measured from the switch, with its log line naming the new kind. Retry on the new kind re-reads only the new kind.
- [ ] AC4. Given the change, when `cd app && npm run typecheck`, the full app unit suite (`cd app && npm test`) and `bash scripts/check-docs.sh` run, then all three pass.
- [ ] AC5 (Finding 1, Key 2374a64f). Given the finding, when the worker re-verifies it on `main` with the AC1 test, then if it reproduces (expected, per the base check above) it is fixed by AC2/AC3, and if it does not reproduce, the PR's commit message records it as not reproducible, with what was checked.

## Touched-file invariants

> Grounded at base `7cd58f54`. Every worker re-checks the entries for the files in its lanes before hand-back.

- **`app/src/screens/chat/CharterCard.tsx`**. Keep #337's deadline and its rationale: `export const TRACKER_READ_DEADLINE_MS = 30_000;`. Keep the one log line per unsettled read, worded `did not settle within` and naming the kind (`(tracker ${kind})`). Keep the Retry label `export const RETRY_TRACKER_READ = "Retry";` and Retry's focus rule `panelRef.current?.focus();` (focus stays on the panel, which survives every state). Keep the effect's cleanup that drops a late answer and its timer (`live = false;` with `clearTimeout(deadline);`). Keep a late answer for the SAME kind still replacing a deadline failure ("a late answer still lands"). Keep the test hooks `data-testid="charter-tracker-panel"` and `data-kind={kind}`. Never default a failed read to "not connected" (`never "not connected"` in the hook's doc). Nothing is ticked by default (invariant 1): `held={grant?.kind === kind ? grant.tools : []}`. Reuse: the existing `TrackerConnection` union (`{ readonly status: "loading" }`) for the reset state, with no new state type beside it. Pinned by: `app/src/screens/chat/CharterCard.test.tsx` `describe("item 23d: a read of the connection that never answers"` (needles `"did not settle"`, `TRACKER_READ_DEADLINE_MS`).
- **`app/src/screens/approvals/ApprovalsScreen.tsx`**. Keep: the panel mounts only while the approval is pending (`pending && trackerOpen !== null ?`). Keep the shared import `import { TrackerPanel, trackerFix } from "../chat/CharterCard";`, with no second copy of the panel or its hook. This file changes only if the worker keys the panel here (a one-attribute edit). Mirror: whatever keying or reset form `CharterCard.tsx`'s own caller (`kind={trackerOpen}`) uses, so that the two callers behave the same.
- **`app/src/screens/chat/CharterCard.test.tsx`**. Keep: the item 23d `describe` fakes only the timers (`vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });`, never microtasks) and unmounts on the fake clock before restoring real timers (`cleanup();` before `vi.useRealTimers();`), so fake timers never leak into later tests. Any new deadline, late-answer or Retry case goes inside that `describe` or copies both hooks exactly. Reuse: `hangingConnectors`, `advance`, `answer`, `clickup(` and `trackerKit(`, with no second copy. A `jira(` fixture is added beside `clickup(`, and a two-line display beside `trackerDisplay(`. Keep the existing 23d assertions unchanged (needles `"did not settle"`, `TRACKER_READ_DEADLINE_MS`).
- **`app/src/screens/approvals/ApprovalsScreen.test.tsx`**. Reuse: the 18d fixture `const held = (overrides` inside `describe("the charter card (phase 8 item 18d)"`, passing the two-tracker-line display through `held({ display })`. Keep every existing case in that `describe` unchanged. The new case routes `GET /connectors` on its own fake bridge, and a hung read is settled or the component unmounted before the test ends.

## Pin mutations

| Pin | Mutation (one line, applied to the code the pin protects) |
|-----|-------------------------------------------------------------|
| `app/src/screens/chat/CharterCard.test.tsx` — AC1 TrackerPanel-level kind switch (no checkbox, alert, Retry or old capability label while the new read hangs) | remove the hook's kind reset (the kind-mismatch → loading line, or the reset-on-kind-change line), so the hook renders its stored state whatever its kind |
| `app/src/screens/chat/CharterCard.test.tsx` — AC1 through the Chat card (two tracker lines, switch with read hung) | the same hook mutation as row 1, plus removing the Chat caller's `key={trackerOpen}` if one was added on top |
| `app/src/screens/approvals/ApprovalsScreen.test.tsx` — AC1 through the approvals detail (two tracker lines, switch with read hung) | the same hook mutation as row 1, plus removing the approvals caller's `key={trackerOpen}` if one was added on top |
| `app/src/screens/chat/CharterCard.test.tsx` — AC2 the previous kind's late answer is dropped | remove the single guard that drops it (`if (!live) return;` in `CharterCard.tsx` when that is the only guard; if the reset also tags state by kind, the tag comparison instead). The worker names the line in the commit message. |
| `app/src/screens/chat/CharterCard.test.tsx` — AC3 the old kind's deadline never fires into the new kind (no error and no log line naming the old kind after the switch) | delete the effect cleanup's `clearTimeout(deadline);` (the one inside `return () => {`, not the one after the `await`) in `app/src/screens/chat/CharterCard.tsx` |
| `app/src/screens/chat/CharterCard.test.tsx` — AC3 the new kind gets its own full deadline from the switch, its log line naming the new kind (the new kind is still loading at `TRACKER_READ_DEADLINE_MS - 1` after the switch, and errors with a `(tracker jira)` line at the deadline) | flip `}, [api, kind, attempt]);` → `}, [api, attempt]);` in `app/src/screens/chat/CharterCard.tsx` (no new read or deadline starts on the switch) |
| `app/src/screens/chat/CharterCard.test.tsx` — AC3 Retry on the new kind re-reads only the new kind (after Retry the `GET /connectors` answer's Jira row shows, not ClickUp's) | flip `.find((row) => row.kind === kind)` → `.find((row) => row.kind !== kind)` in `app/src/screens/chat/CharterCard.tsx` |

These AC3 tests are regression guards: base already clears the old deadline and re-reads on a kind change, so they may pass before the fix. Their red-first evidence is the mutation, not base.

Each pin must turn red on its mutation. When two guards both block one outcome (defence in depth), the pin's mutation removes both, or the test is split so that each guard has its own red case.

## Subtask Structure

| # | Title | Acceptance Criteria Subset | Est. Files (modify/create) | Skills | Status |
|---|-------|---------------------------|---------------------------|--------|--------|
| 1 | Reset the tracker panel's read on a kind switch, red-first tests in both callers | all | 3–4 modify, 0 create | `skills/unit-testing/SKILL.md`, `skills/frontend-ui/SKILL.md` | LAUNCHABLE |

```yaml
# Subtask 1 — kind-switch reset for TrackerPanel + tests in both callers (LAUNCHABLE)
provides:
  - {kind: "file", path: "app/src/screens/chat/CharterCard.tsx"}
  - {kind: "symbol", path: "app/src/screens/chat/CharterCard.tsx", name: "TrackerPanel"}
  - {kind: "symbol", path: "app/src/screens/chat/CharterCard.tsx", name: "TRACKER_READ_DEADLINE_MS"}
  - {kind: "file", path: "app/src/screens/chat/CharterCard.test.tsx"}
  - {kind: "file", path: "app/src/screens/approvals/ApprovalsScreen.test.tsx"}
requires: []
lanes:
  - "app/src/screens/chat/CharterCard.tsx"
  - "app/src/screens/chat/CharterCard.test.tsx"
  - "app/src/screens/approvals/ApprovalsScreen.tsx"
  - "app/src/screens/approvals/ApprovalsScreen.test.tsx"
external_requires: []
```

### File Impact Map

| Action | Path (lines at base) | Confidence | Home / reason |
|--------|----------------------|------------|---------------|
| MODIFY | `app/src/screens/chat/CharterCard.tsx` (410) | HIGH | The single home of `useTrackerConnection` and `TrackerPanel`. The reset lives in the hook (under the 500-line threshold). |
| MODIFY | `app/src/screens/chat/CharterCard.test.tsx` (887) | HIGH | Append to it, because it is the single home of `TrackerPanel`'s tests: the item 23d `hangingConnectors`, `advance`, `answer` and `clickup()` helpers live here and the new tests reuse them, so a new file would copy them. No new helper module is needed. A `jira()` fixture is added beside `clickup()`. |
| MODIFY | `app/src/screens/approvals/ApprovalsScreen.test.tsx` (1465) | HIGH | Append to it, because it holds the approvals caller's charter-card integration tests (`describe("the charter card (phase 8 item 18d)"`) and its `held()` fixture. The new case is one `it` in that `describe`, and a new file would be outside the requirement's Touches. |
| MODIFY (optional) | `app/src/screens/approvals/ApprovalsScreen.tsx` (1127) | MEDIUM | Only if the worker adds caller keying on top of the hook reset (a one-attribute `key={trackerOpen}`). This adds no new responsibility, so it is not extracted. |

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
| Defence in depth hides a pin: a kind-tagged state plus the `live` flag both drop a stale answer, so removing one stays green | MEDIUM | `## Pin mutations` last paragraph: one red case per guard, or the mutation removes both |
| Fake timers leak between tests (the item 23d `describe` fakes only `setTimeout`/`clearTimeout` and unmounts on the fake clock) | MEDIUM | Put the new deadline and late-answer cases inside that `describe`, or copy its `beforeEach`/`afterEach` exactly |
| Optional caller keying remounts the panel and loses focus if it was inside the panel | LOW | The switch is pressed on a readiness line's Choose access, outside the panel, so nothing is lost. The required hook-level reset needs no remount. |
| A pending switch back to the first kind (ClickUp → Jira → ClickUp) shows the cached ClickUp state | LOW | Starting from loading on every switch is required (AC2), with no cache across kinds |
| `ApprovalsScreen.test.tsx` has no tracker fixture yet: no `GET /connectors` route in its charter-card tests, and the 18d `describe`'s `DISPLAY` has no readiness block (`flagged:` lines) | LOW | Build the display through `held({ display })`, adding a readiness block with a ClickUp and a Jira no-access line as `trackerDisplay` does in `CharterCard.test.tsx`. Route `GET /connectors` on that test's fake bridge the way `trackerKit` does, and keep the second read hung with a resolver list. |
| AC1's negative checks name the old kind (`charter-tracker-clickup-*`, "…the ClickUp connection"), which base never renders after a switch, so they would be green on unfixed code | MEDIUM | AC1 asserts on what is kind-independent: there are no checkboxes, no alert, no Retry and no old capability labels under the new kind. Pin mutation rows 1–3 target these checks. |

## Configuration
- **Workers:** 1
- **Mode:** single-agent
- **Estimated batches:** 1
- **Base Branch:** main

## Handoff
```
/supervisor job: .supervisor/jobs/pending/2026-11-30-the-tracker-panel-shows-only-the-chosen-trackers-row.md
```

## Plan Review: PASS (attempt 3/3)

| Severity | Section | Issue | Resolution |
|----------|---------|-------|------------|
| LOW | Pin mutations | Row 4's `if (!live) return;` appears twice in `CharterCard.tsx` (also in `useAllApprovals`); the target is the one inside `useTrackerConnection`, right after `clearTimeout(deadline);`. The AC2 late-answer test is also a regression guard (passes on base). | deferred (below the MEDIUM fix floor; no review attempt left) |


## Outcome
- **Status:** completed
- **Completed:** 2026-11-30T18:32:44Z
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/338
- **Branch:** feature/the-tracker-panel-shows-only-the-chosen-trackers-row
- **Files changed:** 3
- **Heal loop ran:** true
- **Heal decision:** PASS
- **Heal iterations:** 2
- **Red team advisory:** disabled
- **Until-mergeable dispatched:** false
- **Test guard:** armed
- **Summary:** useTrackerConnection now stores the connection tagged with the kind it was read for, and a render-phase reset turns any other kind's state to loading, so a ClickUp↔Jira switch never draws the previous tracker's row, alert or Retry under the new label, on any update lane, in both callers. Finding 1 (Key 2374a64f) reproduced on 7cd58f54 (7 AC1 tests red on base). Every pin row turned red on its mutation, verified by hand (run-pin-mutations.sh could not apply the rows: 7 unverified). Heal: round 1 MEDIUM (non-sync-lane window) fixed in a374af69; round 2 MEDIUM (round-trip untested) fixed in 61038032; round 3 PASS (1 LOW pre-existing midnight flake in WorkspacesSection.test.tsx dismissed). Typecheck, full app suite 3541 and check-docs green; CI required checks green.

## Not verified
- **tracker panel rendered in the running Electron app** — no local app runtime run; verified in jsdom tests only (subtask 1)
