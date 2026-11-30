# Supervisor Job: 23d — bound the charter card's tracker panel read with a deadline, a Retry and a log line

## Environment
- **Project:** ~/orca/workspaces/loomwright-studio/starfish-clone
- **CLAUDE.md:** ✓ Found (fresh)
- **Git:** clean (0 files), branch: main
- **GitHub CLI:** ✓ Authenticated
- **Blockers:** 0 | **Warnings:** 0
- **Source requirement:** .supervisor/requirements/phase-8-23/2026-11-16-224300-d-the-charter-cards-tracker-panel-hangs-on-first-open.md
- **Base commit:** 83e5de806e0b2ffaf5a9f6e86d3cc8a519501305

## Feasibility

| # | Check | Verdict | Detail |
|---|-------|---------|--------|
| 1 | Tech Stack Compatibility | GO | React + TypeScript renderer (`app/`), vitest + @testing-library/react already used by `CharterCard.test.tsx` |
| 2 | Dependency Availability | GO | No new dependency: `setTimeout`, vitest fake timers (`vi.useFakeTimers`, already used in `app/src/shell/frame.test.tsx`) and the existing `Button` component |
| 3 | Architecture Fit | GO | A renderer-only change inside `useTrackerConnection` / `TrackerPanel`; the kernel and the Electron main process are untouched |
| 4 | Scope vs Supervisor Capability | GO | 2 files, both in the requirement's Touches; single subtask |
| 5 | Hard Blockers | GO | None. The live reproduction is explicitly owed outside this item (no app window may be opened) |

**Overall Verdict:** GO

## Task
**Goal:** The charter card's tracker panel (Choose access) never waits forever on `GET /connectors`: past a deadline it shows its existing "Couldn't read the … connection" state with a Retry, still uses a late answer, and logs one line that the request did not settle.

**Problem Statement:**
The owner, approving a held crew charter in Chat, needs the Choose access panel to either load or say it couldn't, because on 2026-11-16 it sat on "Reading ClickUp's tools…" for over a minute with no way out but closing the panel.
Currently, `useTrackerConnection` (`app/src/screens/chat/CharterCard.tsx`) makes one `api.request` with no deadline and no retry, so a request promise that never settles keeps the panel in `loading` forever. The main-process path is already bounded (keychain token read `KEYCHAIN_READ_TIMEOUT_MS` = 10 s, then the fetch `REQUEST_TIMEOUT_MS` = 10 s, `app/electron/kernel-connection.ts`), so the observed hang is something the renderer cannot see today (an IPC promise that never settles, or an answer dropped by `live = false`).
Success looks like: a never-settling request leaves the panel in the error state with Retry after the deadline, Retry recovers, a late answer is still shown, and the renderer log names the unsettled `/connectors` call so the owed live reproduction can tell the two causes apart.

**Scope notes (from the requirement):**
- The live reproduction on a packaged build is owed and NOT part of this item; no app window is opened.
- The deadline must not hide the cause: AC4's log line is what keeps it visible.
- Deadline choice guidance (recorded so the implementer's "why" is grounded): the main side runs the keychain read (up to 10 s) and THEN the fetch (up to 10 s) sequentially in `createKernelConnection`'s `locate` → `send`, so a legitimately slow but bounded answer can take ~20 s. A deadline must exceed that worst case (e.g. 30 s), not only the 10 s request timeout; the implementer picks the value and records the reason in a comment beside the constant. The renderer must not import from `app/electron/` (node-only module); restate the numbers in the comment instead.

## Acceptance Criteria
- [ ] AC1. Given a `TrackerPanel` whose `api.request` for `GET /connectors` never settles, when fake timers advance past the deadline chosen in AC2, then a unit test in `app/src/screens/chat/CharterCard.test.tsx` asserts the panel shows the "Couldn't read the ClickUp connection" alert — and that same test fails on today's `main` (the panel still reads "Reading ClickUp's tools…"). Render `TrackerPanel` directly (it is exported) with a minimal `StudioBridge` stub so fake timers do not have to drive the whole Chat screen; restore real timers in the test's cleanup.
- [ ] AC2. Given the panel is open and `GET /connectors` has not answered, when the deadline (a named exported constant, longer than the main side's sequential worst case of keychain read 10 s + request 10 s, its reason recorded in a comment) passes, then the panel shows the existing "Couldn't read the … connection" state (`status: "error"`, no new status value); and given an answer arrives after the deadline while the panel is still open, then that answer is used (an ok answer replaces the error with the capability list). A late answer is dropped only once the panel unmounts or a newer read (Retry) has started.
- [ ] AC3. Given the panel shows the error state (a failed read or the deadline), when the owner activates Retry (a `Button` inside the error state, reachable by Tab after the error text, in the panel's existing DOM/focus order, operable by Enter/Space as a native button), then `GET /connectors` is requested again, the panel shows "Reading …'s tools…" again, and a successful answer replaces the error with the capability list. When Retry unmounts on activation, focus does not fall to `document.body` (the implementer moves it to a stable element in the panel, e.g. the loading status line with `tabIndex={-1}`, and a test asserts `document.activeElement !== document.body`).
- [ ] AC4. Given the deadline fires on a read that has not settled, then the renderer logs exactly one line (a `console.warn`, matching the renderer's existing `console.error` use in `app/src/commands/keyboard.ts`) that names `/connectors`, says the request did not settle, and gives the tracker kind and the deadline; a read that settles before the deadline logs nothing. A unit test spies on `console.warn` and asserts both.
- [ ] AC5. Given the change, when `cd app && npm run typecheck && npx vitest run src/screens/chat` and the full app unit suite (`cd app && npm test`) run, then all pass.

## Scope widening
- /connectors
- note: `/connectors` is an API route in a quoted code anchor (the Touched-file invariants' request shape), not a repo file; the plan touches only the two Touches files.
- accepted: LP-SCOPE 2026-11-30

## Touched-file invariants

> Grounded at base `83e5de806e0b2ffaf5a9f6e86d3cc8a519501305`. Every worker re-checks the entries for the files in its lanes before hand-back.

- **`app/src/screens/chat/CharterCard.tsx`** — keep: a failed or timed-out read is never shown as "not connected" (the hook's doc comment `never "not connected" on a failed read`); the error copy and role unchanged (`Couldn't read the {label} connection, so its access can't be chosen here.` inside `role="alert"`); the unmount guard idiom `let live = true;` / `if (!live) return;` still drops an answer after unmount; the `TrackerConnection` union keeps its three statuses (`{ readonly status: "loading" } | { readonly status: "error" }`) — the deadline maps to `error`, no new value; `data-testid="charter-tracker-panel"` and `data-kind={kind}` on the panel root; every kernel string through `printable`. reuse: the shared `Button` component (`import { Button } from "../../components/Button/Button";`) for Retry, with `variant="secondary" size="row"` like the panel's Connect; clear the deadline timer in the effect cleanup next to `live = false;`. mirror: the request shape `api.request<ConnectorsResponse>({ method: "GET", path: "/connectors" })` and the row lookup `.find((row) => row.kind === kind)`. pinned by: `app/src/screens/chat/CharterCard.test.tsx` — `Couldn't read the ClickUp connection`, `charter-tracker-panel`, `Read tickets`.
- **`app/src/screens/chat/CharterCard.test.tsx`** — keep: the shared cleanup `resetChat();` and `vi.restoreAllMocks();` in `afterEach` (a fake-timer test must also call `vi.useRealTimers()` so timers never leak into the Chat-screen tests that follow); the existing `item 21b` tests unchanged, in particular `a failed read of the connection says so and leaves Create working`. reuse: `ok` from `../../store/fake-bridge` for answers and the `clickup()` / `CAPABILITIES` fixtures for a successful row. pinned by: itself.

## Pin mutations

| Pin | Mutation (one line, applied to the code the pin protects) |
|-----|-------------------------------------------------------------|
| `app/src/screens/chat/CharterCard.test.tsx` — AC1: a never-settling `/connectors` read shows the "Couldn't read" alert after the deadline | delete the deadline `setTimeout(...)` call in `useTrackerConnection` in `app/src/screens/chat/CharterCard.tsx` (the panel stays on "Reading …") |
| `app/src/screens/chat/CharterCard.test.tsx` — AC2: a late ok answer after the deadline replaces the error with the capability list | in the deadline handler in `app/src/screens/chat/CharterCard.tsx`, add `live = false;` (late answers dropped) |
| `app/src/screens/chat/CharterCard.test.tsx` — AC3: Retry requests `GET /connectors` again and a success replaces the error | remove the retry counter from the `useEffect` dependency array in `useTrackerConnection` in `app/src/screens/chat/CharterCard.tsx` (no second request) |
| `app/src/screens/chat/CharterCard.test.tsx` — AC3: focus is not on `document.body` after Retry | delete the focus-move line run on Retry in `app/src/screens/chat/CharterCard.tsx` |
| `app/src/screens/chat/CharterCard.test.tsx` — AC4: exactly one `console.warn` naming `/connectors` when the deadline fires, none when the read settles in time | delete the `console.warn(` line in the deadline handler in `app/src/screens/chat/CharterCard.tsx` |

## Subtask Structure

| # | Title | Acceptance Criteria Subset | Est. Files (modify/create) | Skills | Status |
|---|-------|---------------------------|---------------------------|--------|--------|
| 1 | Deadline, Retry and log line for the tracker panel's `/connectors` read, with tests | all | 2 modify, 0 create | `skills/unit-testing/SKILL.md`, `skills/error-handling/SKILL.md`, `skills/frontend-ui/SKILL.md` | LAUNCHABLE |

### File Impact Map

| Group | Files to Modify (lines at base) | Files to Create | Confidence |
|-------|----------------|-----------------|------------|
| chat charter card | `app/src/screens/chat/CharterCard.tsx` (365) — deadline constant, timer, retry counter and Retry button live in `useTrackerConnection` / `TrackerPanel` (the hook's single home; under the 500-line threshold) | — | HIGH |
| chat charter card tests | `app/src/screens/chat/CharterCard.test.tsx` (721 — appended to its existing `item 21b` tracker `describe`: the requirement's Touches names this file and the tracker panel's tests already live there) | — | HIGH |

### Subtask Contracts

```yaml
# Subtask 1
provides:
  - {kind: "file", path: "app/src/screens/chat/CharterCard.tsx"}
  - {kind: "symbol", path: "app/src/screens/chat/CharterCard.tsx", name: "TrackerPanel"}
  - {kind: "symbol", path: "app/src/screens/chat/CharterCard.tsx", name: "useTrackerConnection"}
  - {kind: "file", path: "app/src/screens/chat/CharterCard.test.tsx"}
requires: []
lanes:
  - "app/src/screens/chat/CharterCard.tsx"
  - "app/src/screens/chat/CharterCard.test.tsx"
external_requires: []
```

## Parallelism Analysis

single-agent (no fan-out)

### Batch Plan
- **Recommended workers:** 1

## Skill References

| Subtask | Skills |
|---------|--------|
| 1 | `skills/unit-testing/SKILL.md`, `skills/error-handling/SKILL.md`, `skills/frontend-ui/SKILL.md` |

### Cited-line premise check

| ref | resolves | premise | deciding line | as of |
|-----|----------|---------|----------------|-------|
| `app/src/screens/chat/CharterCard.tsx:101` | yes | HOLDS | `function useTrackerConnection(api: StudioBridge, kind: McpConnectionKind): TrackerConnection {` | tip 4 minutes ago, fetched <1h |
| `app/electron/main.ts:74` | yes | HOLDS | `ipcMain.handle(CHANNELS.request, async (event, request: ApiRequest) => {` | tip 4 minutes ago, fetched <1h |
| `app/electron/kernel-connection.ts:265` | yes | HOLDS (moved to 282) | `signal: AbortSignal.timeout(deadlineMs),` | tip 4 minutes ago, fetched <1h |

## Risk Assessment

| Risk | Impact | Mitigation |
|------|--------|------------|
| Prior churn (postmortem ledger): both touched files took extra review rounds before (CharterCard.test.tsx 4 entries, CharterCard.tsx 2; classes self_heal_churn ×3, drain_churn ×1; no self_heal_miss) | MEDIUM | Keep the diff narrow to the hook and panel; run the full chat suite locally before hand-back; pin every new behaviour with the Pin mutations rows so self-heal does not loop on them |
| Fake timers leaking into the Chat-screen tests in the same file (they use real timers via `renderChat`) | MEDIUM | Render `TrackerPanel` directly with a stub bridge, use fake timers only in the new tests, and call `vi.useRealTimers()` in their cleanup |
| A deadline at or below the main side's ~20 s sequential worst case would show "Couldn't read" for a slow but healthy read | MEDIUM | Constant above 20 s (e.g. 30 s) with the reason in a comment; AC2's late-answer rule means a slow answer still lands |
| The deadline masks the real cause of the 2026-11-16 hang | LOW | AC4's log line names the unsettled `/connectors` call; the live reproduction stays owed in the requirement |
| Retry unmounting with focus in it drops focus to `document.body` | LOW | AC3 requires and tests a focus target in the panel |

## Configuration
- **Workers:** 1
- **Mode:** single-agent
- **Estimated batches:** 1
- **Base Branch:** main

## Handoff
```
/supervisor job: .supervisor/jobs/pending/2026-11-30-charter-tracker-panel-deadline-retry.md
```


## Outcome
- **Status:** completed
- **Completed:** 2026-11-30T17:37:21Z
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/337
- **Branch:** feature/charter-tracker-panel-deadline-retry
- **Files changed:** 2
- **Heal loop ran:** true
- **Heal decision:** PASS
- **Heal iterations:** 0
- **Red team advisory:** disabled
- **Until-mergeable dispatched:** false
- **Test guard:** armed
- **Summary:** useTrackerConnection now bounds GET /connectors with the exported 30 s TRACKER_READ_DEADLINE_MS. Past it the panel shows the existing "Couldn't read" state with Retry and logs one console.warn; a late answer still lands. Retry moves focus to the panel root. 7 fake-timer tests; typecheck, chat suite 315/315 and app suite 3525/3525 pass. Phase 4.5 review PASSed first round, with 2 findings dismissed below the fix floor: a LOW missing focus style, and a MEDIUM pre-existing stale row when switching tracker kind.

## Not verified
- **Choose access panel in the running app (packaged build)** — no app window may be opened; the live reproduction of the 2026-11-16 hang is owed outside this item (subtask 1)
- **visible focus ring on the panel root after a keyboard Retry** — no local runtime renders it (jsdom); .charter-wsq has no :focus rule so the browser default applies (subtask 1)
