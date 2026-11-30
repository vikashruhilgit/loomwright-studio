# Supervisor Job: Scheduled work asks, then pauses, when the owner has been away a long time (D51)

## Environment
- **Project:** ~/orca/workspaces/loomwright-studio/starfish-clone
- **CLAUDE.md:** ✓ Found (fresh)
- **Git:** clean (0 files), branch: main
- **GitHub CLI:** ✓ Authenticated
- **Blockers:** 0 | **Warnings:** 0
- **Source requirement:** .supervisor/requirements/domain-2026-12-01/2026-12-01-100000-scheduled-work-asks-then-pauses-when-the-owner-is-away.md
- **Base commit:** bbc481eb79eadccb5970efda1282045ef4868209

## Feasibility

| # | Check | Verdict | Detail |
|---|-------|---------|--------|
| 1 | Tech Stack Compatibility | GO | Strict TypeScript kernel (vitest) and the React app; no new dependency. |
| 2 | Dependency Availability | GO | Reuses the existing pause (`kernel/src/console/pause.ts`), notifier (`recordNotification`, `kernel/src/notifications/record.ts`), due-work seam (`ConsolePart.dueWork`) and owner-file pattern (`config/auth.json`, `kernel/src/auth/choice.ts`). |
| 3 | Architecture Fit | GO | A console part with a due-work function and owner routes fits the feature-contribution seam; the kernel owns timer and state (invariant 2). |
| 4 | Scope vs Supervisor Capability | CAUTION | ~24 files across kernel, app and docs: over the `context-bound` bound (> 12 files), so two subtasks, one PR. |
| 5 | Hard Blockers | CAUTION | The plan needs files outside the requirement's Touches (the rail in `kernel/src/sessions/policy.ts`, the new `kernel/src/console/away.ts`, tests, the audit sentence table, `docs/architecture/approvals.md`, `docs/OPEN_QUESTIONS.md`) — asked once at Phase 6 (`LP-SCOPE`). |

**Overall Verdict:** CAUTION

## Task
**Goal:** Add an owner-set, off-by-default "away" setting: when the owner has not been seen for N days the kernel posts one ask through the existing notifier, and if no owner action arrives within H hours it engages the existing Pause all (marked as from the away setting); only the owner's existing unpause/resume releases it.

**Problem Statement:**
The owner (Studio runs on their API key, D42) needs scheduled work to stop spending when they are away for a long time, because every scheduled fire is real spend (invariant 9).
Currently nothing notices the owner's absence: schedules keep firing until a budget or the cap stops them, and Pause all (`POST /pause`) is manual only. This causes unattended spend.
Success looks like: with the setting off nothing changes; with it on, one ask, then (with no answer) the existing `pause_engaged` with an away origin, durable across restarts, released only by the owner.

## Design decisions
- decision: where the away mechanism lives (T2: a new kernel module)
  chosen: a new console part `kernel/src/console/away.ts` (`awayPart`: the `GET /away` / `PUT /away` / `POST /away/off` / `POST /away/keep` routes, the `studio away` subcommand (`set <days> <hours>`, `off`, `keep`, bare = show), and one `dueWork` function), added to `CONSOLE_PARTS` in `kernel/src/console/index.ts`; it calls `engagePause` from `./pause.js` and never re-implements pause state
  rejected: growing `pause.ts` (167 lines) with the setting, seen file, ask and timer — a separate concern (owner presence) the pause part's header scopes out ("no tool, handler or due work can pause or release"); a new feature contribution outside `console` — the pause it drives is a console part and the merge order already runs console due work each tick
  evidence: `kernel/src/console/types.ts` `readonly dueWork?: readonly DueWorkFn[];`; `kernel/src/console/index.ts` `export const CONSOLE_PARTS`; `kernel/src/console/pause.ts` `export function engagePause(store: Store, at: string, via: PauseVia): void`
  revisit when: a second presence-driven policy (beyond the pause) is asked for
  status: confirmed
- decision: how "seen" (owner presence) is recorded (T4: a cross-cutting mechanism over every owner route)
  chosen: the API server marks the owner seen after any bearer-authenticated, non-`GET`/`HEAD` request (built-in or contributed route) that answers 2xx, by calling `markOwnerSeen` from `away.ts`, which writes `<dataDir>/config/away-seen.json` (`{"seen_at": "<iso>"}`, atomic write) only while the away setting is on; the setting itself is `<dataDir>/config/away.json` (`{"after_days": N, "wait_hours": H}`), and a set marks seen in the same handler. Both files sit under `config/`, which the rail already protects from every session (`PROTECTED_DATA_DIRS`), and are inspectable (invariant 8)
  rejected: deriving seen from existing events (owner actions are not recorded uniformly: `pause_engaged` is actor `kernel`, others actor `api`, `/ask` and approval decisions differ — a closed kind list would silently miss new owner routes); a new SQLite table (needs a migration and is not inspectable); counting `GET /status` polling or the app being open (excluded by the requirement and D11)
  evidence: `kernel/src/sessions/policy.ts` `export const PROTECTED_DATA_DIRS: readonly string[] = ["config", "app"];`; `kernel/src/auth/choice.ts` `export const AUTH_CHOICE_FILE = join("config", "auth.json");`; `kernel/src/api/server.ts` `if (!isAuthorized(req, expected))`
  revisit when: a non-owner client ever holds the API bearer (see Risk: an agent's `studio <verb>` POST)
  status: confirmed

## Acceptance Criteria
- [ ] AC1. Given a fresh data dir and an upgraded one with no `config/away.json`, when the kernel clock is advanced past any threshold and due work ticks, then no `away_ask_posted` event, no notification and no `pause_engaged` is written (test advances the clock).
- [ ] AC2. Given the owner, when they set (`PUT /away {after_days, wait_hours}`) or clear (`POST /away/off`) the setting from Settings or from `studio away set <days> <hours>` / `studio away off` (both through the same owner bearer route), then the value is written to `config/away.json`, survives a kernel restart, and shows in `GET /away` and `GET /status` (`away`); and given 0, a negative or a non-integer value, then the route answers `400` with a reason and nothing is stored.
- [ ] AC3. Given an agent session, then no kernel tool reads or writes the setting (the away part's `tools` is empty and the merged catalogue has no away tool); a session's `studio away …` (any form, bare or by path) is denied by the rail `away_setting_blocked`, a Bash command or file tool naming `config/away*.json` is denied `protected_kernel_path` (the `approval_decision_blocked`-style tests); and an agent's own activity (tool calls, sessions, delegations, `kernel_notify`) never changes `away-seen.json`. Pinned by tests. A documented limit, not a pinned test: a raw `curl` to `/away` needs the API bearer token, which lives in the Keychain, so the rail has no command word to deny; the existing wa-f limit in `docs/OPEN_QUESTIONS.md` applies unchanged, and D51 records this as a deviation from the requirement's "denied by the rail" for raw `curl`.
- [ ] AC4. Given the setting on, when an owner `POST` (e.g. `POST /pause`, an approval decision, a `POST /ask` chat message) answers 2xx, then `seen_at` moves to that request's time; and when `GET /status` is polled or an agent session runs, it does not.
- [ ] AC5. Given the threshold reached, when due work ticks, then exactly one notification (source `kernel:away`, via `recordNotification`, so the existing at-most-once delivery applies and it carries the existing deep link `loomwright-studio://notifications/<id>`, which Subtask 2 maps to Settings: `app/src/screens/menubar/links.ts` gains `kernel:away` → `{ kind: "open", hash: "#/settings" }`, safe because agents can post only `agent:<name>` sources) and one `away_ask_posted` event (`{seen_at, pause_at}`) are recorded; the notification's body states the `pause_at` time and that any owner action, or "Keep running" (`POST /away/keep`, `studio away keep`), keeps scheduled work running; further ticks during the wait record nothing more; an owner action during the wait (including `POST /away/keep`) moves `seen_at`, so no pause lands and a new away period starts. Tests assert the body names `pause_at` and the deep link prefix.
- [ ] AC6. Given the wait ended with no owner action, when due work ticks, then the kernel appends the existing `pause_engaged` (payload `{by: "away", via: "away", seen_at, ask_id}`) and nothing else new; `kernel/test/console-pause.test.ts` passes unchanged (its trigger, admission and running-session tests and its `pauseState` toEqual pins: `PauseState` keeps exactly `{paused, since}`, and the origin is read by a separate `pauseOrigin(store)`); `kernel/test/api.test.ts`'s whole-body `GET /status` pin passes unchanged (`pause_origin` is present only while paused and `away` only while the setting is on); no away code path calls `stopSession`, `stopAll` or `loop.stop()` (a scan test); no new pause state, flag or table (`pauseState` still reads only `pause_engaged`/`pause_released`).
- [ ] AC7. Given an away pause, when the owner acts (any owner POST other than unpause/resume), then the kernel stays paused; only `POST /unpause` / `POST /resume` (and the app and CLI calling them) release it, exactly as today.
- [ ] AC8. Given the same data dir, when the kernel restarts (a) during the wait, then the ask is not re-sent and the pause lands once the stated `pause_at` has passed; and (b) after the pause, then it is still paused (with origin `away`).
- [ ] AC9. Given the app, then Settings shows an "Away" control, off by default, with the two whole-number fields (days ≥ 1, hours ≥ 1; a suggested value may prefill but only Save stores it) and, while an ask is pending, its pause time and a "Keep running" button (`POST /away/keep`); clicking the `kernel:away` notification opens `#/settings` (every other `kernel:<reason>` still stays where it is); the menu bar and status show an away pause as a pause with its origin and the existing release; unit tests cover off, on, invalid input and the away-paused state; nothing says or looks like "Claude Code".
- [ ] AC10. Given the docs, then `docs/architecture/pause.md` gains an "Away" section (setting, seen, ask, trip, release, honest limits: an agent's own `studio <verb>` POST through a `studio` Bash prefix counts as seen, because the CLI reads the Keychain token itself (the wa-f limit); the pause lands on the first tick at or after `pause_at`, not to the second) and `docs/DECISIONS.md` gains D51 recording the owner decision (what, why, rejected: a kernel default threshold, an automatic resume on return, a new pause mechanism, agent-settable thresholds) and the seen mechanism's deviation from the requirement's "derived from owner actions it already records" (a `config/away-seen.json` marker, because owner actions are not recorded uniformly) and the raw-`curl` deviation (a documented Keychain-token limit, not a rail deny); `docs/architecture/approvals.md`'s rail list names `away_setting_blocked`; `docs/OPEN_QUESTIONS.md` records the owed live check (owner sets a short threshold, stays away, sees the ask, then the pause, then releases it).
- [ ] AC11. Given the change, when `cd kernel && npm ci && npm test` and `npx tsc --noEmit`, and `cd app && npm run typecheck` and the app unit suite run, then all pass.

## Scope widening
- /away
- app/src/api/contract.test.ts
- app/src/screens/budget/audit-sentences.ts
- docs/OPEN_QUESTIONS.md
- docs/architecture/approvals.md
- kernel/src/console/away.ts
- kernel/src/sessions/policy.ts
- kernel/test/console-away.test.ts
- accepted: LP-SCOPE 2026-12-01
- owner condition (LP-SCOPE note, 2026-12-01): on `kernel/src/sessions/policy.ts` (the safety rail), the change may only ADD a block so that no agent session can run `studio away` or change the threshold. It must not widen any grant, and a test must pin both the new deny and that the existing rail decisions are unchanged.

## Touched-file invariants

> Grounded at base `bbc481eb79eadccb5970efda1282045ef4868209`. Every worker re-checks the entries for the files in its lanes before hand-back.

- **`kernel/src/console/pause.ts`** — keep: the state is derived from the events log only (`export function pauseState(store: Store): PauseState`), never held in memory; every `POST /pause` appends (`Pausing a paused kernel appends again: every call is audited`); value imports stay `./types.js` and `../loop/internal.js` only (`kernel/test/feature-seams.test.ts` pins the registry's module graph). Change: `engagePause` takes the away origin (payload `by: "away"`) without changing the owner path's `{ by: "owner", via }` payload; `PauseState` stays exactly `{paused, since}` (`console-pause.test.ts` pins it with toEqual) and a new `pauseOrigin(store)` reads `by` from the `pause_engaged` that began the pause. pinned by: `kernel/test/console-pause.test.ts` (`expect(kinds).toEqual(["pause_engaged", "kill_switch_engaged", "kill_switch_released", "pause_released"]);`), which must pass unchanged.
- **`kernel/src/console/index.ts`** — keep: `export const CONSOLE_PARTS` order is merge order; imports only types, the feature seam and its own parts (`never the Agent SDK, the session manager or \`kernel.ts\``); update the header's part list. pinned by: `kernel/test/feature-seams.test.ts` (`expectShippedDueWork`) and `kernel/test/console-foundation.test.ts` (`expect(CONSOLE_PARTS).toEqual([eventsPart, outputPart, controlPart, pausePart, threadsPart, workspacesPart]);`, `expect(merged.dueWork.filter((d) => d.owner === "console")).toEqual([]);`), which Subtask 1 extends.
- **`kernel/test/console-foundation.test.ts`** — keep: every literal pin of the console contribution (part list and names, console routes, subcommands `["sessions", "pause", "unpause"]`, console due work, `expect(Object.keys(consoleContribution)).toEqual(["name", "routes", "subcommands"]);` which gains `"dueWork"`, and `expect(mergeConsoleParts(CONSOLE_PARTS)).toEqual({` whose `dueWork: []` gains the away function); retitle the two tests whose titles say "no tools, handlers or due work" and "merges one part per sub-file, in order: events, output, control, pause, threads, workspaces"; extend each literally with `awayPart`, its routes, `away` and its one due-work function, never loosen a toEqual into a contains.
- **`app/src/api/contract.test.ts`** — keep: `it("holds a PUT only on the memory write and the two Settings auth writes (D42)"` — extend its list with `PUT /away d51` and rename the test to say so.
- **`kernel/test/console-contract.test.ts`** — keep: `describe("the app contract's routes (app/src/api/contract.ts, read as text)"` reads contract.ts as text, never imports it; extend its literal route list with the `d51` routes.
- **`kernel/test/api.test.ts`** (not modified) — keep: its whole-body `GET /status` toEqual (`paused: false, auth: [...]`) holds because `pause_origin` and `away` are omitted when not paused / setting off.
- **`kernel/src/api/server.ts`** — keep: every request authenticated before routing (`if (!isAuthorized(req, expected))`); POST changes run on the one queue (`const serialized = <T>(fn: () => Promise<T>): Promise<T> =>`); a failed contributed route answers 500 and records `route_failed`. reuse: `isPaused, releasePause` from `../console/pause.js`; `/resume` keeps releasing a pause of any origin. mirror: `StatusBody` in `app/src/api/contract.ts` (`readonly paused?: boolean;`) — new `pause_origin` / `away` fields added on both sides. The seen hook must never throw into the answer (fail safe, like `recordRouteFailure`).
- **`kernel/src/cli/index.ts`** — keep: `paused: YES, no trigger fires and no session starts or resumes (studio unpause or studio resume releases it)` and `paused: no`; a daemon that sends no field prints no line. Add the origin to the YES line only when `pause_origin` is `away`.
- **`kernel/src/sessions/policy.ts`** — keep: the fixed rail order and the existing block (`if (decidesApproval(words)) return { kind: "deny", reason: "approval_decision_blocked" };`); reuse: `wordCouldBe`/`braceExpand` as `decidesApproval` does (`function decidesApproval(words: readonly string[]): boolean`); extend: `RailDenyReason` (`export type RailDenyReason = "protected_kernel_path" | "merge_blocked" | "approval_decision_blocked" | "bash_shell_metacharacter" | "bash_command_too_large";`) and the `DenyReason` union (`  | "approval_decision_blocked"`) and the `classifyToolCall` doc list (`2b. \`approval_decision_blocked\` (wa-f)`). pinned by: `kernel/test/sessions-policy.test.ts` (`denied approval_decision_blocked by the rail`).
- **`app/src/api/contract.ts`** — keep: one `CONTRACT_ROUTES` entry per line (`export const CONTRACT_ROUTES: readonly ContractRoute[] = Object.freeze([`), origins `[a-z0-9-]+`; new routes take origin `d51`. pinned by: `kernel/test/console-contract.test.ts` (`const ENTRY_LINE = /^\{ method: "([A-Z]+)", path: "([^"]+)", origin: "([a-z0-9-]+)" \},$/;`), whose literal route list is extended.
- **`app/src/screens/budget/audit-sentences.ts`** — keep: every kind the kernel writes has a sentence, read defensively (`pause_engaged: (p) => {`); pinned by: `app/src/screens/budget/audit-sentences.test.ts` (`a kind the kernel starts writing without an entry here fails`).
- **`app/src/screens/menubar/state.ts`** — keep: the closed `MenubarState` (`export type MenubarState = "idle" | "working" | "waiting" | "cap" | "paused" | "killed";`); an away pause is still `paused` (no new state), its origin shown in text. pinned by: `app/src/screens/menubar/state.test.ts` (`describe("menubarState", () => {`) and `app/src/screens/menubar/menubar.test.tsx`, which must keep passing.
- **`app/src/screens/menubar/MenubarHost.tsx`** — keep: the paused reading from status (`const paused = status.paused === true;`); add the origin from `pause_origin` only, never infer it.
- **`app/src/screens/menubar/MenubarPanel.tsx`** — keep: its exported helpers (`export function recentItem(row: NotificationRow, now: number): ListDataItem {`) and the existing release action; an away pause shows the same release.
- **`app/src/screens/menubar/state.test.ts`** — keep: the existing `describe("menubarState", () => {` cases unchanged; add away-paused cases.
- **`app/src/screens/menubar/links.ts`** — keep: the closed source mapping (`if (source.startsWith(KERNEL_PREFIX) && source.length > KERNEL_PREFIX.length) return STAY;`) for every other `kernel:<reason>`; add exactly one `kernel:away` → `{ kind: "open", hash: "#/settings" }` arm before it and update the header list (`any other \`kernel:<reason>\` -> the app opens where it is, no toast.`). pinned by: `app/src/screens/menubar/menubar.test.tsx` (`expect(linkTarget(answer({ notification: { source: "kernel:service", title: "x" } }))).toEqual({ kind: "stay" });`), which must keep passing unchanged; the new arm's test goes in a new `app/src/screens/menubar/away-link.test.ts`.
- **`app/src/screens/settings/SettingsScreen.tsx`** — keep: the section order (`<ThreadsSection api={api} offline={offline} />`, `<WorkspacesSection api={api} offline={offline} />`); the new `AwaySection` is added after Workspaces and takes the same `api`/`offline` props.
- **`app/src/screens/settings/useSettings.ts`** — keep: `export function useSettingsRead(api: StudioBridge)` reads `GET /settings` unchanged; the away read (`GET /away`) is a separate hook, so the settings read shape does not change.

## Closed enumerations touched

> Sibling grep at base `bbc481eb`: `grep -rnF 'approval_decision_blocked' --exclude-dir=node_modules --exclude-dir=.supervisor .` → 9 hits in 7 files (src/docs) plus 2 test files.

- **`away_setting_blocked`** (sibling: `approval_decision_blocked`) — must be named in:
  - `kernel/src/sessions/policy.ts` — `RailDenyReason` and the `DenyReason` union (`| "approval_decision_blocked"`), and the `classifyToolCall` doc list — extend.
  - `docs/architecture/approvals.md` — the rail list (`**The approval decision block, right after it`) — extend.
  - `docs/OPEN_QUESTIONS.md`, `docs/evidence/wa-f-memory-proposals.md`, `docs/architecture/brain.md`, `kernel/src/brain/memory-propose.ts` — no change: they describe the approval block only, not a closed list of reasons.
  - `kernel/test/sessions-policy.test.ts`, `kernel/test/brain-memory-propose.test.ts` — no change: approval-specific pins; the new block's pins go in `kernel/test/console-away.test.ts`.

> Sibling grep at base `bbc481eb`: `grep -rnF '"pause_engaged"' --exclude-dir=node_modules --exclude-dir=.supervisor .` → 5 hits in 5 files.

- **`away_ask_posted`, `away_setting_changed`** (new event kinds; sibling: `pause_engaged`) — must be named in:
  - `app/src/screens/budget/audit-sentences.ts` — `AUDIT_SENTENCES` (`pause_engaged: (p) => {`) — extend (and the `pause_engaged` sentence reads `by: "away"`).
  - `app/src/screens/budget/audit-sentences.test.ts` — an example list (`for (const kind of ["session_status", "task_created", "kill_switch_engaged", "pause_engaged"`) — no change: not a closed list; coverage is scanned from `kernel/src`.
  - `kernel/test/console-pause.test.ts`, `docs/evidence/phase-5-exit-live-2026-10-25.json`, `kernel/src/console/pause.ts` — no change: a pin of one sequence, a frozen evidence record, and the constant's own home.
- **`awayPart` and its routes/subcommand/due work** (sibling: `workspacesPart`) — must be named in:
  - `kernel/test/console-foundation.test.ts` — the part list, part names, console route list, subcommand list `["sessions", "pause", "unpause"]` and console due work `toEqual([])` — extend.
  - `kernel/src/console/index.ts` — `CONSOLE_PARTS` and the header — extend.
- **`PUT /away d51`** (sibling: `PUT /settings/api-key d42`) — must be named in:
  - `app/src/api/contract.test.ts` — the PUT list (`"PUT /settings/api-key d42"`) — extend.
  - `kernel/test/console-contract.test.ts` — the literal `CONTRACT_ROUTES` list — extend (with `GET /away`, `POST /away/off`, `POST /away/keep` too).
- **`kernel:away`** notification source (sibling: `kernel:approval`; `grep -rnF 'kernel:approval' app/src kernel/src`) — must be named in:
  - `app/src/screens/menubar/links.ts` — the source → route mapping (`- any other \`kernel:<reason>\` -> the app opens where it is, no toast.`) — extend.
  - `kernel/src/console/away.ts` — the writer — new.
  - `app/src/screens/menubar/kernel-mirror.test.ts` — no change: it pins that agents post only `agent:` sources, which still holds.
- **`PauseVia`** gains `"away"` (`export type PauseVia = "cli" | "api";`) — named in `kernel/src/console/pause.ts` and `kernel/src/api/server.ts` (`const resume = (via: PauseVia)`) — extend the type only; `viaOf` (request body) never yields `away`.

## Pin mutations

| Pin | Mutation (one line, applied to the code the pin protects) |
|-----|-------------------------------------------------------------|
| `kernel/test/console-away.test.ts` — AC1 setting absent: no ask, no pause | in `kernel/src/console/away.ts`, delete the early return taken when `config/away.json` is absent |
| `kernel/test/console-away.test.ts` — AC3 rail denies `studio away …` | delete the `away_setting_blocked` deny line in `kernel/src/sessions/policy.ts` |
| `kernel/test/console-away.test.ts` — AC4 owner POST moves seen | delete the `markOwnerSeen(` call in `kernel/src/api/server.ts` |
| `kernel/test/console-away.test.ts` — AC4 `GET /status` does not move seen | in `kernel/src/api/server.ts`, flip the seen hook's method check so `GET` counts |
| `kernel/test/console-away.test.ts` — AC5 one ask per period | in `kernel/src/console/away.ts`, delete the check for an existing `away_ask_posted` with the same `seen_at` |
| `kernel/test/console-away.test.ts` — AC6 origin `away` | in `kernel/src/console/away.ts`, flip `by: "away"` → `by: "owner"` in the pause payload |
| `kernel/test/console-away.test.ts` — AC7 no auto resume | in `kernel/src/console/away.ts`, add a `releasePause(` when seen moves after an away pause (must turn red) |
| `kernel/test/console-foundation.test.ts` — `CONSOLE_PARTS` toEqual | delete `awayPart` from `CONSOLE_PARTS` in `kernel/src/console/index.ts` |
| `app/src/api/contract.test.ts` — the PUT list | delete `{ method: "PUT", path: "/away", origin: "d51" },` in `app/src/api/contract.ts` |
| `kernel/test/console-away.test.ts` — AC5 body states `pause_at` | in `kernel/src/console/away.ts`, drop `pause_at` from the notification body |
| `kernel/test/console-contract.test.ts` — `CONTRACT_ROUTES` literal list | delete `{ method: "PUT", path: "/away", origin: "d51" },` in `app/src/api/contract.ts` |
| `app/src/screens/budget/audit-sentences.test.ts` — scanned kind coverage | delete `away_ask_posted:` entry in `app/src/screens/budget/audit-sentences.ts` |
| `kernel/test/console-away.test.ts` — AC2 `400` on 0, negative, non-integer | in `kernel/src/console/away.ts`, delete the `Number.isInteger` / `>= 1` check on `after_days` and `wait_hours` |
| `kernel/test/console-away.test.ts` — AC3 `config/away*.json` denied `protected_kernel_path` | flip `["config", "app"]` → `["app"]` in `PROTECTED_DATA_DIRS` in `kernel/src/sessions/policy.ts` |
| `kernel/test/console-away.test.ts` — AC3 away part has no tools | in `kernel/src/console/away.ts`, give `awayPart` one tool (must turn red) |
| `kernel/test/console-away.test.ts` — AC6 scan: no `stopSession`/`stopAll`/`loop.stop()` | add a `stopAll(` call to `kernel/src/console/away.ts` (must turn red) |
| `kernel/test/console-away.test.ts` — AC8(a) restart during wait: no second ask, pause lands after `pause_at` | in `kernel/src/console/away.ts`, delete the `now >= pause_at` comparison |
| `kernel/test/console-away.test.ts` — AC8(b) restart after pause: still paused | in `kernel/src/console/away.ts`, call `releasePause(` on the first tick after start (must turn red) |
| `app/src/screens/settings/AwaySection.test.tsx` — invalid input refused | in `app/src/screens/settings/AwaySection.tsx`, delete the whole-number ≥ 1 validation before Save |
| `app/src/screens/menubar/state.test.ts` — away-paused shows its origin | in `app/src/screens/menubar/MenubarHost.tsx`, drop the `pause_origin` read |
| `app/src/screens/menubar/away-link.test.ts` — `kernel:away` opens `#/settings` | delete the `kernel:away` arm in `app/src/screens/menubar/links.ts` |
| `app/src/screens/settings/AwaySection.test.tsx` — off by default | in `app/src/screens/settings/AwaySection.tsx`, render the control as on when the read is `null` |

## Subtask Structure

| # | Title | Acceptance Criteria Subset | Est. Files (modify/create) | Skills | Status |
|---|-------|---------------------------|---------------------------|--------|--------|
| 1 | Kernel away mechanism, rail block, CLI, contract and docs | AC1–AC8, AC10, AC11 (kernel half, plus `app/src/api/contract.test.ts`) | 13 modify, 2 create | `skills/unit-testing/SKILL.md`, `skills/error-handling/SKILL.md` | LAUNCHABLE |
| 2 | App: Settings away control, away notification link, menu bar origin, audit sentences | AC5 (link half), AC9, AC11 (app half) | 8 modify, 3 create | `skills/frontend-ui/SKILL.md`, `skills/unit-testing/SKILL.md` | BLOCKED (by #1) |

### File Impact Map

| Group | Files to Modify (lines at base) | Files to Create | Confidence |
|-------|----------------|-----------------|------------|
| kernel console | `kernel/src/console/pause.ts` (167), `kernel/src/console/index.ts` (125) | `kernel/src/console/away.ts` (home of the setting files, seen marker, ask and trip due work, `GET/PUT /away`, `POST /away/off`, `studio away`) | HIGH |
| kernel api/cli | `kernel/src/api/server.ts` (938 — appended: one `markOwnerSeen` call in the request handler and the `/status` fields; the logic lives in `away.ts`), `kernel/src/cli/index.ts` (741 — appended: the status printer is the single home of the `paused:` line) | — | HIGH |
| kernel rail | `kernel/src/sessions/policy.ts` (1777 — appended: the single fixed rail authority; one predicate beside `decidesApproval`) | — | HIGH |
| contract | `app/src/api/contract.ts` (2302 — appended: the single app/kernel contract), `kernel/test/console-contract.test.ts` (423), `app/src/api/contract.test.ts` (29) | — | HIGH |
| console pins | `kernel/test/console-foundation.test.ts` (279) | — | HIGH |
| kernel tests | — | `kernel/test/console-away.test.ts` (new tests for AC1–AC8 go here, not into the 674-line `console-pause.test.ts` or the 1626-line `sessions-policy.test.ts`) | HIGH |
| docs | `docs/architecture/pause.md` (70), `docs/DECISIONS.md` (56), `docs/architecture/approvals.md` (332), `docs/OPEN_QUESTIONS.md` (329) | — | HIGH |
| app settings | `app/src/screens/settings/SettingsScreen.tsx` (324), `app/src/screens/settings/useSettings.ts` (132) | `app/src/screens/settings/AwaySection.tsx` (the away control), `app/src/screens/settings/AwaySection.test.tsx` (its tests, not the 732-line `SettingsScreen.test.tsx`) | MEDIUM |
| app menubar | `app/src/screens/menubar/state.ts` (152), `app/src/screens/menubar/MenubarPanel.tsx` (457), `app/src/screens/menubar/MenubarHost.tsx` (443), `app/src/screens/menubar/state.test.ts` (157), `app/src/screens/menubar/links.ts` (80) | `app/src/screens/menubar/away-link.test.ts` (the `kernel:away` link test, not the 1289-line `menubar.test.tsx`) | MEDIUM |
| app audit | `app/src/screens/budget/audit-sentences.ts` (551 — appended: the single sentence table the coverage test scans) | — | HIGH |

### Subtask Contracts

```yaml
# Subtask 1
provides:
  - {kind: "file", path: "kernel/src/console/away.ts"}
  - {kind: "symbol", path: "kernel/src/console/away.ts", name: "awayPart"}
  - {kind: "symbol", path: "kernel/src/console/away.ts", name: "markOwnerSeen"}
  - {kind: "symbol", path: "kernel/src/console/index.ts", name: "awayPart"}
  - {kind: "symbol", path: "kernel/src/sessions/policy.ts", name: "away_setting_blocked"}
  - {kind: "symbol", path: "app/src/api/contract.ts", name: "AwaySetting"}
  - {kind: "symbol", path: "app/src/api/contract.ts", name: "pause_origin"}
  - {kind: "file", path: "kernel/test/console-away.test.ts"}
  - {kind: "symbol", path: "docs/DECISIONS.md", name: "D51"}
  - {kind: "symbol", path: "docs/architecture/pause.md", name: "## Away"}
requires: []
lanes:
  - "kernel/src/console/away.ts"
  - "kernel/src/console/pause.ts"
  - "kernel/src/console/index.ts"
  - "kernel/src/api/server.ts"
  - "kernel/src/cli/index.ts"
  - "kernel/src/sessions/policy.ts"
  - "app/src/api/contract.ts"
  - "kernel/test/console-away.test.ts"
  - "kernel/test/console-contract.test.ts"
  - "kernel/test/console-foundation.test.ts"
  - "app/src/api/contract.test.ts"
  - "docs/architecture/pause.md"
  - "docs/DECISIONS.md"
  - "docs/architecture/approvals.md"
  - "docs/OPEN_QUESTIONS.md"
external_requires: []

# Subtask 2
provides:
  - {kind: "file", path: "app/src/screens/settings/AwaySection.tsx"}
  - {kind: "symbol", path: "app/src/screens/settings/AwaySection.tsx", name: "AwaySection"}
  - {kind: "file", path: "app/src/screens/settings/AwaySection.test.tsx"}
  - {kind: "symbol", path: "app/src/screens/budget/audit-sentences.ts", name: "away_ask_posted"}
  - {kind: "symbol", path: "app/src/screens/menubar/links.ts", name: "kernel:away"}
  - {kind: "file", path: "app/src/screens/menubar/away-link.test.ts"}
requires:
  - {from: "1", kind: "symbol", path: "app/src/api/contract.ts", name: "AwaySetting"}
  - {from: "1", kind: "symbol", path: "app/src/api/contract.ts", name: "pause_origin"}
lanes:
  - "app/src/screens/settings/AwaySection.tsx"
  - "app/src/screens/settings/AwaySection.test.tsx"
  - "app/src/screens/settings/SettingsScreen.tsx"
  - "app/src/screens/settings/useSettings.ts"
  - "app/src/screens/menubar/state.ts"
  - "app/src/screens/menubar/MenubarPanel.tsx"
  - "app/src/screens/menubar/MenubarHost.tsx"
  - "app/src/screens/menubar/state.test.ts"
  - "app/src/screens/menubar/links.ts"
  - "app/src/screens/menubar/away-link.test.ts"
  - "app/src/screens/budget/audit-sentences.ts"
external_requires: []
```

## Parallelism Analysis

### Dependency Graph
```
Subtask 2 ──→ Subtask 1   (2 requires the contract types 1 adds)
```

### File Overlap Matrix

| Group A | Group B | Overlapping Files | Serialize? |
|---------|---------|-------------------|------------|
| Subtask 1 | Subtask 2 | none (Subtask 2 reads `app/src/api/contract.ts`, never edits it) | YES (dependency) |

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
| Feasibility (Phase 2.5): ~24 files across kernel, app and docs | MEDIUM | Split `context-bound` into kernel (1) and app (2); one PR. |
| Feasibility (Phase 2.5): files outside the requirement's Touches (rail, new module, tests, audit table, two docs) | MEDIUM | Asked once at Phase 6 (`LP-SCOPE`); each is required by an AC (AC3 rail, AC10 docs, AC11 suite coverage). |
| `away.ts`'s imports break the registry module-graph pin (`kernel/test/feature-seams.test.ts`) — the `studio` CLI loads the console feature | HIGH | Import only types, `./pause.js`, `../loop/internal.js`, `node:fs`/`node:path`, and modules already in the shipped registry's graph (e.g. `../notifications/record.js`); run the seams test first. |
| An agent session whose Bash prefixes admit `studio` can still send owner POSTs (e.g. `studio pause`): the CLI reads the API token from the Keychain itself, so the server cannot tell them from the owner's and would mark seen | MEDIUM | Honest limit in pause.md's Away section, citing the existing wa-f token limit (`docs/OPEN_QUESTIONS.md`); `studio away …` itself is rail-blocked (`away_setting_blocked`). Not solved here. |
| Literal pins outside the original plan break when the console part, a PUT route or `/status` fields are added (`console-foundation.test.ts`, `app/src/api/contract.test.ts`, `console-pause.test.ts` `pauseState` toEqual, `api.test.ts` `/status` toEqual) | MEDIUM | The first two are extended in Subtask 1's lanes; the last two stay unchanged by design (`PauseState` unchanged, `pauseOrigin` separate; `/status` fields omitted when not paused / setting off). |
| The seen hook makes every owner POST write a file | LOW | Write only while the away setting is on; atomic write; never throws into the answer. |
| A pause lands on the first loop tick at or after `pause_at` (tick granularity), and after a long kernel downtime the ask (not the pause) comes first | LOW | Documented; the kernel never pauses without having posted the ask first. |
| Existing pause tests change by accident (AC6 requires them unchanged) | MEDIUM | New tests live in `console-away.test.ts`; `console-pause.test.ts` is not in any lane. |

## Configuration
- **Workers:** 1
- **Mode:** sequential
- **Estimated batches:** 2
- **Base Branch:** main
- **Split reason:** context-bound

## Handoff
```
/supervisor job: .supervisor/jobs/pending/2026-12-01-away-ask-then-pause.md
```

## Plan Review: PASS (attempt 3/3)
Deferred issues: these were at the fix floor and stayed open because the review cap was used up. The owner's instruction from the LP-SAVE-NOTE note (2026-12-01): "fix MEDIUM 1-3 in the build and list them in the PR body."
1. MEDIUM (Pin mutations): the `app/src/screens/menubar/state.test.ts` "away-paused shows its origin" row mutates `MenubarHost.tsx`, which that test never imports. Fix: put the origin read in a pure helper in `state.ts` (e.g. `pauseOriginOf(status)`), have `MenubarHost.tsx` use it, and point the pin and mutation at that helper.
2. MEDIUM (Touched-file invariants): `kernel/src/console/pause.ts` header line 10 ("no tool, handler or due work can pause or release") becomes false. Update it: the away due work in `./away.ts` may engage the pause but never release it; release stays owner-only (`POST /unpause`, `POST /resume`).
3. MEDIUM (Design decisions): `app/src/screens/settings/AwaySection.tsx` is a new module. Chosen: a section component beside `WorkspacesSection` that takes the same `api`/`offline` props. Rejected: growing the 324-line `SettingsScreen.tsx`.
4. LOW: the two deviations from the requirement (the seen marker file, and raw `curl` as a documented limit) are recorded in D51. The PR body points the owner to D51's deviation paragraph.

## Owner amendment (binding, Tony on the owner's behalf, 2026-12-01, after LP-SAVE-NOTE) — supersedes the brief where they differ

"Seen" is strict (option B plus C's marker). This replaces the brief's "every owner POST marks seen" and its honest limit that an agent's `studio <verb>` POST counts as seen (AC3, AC10, risks row "An agent session whose Bash prefixes admit studio…"):
- Only owner acts the kernel can attribute mark `away-seen.json`: app requests (`x-studio-client` = the app, i.e. `api`), approval decisions on the owner route, owner chat messages, and pause / unpause / resume. No other route and no other CLI POST counts.
- The `studio` CLI sends a session marker header whenever it runs inside a kernel-started session (the kernel sets an env var in every session it starts; the CLI forwards it). The kernel NEVER counts a marked request as seen, even on the routes above: an agent's `studio pause` must not count.
- Why (Tony): a false "away" only costs the owner one question, because it asks first; a false "present" silently defeats the safeguard. Err strict.
- Pin with tests: (1) a marked session POST leaves `away-seen.json` unchanged (on each counting route, `POST /pause` included); (2) an agent-session CLI call (the CLI run with the session env set) leaves it unchanged; (3) an app request updates it.
- Record the choice and its cost in D51 and in the PR body: an owner who uses only the CLI is seen only through approval decisions, chat messages and pause/unpause/resume.
- Also in the PR body: the MEDIUM 1–3 fixes from the deferred list, and the add-only `kernel/src/sessions/policy.ts` condition (no grant widened; a test pins the new deny and the unchanged existing rail decisions).

## Outcome
- **Status:** completed
- **Completed:** 2026-11-30T21:57:25Z
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/341
- **Branch:** feature/away-ask-then-pause
- **Files changed:** 30
- **Heal loop ran:** true
- **Heal decision:** PASS
- **Heal iterations:** 2
- **Red team advisory:** disabled
- **Until-mergeable dispatched:** false
- **Test guard:** armed
- **Summary:** Off-by-default away setting (D51): strict owner "seen" via a kernel-set session marker, one kernel:away ask, then pause_engaged by "away"; owner-only release; add-only rail away_setting_blocked; Settings Away section, kernel:away link, menu bar origin, audit sentences. Phase 4.5: round 1 FAIL (HIGH focus-on-unmount, MEDIUM unsaved edits clobbered) fixed in dd8c5f74; round 2 FAIL (HIGH focus to a disabled switch) fixed in 84a3a1c8; round 3 PASS. 5 below-floor findings dismissed (PR comment). Kernel 5725 passed; app 3616 passed.

## Not verified
- **STUDIO_SESSION_ID reaching commands run by a live SDK session's Bash tool** — no live SDK session; NEEDS VERIFICATION in docs/OPEN_QUESTIONS.md (subtask 1)
- **app/src/screens/budget/audit-sentences.test.ts coverage** — red until subtask 2 added the sentences (now green) (subtask 1)
- **app/electron/tray.ts native tray status line** — not in lane; still shows "paused" with no away origin (subtask 2)
- **MenubarPanel away-origin line render** — no panel render test; only the pauseOriginOf helper is tested (subtask 2)
- **AwaySection re-read on away/pause events and on coming back online, and Keep running failing** — not all branches unit-tested (subtask 2)
- **Settings Away section in the built Electron app** — no e2e spec written or run (subtask 2)
