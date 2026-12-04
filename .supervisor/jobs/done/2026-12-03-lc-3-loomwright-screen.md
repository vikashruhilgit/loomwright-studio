# Supervisor Job: lc-3 — The Loomwright screen, with its action area and onboarding

## Environment
- **Project:** ~/Documents/work/AI/loomwright-studio-lanes/automate-2026-12-03-162227/L3
- **CLAUDE.md:** ✓ Found (fresh)
- **Git:** clean (0 files), branch: main
- **GitHub CLI:** ✓ Authenticated
- **Blockers:** 0 | **Warnings:** 0
- **Source requirement:** .supervisor/requirements/lw-cockpit/2026-12-03-170200-lc-3-the-loomwright-screen-with-its-action-area-and-onboarding.md
- **Base commit:** 990687b2a47b40270ccbc7ccd68da16239f9b413

## Feasibility

| # | Check | Verdict | Detail |
|---|-------|---------|--------|
| 1 | Tech Stack Compatibility | GO | React + strict TypeScript + vitest in `app/` (`app/package.json` `"test": "vitest run src electron scripts"`); no new dependency. |
| 2 | Dependency Availability | GO | Every component the screen needs exists in `app/src/components/` (Badge, Button, Card, Dialog, List, StatusDot, Skeleton). |
| 3 | Architecture Fit | CAUTION | lc-2's eleven routes do not serve what the action cards and the overview's "running now" need: no route returns an action's description, effect class, inputs, `refuses`, last run, or its single-drain state (`GET …/modes` rows are only `action, mode, stored, set_at, forced_manual`), and no route says which Loomwright runs or kernel sessions are live per workspace. The data exists in the kernel (`cockpitActionsOf`, `loomwright_action_runs`, `singleDrainRefusal`, `readActiveRunState`). The plan adds read-only fields to two existing lc-2 GET responses (subtask 1). That is outside the requirement's Touches and brushes its non-goal "New kernel behaviour"; recorded in `## Scope widening` for the coordinator. |
| 4 | Scope vs Supervisor Capability | CAUTION | 17 modify/delete + 15 create files: past the `context-bound` bound (> 12 files). Split into 2 subtasks (kernel read projection, then the app). |
| 5 | Hard Blockers | CAUTION | Validation 2's "one janitor row runs from Cleanup in Ask" is unreachable under the 18.3.0 pin: `janitor-act` is `manual_only` and the `janitor` command is `policy_blocked` (`docs/evidence/lc-2-cockpit-engine.md` §"One janitor row in Ask (unreachable under the 18.3.0 pin)"). "`/loomwright:backlog` set to Auto runs" spends tokens and needs the installed app. |

**Overall Verdict:** CAUTION

## Task
**Goal:** Build the Loomwright screen (overview, five project tabs, the Actions area), its reach (Settings → Workspaces readiness link, four palette commands) and the evidence file, on lc-2's routes, with the smallest read-only kernel projection the action cards need.

**Problem Statement:**
The owner needs one screen that shows every saved workspace's Loomwright state and lets them run any Loomwright action as Manual, Ask or Auto, because using Loomwright today means knowing its commands and flags.
Currently, `app/src/screens/loomwright/` is lc-1's skeleton: every area renders one "… is not built yet." line (`NotBuiltYet.tsx`), and the kernel engine (lc-2, #353) is unseen. This leaves the cockpit unusable from Studio.
Success looks like: the overview lists both saved workspaces with readiness and attention counts, Backlog totals match `/loomwright:backlog --json`, every contract action is a card whose Run follows its mode, and `cd app && npm test` covers the listed cases.

## Design decisions
- decision: where the action catalogue, each action's last run and single-drain state, and each workspace's live runs and kernel sessions come from
  chosen: a new read-only kernel module `kernel/src/loomwright/catalogue.ts` whose output is added as fields to two existing lc-2 GET responses (`GET /loomwright/workspaces/:id` gains `actions`; each overview row (`GET …/overview`) and the workspace read gain `running`), built from the existing `cockpitActionsOf`, `forcedManualReason`, `cockpitModesOf`, `singleDrainRefusal` and `changesOf` (both exported, unchanged) and `readActiveRunState` (`kernel/src/automate/retired-runs.ts`)/`summarizeRuns` (`kernel/src/automate/run-state.ts`)
  rejected: app-only derivation — fails the ACs: no route carries description, effect, inputs, last run or single drain (reversibility yes, blast radius yes, but the cards could not be built)
  rejected: a new `GET /loomwright/workspaces/:id/actions` route — blast radius: extends the closed route lists `LOOMWRIGHT_COCKPIT_ROUTES` (`kernel/src/console/loomwright.ts`), `CONTRACT_ROUTES` (`app/src/api/contract.ts`) and their pins in `kernel/test/console-contract.test.ts` and `app/src/api/contract.test.ts`
  evidence: `grep -n "readonly action: string;" app/src/api/contract.ts` → `LoomwrightActionModeRow` has only `action, mode, stored, set_at, forced_manual`; `kernel/src/console/loomwright.ts` `overviewRow` returns `workspace_id, path, repo, state, loomwright, reports, signals, schedule, readiness`; `cockpitActionsOf` (`kernel/src/loomwright/actions.ts`) already holds `effect, exclusive, needs_input, secret_input, refuses, report`
  revisit when: a later owner decision reverses the 2026-12-03 ruling in `## Owner decisions (Launch Pad)`
  status: confirmed (owner, `LP-CLARIFY`, 2026-12-03: "Allow read-only fields")
- decision: how the screen loads and refreshes cockpit data
  chosen: a screen-local module `app/src/screens/loomwright/cockpit-api.ts` (typed calls over `StudioBridge.request` plus one React hook that polls while a report, readiness run or action run is `running`), the pattern `WorkspacesSection.tsx` already uses (`ApiRequest`, `replyOf` from `../schedules/model`)
  rejected: adding cockpit resources to the shared store (`app/src/store/resources.ts` `FixedResourceBodies`) — blast radius: outside Touches and every screen's store tests; the cockpit has no feed event kind to route refetches by
  evidence: `grep -n "replyOf" app/src/screens/settings/WorkspacesSection.tsx` → `import { type Reply, failureDetail, replyOf, timelineTime } from "../schedules/model";`
  revisit when: the kernel emits a cockpit feed event the store could refetch on
  status: confirmed
- decision: where a card's "what it will change" text comes from (AC4)
  chosen: the kernel's existing `changesOf(action, project)` (`kernel/src/loomwright/actions.ts`), exported unchanged and served as each catalogue entry's `changes`, so the action card and the Ask approval card (`payload.changes`) show the same sentence; `app/src/screens/loomwright/model.ts` only appends the parts that depend on the current args or a janitor row's `what`/`action`
  rejected: re-deriving the sentence in `model.ts` — reversibility no: two texts for one action that drift apart (the approval card already shows `changesOf`)
  evidence: `grep -n "function changesOf" kernel/src/loomwright/actions.ts` → `function changesOf(action: CockpitActionDef, project: string): string {`; `payload: { … changes: changesOf(action, project) }` in the Ask card
  revisit when: Loomwright's contract declares its own change text per action
  status: confirmed
- decision: where the screen's pure logic lives (overview sort, counts, ages, effect words, backlog grouping, defensive reads of report bodies)
  chosen: a new `app/src/screens/loomwright/model.ts`, with defensive readers in the style of `app/src/screens/settings/model.ts` (`isRecord`, `safe`), imported rather than copied
  rejected: logic inside the components — test cost: every case would need a rendered component and a fake bridge
  evidence: `grep -n "export function safe\|export { isRecord }" app/src/screens/settings/model.ts` → `export function safe(text: string): string {` and `export { isRecord } from "./tool-policy";`; `WorkspacesSection.tsx` imports `{ isRecord, safe } from "./model"`
  revisit when: a second screen needs the same report-body readers (then extract them to a shared module)
  status: confirmed
- decision: where the screen's components live, and the home of the Settings readiness cell
  chosen: one component module per area, as `ProjectTabs.tsx` already imports them (`Overview.tsx`, `ActionCard.tsx`, the five tab modules, `ActionsArea.tsx`); the readiness cell is `app/src/screens/loomwright/WorkspaceReadiness.tsx`, imported by `settings/WorkspacesSection.tsx`, because it reads the cockpit overview route and links with `workspaceLink` from `loomwright/route.ts` — the cockpit owns that data and route, and Settings only places the cell (cross-screen imports already exist: `WorkspacesSection.tsx` imports `../schedules/model`)
  rejected: `app/src/screens/settings/WorkspaceReadiness.tsx` — blast radius: a new file outside Touches, and Settings would then import the cockpit's route helpers and API module anyway
  rejected: the cell's logic inline in `WorkspacesSection.tsx` — module layout: the file is 498 lines (500 is large), and its test file is already 505
  evidence: `grep -n "from \"../schedules/model\"" app/src/screens/settings/WorkspacesSection.tsx` → `import { type Reply, failureDetail, replyOf, timelineTime } from "../schedules/model";`; `grep -n "import { BacklogTab }" app/src/screens/loomwright/ProjectTabs.tsx`
  revisit when: a third screen shows readiness (then move the cell to `app/src/components/`)
  status: confirmed
- decision: how the four palette commands are registered (AC10)
  chosen: `app/src/screens/loomwright/commands.ts` exports `loomwrightCommands(sources, handlers)` and a `useLoomwrightCommands(registry, …)` hook that `LoomwrightScreen` calls inside a `useEffect`, registering under owner `loomwright` through the `registry` prop (default `commandRegistry`) and unregistering on unmount, exactly as `memory/commands.ts` and `playbooks/commands.ts` do; each command calls the same handler as its on-screen control. "Open Loomwright" opens the overview (`#/loomwright`) from any Loomwright page; from other screens the shell's existing `screens.loomwright` command ("Loomwright", `App.tsx` `useScreenCommands`) opens the screen
  rejected: registering at module load from `index.tsx` — breaks the registry-prop pattern tests rely on, never unregisters, has no bridge for Refresh, and duplicates `screens.loomwright`
  rejected: a shell-level host that always registers them — needs `App.tsx`, outside Touches
  evidence: `grep -n "registry.register" app/src/screens/memory/commands.ts app/src/screens/playbooks/commands.ts app/src/App.tsx`
  revisit when: the owner wants Refresh/Run/Set mode reachable from every screen (needs a shell host in `App.tsx`)
  status: confirmed

## Acceptance Criteria
**Overview and project tabs (Part 1)**
- [ ] AC1 — Given two saved workspaces, when the owner opens `#/loomwright`, then the overview shows one row per saved workspace with its name, repo, the Loomwright `plugin_version` its reports came from, the last refresh time and its age, what is running now (its live Loomwright runs, its lanes and the kernel sessions for it, from the row's `running` field), a readiness count ("5 of 8 ready", from `readiness.result.checks`), and an attention count by severity (signal hits grouped `blocked` / `attention` / `info`); rows sort `blocked` first, then `attention`, then the rest; a report whose `status` is `failed`/`timeout`/`unreadable`, or a workspace whose `loomwright` is an error, shows its reason text and never a zero count.
- [ ] AC2 — Given a workspace's tabs, when each tab opens, then: **Backlog** shows the backlog body grouped by state with totals, the follow-up and unknown counts and the stale runs, Done and Abandoned groups collapsed at first; **Runs** shows live and recent runs and lanes; **Cleanup** shows janitor rows by group with each row's action and reason; **Setup** shows the readiness checks in order with progress ("N of M ready"); **Insights** shows each contract report whose `scope` is project, or one line saying this Loomwright has none. A report the install does not declare (`declared: false`, no `has_result`, or no body) says so in one line, never an empty table.
- [ ] AC3 — Given a signal hit, when it shows (overview row and project page), then it carries its `explain` line (none when `explain` is null) and a link built by `actionLink` (`app/src/screens/loomwright/route.ts`) to the action in `resolve`; given the per-workspace and the "Refresh all" controls, when pressed, then `POST /loomwright/workspaces/:id/refresh` is sent, reports in progress show as running, and a stale result (`stale: true`) is labelled with its age.

**The action area (Part 2)**
- [ ] AC4 — Given the Actions area, when it renders, then each card shows the action's name and plain description from the contract (a guarded action with no description shows its `refuses` line), an effect badge with exactly one of "Reads only" / "Changes this checkout" / "Pushes or opens PRs" (`read` / `local-write` / `outward`, and `outward` when `effect` is null), what it will change for the current args (the catalogue entry's `changes`, from the kernel's `changesOf`, plus the current args and, for a janitor row, its `what`/`action`; no dry run), its mode, its last run (time, outcome, a link to the session when `session_id` is set), and, when unavailable, why (its `forced_manual` reason in words, or the single-drain message naming the live run).
- [ ] AC5 — Given a card's Manual / Ask / Auto control, when the owner changes it, then the only write is `PUT /loomwright/workspaces/:id/modes {action, mode}`; when the change is to Auto on an `outward` (or null-effect) action, one confirmation dialog first names what it will do on its own, and Cancel writes nothing.
- [ ] AC6 — Given Run on a card, when the mode is Manual, then the start's `step` text shows with one text field per name in `inputs` (non-secret); a secret input (`forced_manual: "secret_input"`) says where to set it and offers no field; when Ask, the card links to its approval card (`#/approvals/<approval_id>`); when Auto, the run starts at once; in every mode progress and outcome (`GET /loomwright/action-runs/:id` polled while `running` or `awaiting_approval`) show on the card without leaving the screen.
- [ ] AC7 — Given Cleanup, when a janitor row declares an action, then it has its own Run, which starts the guarded action with that row's id; a row whose action is `none`, and a fixed exception, shows its reason instead of Run. Given Setup, when a check is `missing`/`partial` with a fix, then its fix opens that action's card (`actionLink`); a `manual` fix shows its step.
- [ ] AC8 — Given a contract that lists an action Studio has never seen, when the Actions area renders, then it shows a card for it in Manual with no Studio change: every card comes from the workspace read's `actions` list alone.

**Reach (Part 3)**
- [ ] AC9 — Given Settings → Workspaces, when the cockpit overview has a readiness result for a row, then the row shows "N of M ready" as a link to that workspace's Setup tab (`workspaceLink(id, "setup")`).
- [ ] AC10 — Given the ⌘K palette, when it opens, then it lists "Open Loomwright", "Refresh Loomwright reports", "Run Loomwright action…" and "Set Loomwright action mode…", each reaching the same handler its on-screen control calls; they are registered while the Loomwright screen is mounted (the existing per-screen pattern), and from any other screen the shell's `screens.loomwright` command opens it.
- [ ] AC11 — Given any report value, explain line, reason, evidence or outcome containing markup or a URL, when it renders, then it is a React text child (never `dangerouslySetInnerHTML`, never an `href`/`src` built from it); every control is reachable and operable by keyboard; the screen's CSS uses `var(--…)` tokens only, in light and dark (the phase 7 polish gate, `docs/DESIGN.md`).
- [ ] AC12 — Given `cd app && npm test` and `cd kernel && npm test`, when they run, then app tests cover: overview sort, failed and missing reports, each mode's run path, a secret step with no field, a fixed-exception card, the outward-Auto confirmation, a contract-only action appearing as Manual, the readiness link in Settings, and untrusted text rendered as text; kernel tests cover the `actions` and `running` fields; both suites and `npm run typecheck` in each package pass.
- [ ] AC13 — Given the installed app with this repo and one other workspace saved, when Validation 2 is walked, then a committed evidence file `docs/evidence/lc-3-loomwright-screen.md` holds, under the line `Verdict: PASS for 2026-12-03-170200-lc-3-the-loomwright-screen-with-its-action-area-and-onboarding Validation 2` (or the honest FAIL/owner-pending verdict), the overview showing both workspaces, the Backlog totals beside `/loomwright:backlog --json`'s totals, the Ask janitor-row step (recorded unreachable with the reason when the pinned `janitor-act` is `manual_only`, as lc-2's evidence does), `/loomwright:backlog` in Auto, and a missing Setup row opening its card, with screenshot paths; the PR body links to it.

## Scope widening
- kernel/src/loomwright/catalogue.ts
- kernel/src/loomwright/actions.ts
- kernel/src/console/loomwright.ts
- kernel/test/loomwright-catalogue.test.ts
- app/src/api/contract.ts
- accepted: LP-SCOPE 2026-12-03

## Owner decisions (Launch Pad)
- 2026-12-03 (owner, Launch Pad `LP-CLARIFY`, answering the requirement's self-contradiction between AC4/AC8 and its non-goal "New kernel behaviour: everything goes through lc-2's routes"): **"Allow read-only fields."** Adding read-only fields (`actions`, `running`) to two existing lc-2 GET responses — no new route, write, table, state or policy; one new read-only kernel module and two existing functions exported unchanged — does not count as new kernel behaviour for lc-3. The five paths in `## Scope widening` are in scope for this item. Subtask 1 delivers exactly this and nothing more.

## Touched-file invariants

> Grounded at base `990687b2a47b40270ccbc7ccd68da16239f9b413`. Every worker re-checks the entries for the files in its lanes before hand-back.

- **`kernel/src/console/loomwright.ts`** — keep: owner-only routes, no tool and no subcommand (`Owner-only: console routes sit behind the API's bearer token`); keep the CLI-safe import graph (`Value imports are CLI-safe`) — `catalogue.ts` imports no Agent SDK, no session manager, no `kernel.ts`; keep the 503 without an engine (`return engine === undefined ? UNAVAILABLE : handler(engine, req);`); keep the route list unchanged (`export const LOOMWRIGHT_COCKPIT_ROUTES`), only response fields are added; keep own-property writes for report-named keys (`Own data properties only: a report name is never a prototype key.`). pinned by: `kernel/test/console-contract.test.ts` (route list), `kernel/test/feature-seams.test.ts` (module graph).
- **`kernel/src/loomwright/actions.ts`** — keep: `singleDrainRefusal` and `changesOf` behaviour byte-identical; the change only adds `export` to `function singleDrainRefusal(deps: CockpitActionDeps, target: CockpitTarget, selfRun?: number)` and to `function changesOf(action: CockpitActionDef, project: string): string {` so the catalogue reads them; keep `export function forcedManualReason(action: CockpitActionDef): ForcedManualReason | null {` and `export function cockpitActionsOf(contract: ResolvedCockpitContract): CockpitActionDef[] {` as the only sources of the action list and forced-manual reasons (reuse, never re-derive). pinned by: `kernel/test/loomwright-actions.test.ts`.
- **`app/src/api/contract.ts`** — keep: the untrusted-text rule (`render it as text only, never run or follow it`); mirror: every new field matches the kernel response exactly (`overviewRow` and `workspaceRoute` in `kernel/src/console/loomwright.ts`); keep `CONTRACT_ROUTES` unchanged (`export const CONTRACT_ROUTES`). pinned by: `app/src/api/contract.test.ts`.
- **`app/src/screens/loomwright/ProjectTabs.tsx`** — keep: the strip is plain links (`href={workspaceLink(workspace, t.id)}`) and the marked entry (`aria-current={t.id === current.id ? "page" : undefined}`); keep `PROJECT_TABS` order. Change: `TabEntry.Component` is today `readonly Component: ComponentType;` rendered as `<current.Component />`; it becomes a component taking the tab props (workspace id, the workspace read, refresh and start handlers), and every entry in `PROJECT_TABS` takes the same props. pinned by: `app/src/screens/loomwright/LoomwrightScreen.test.tsx` ("shows the five tabs and the Actions area, in order, each a link to its route").
- **`app/src/screens/loomwright/LoomwrightScreen.tsx`** — change: `export function LoomwrightScreen()` gains props `api: StudioBridge` and `registry = commandRegistry` (the `SettingsScreen` shape: `export function SettingsScreen({ api, registry = commandRegistry }: SettingsScreenProps)`), so tests pass a `fakeBridge` and their own registry. keep: it reads the hash itself (`const route = parseLoomwrightHash(useHash());`) and the `data-testid="screen-loomwright"` root; reuse `parseLoomwrightHash`, `workspaceLink`, `actionLink` from `./route` (route.ts is not modified).
- **`app/src/screens/loomwright/index.tsx`** — keep: `export const screen: ScreenDefinition` with `id: "loomwright"`, `title: "Loomwright"` and `nav: { label: "Loomwright", order: 6.5 }` (no shortcut), discovered by `import.meta.glob("./screens/*/index.tsx")`; it gains no command registration (commands register from `LoomwrightScreen`); its `Component` becomes `LoomwrightRoute` (`const api = getBridge() as StudioBridge | undefined;`, as in `memory/index.tsx`), because `ScreenDefinition.Component` is prop-less (`readonly Component: ComponentType;` in `app/src/screens/types.ts`). pinned by: `LoomwrightScreen.test.tsx` ("is the loomwright screen: a Loomwright sidebar entry at order 6.5").
- **`app/src/screens/loomwright/BacklogTab.tsx`, `RunsTab.tsx`, `CleanupTab.tsx`, `SetupTab.tsx`, `InsightsTab.tsx`, `ActionsArea.tsx`** — keep: one component per area, each its own module, named as `ProjectTabs.tsx` imports it (`import { BacklogTab } from "./BacklogTab";` and siblings); each renders inside the panel `ProjectTabs` labels (`data-testid={`loomwright-panel-${current.id}`}`), so the panel test ids stay.
- **`app/src/screens/settings/WorkspacesSection.test.tsx`** — keep: the existing cases and `WORKSPACES_TEST_IDS` usage unchanged; the one added case asserts the readiness cell renders for a row, with the overview read scripted on the same `fakeBridge` (`import { fakeBridge`… from `../../store/fake-bridge`) the file already uses.
- **`app/src/screens/loomwright/LoomwrightScreen.test.tsx`** — its "not built yet" pins (`"Backlog is not built yet."`, `"The Loomwright overview is not built yet."`) are replaced by assertions on the built areas; the sidebar, routing and tab-order tests stay.
- **`app/src/screens/settings/WorkspacesSection.tsx`** — keep: every kernel string through `safe` (`Every kernel string passes through`); no text input (`There is no text input here`); writes only through the owner's routes. The readiness cell is the imported `WorkspaceReadiness` component; the section adds no cockpit fetch logic of its own. pinned by: `app/src/screens/settings/WorkspacesSection.test.tsx` (`WORKSPACES_TEST_IDS`).

## Pin mutations

| Pin | Mutation (one line, applied to the code the pin protects) |
|-----|-------------------------------------------------------------|
| `kernel/test/loomwright-catalogue.test.ts` — the 18.3.0 `janitor-act` entry reads `forced_manual: "manual_only"` | delete `if (action.manual_only) return "manual_only";` in `kernel/src/loomwright/actions.ts` |
| `kernel/test/loomwright-catalogue.test.ts` — an exclusive action reads unavailable `run_live` while a cockpit run of it is `running` | flip `if (running !== undefined) return { error: "run_live"` → `if (running === null) return { error: "run_live"` in `kernel/src/loomwright/actions.ts` |
| `app/src/screens/loomwright/model.test.ts` — overview sort puts a `blocked` row before an `attention` row | in `model.ts`'s sort comparator, swap the `blocked` and `attention` ranks (reviewer applies it) |
| `app/src/screens/loomwright/ActionCard.test.tsx` — outward-Auto shows the confirmation and Cancel sends no `PUT` | in `ActionCard.tsx`, remove the `outward` condition that opens the confirmation (reviewer applies it) |
| `app/src/screens/loomwright/ActionCard.test.tsx` — a `secret_input` Manual step renders no text field | in `ActionCard.tsx`, render the input field regardless of `forced_manual` (reviewer applies it) |
| `app/src/screens/loomwright/Overview.test.tsx` — a `failed` report shows its reason and no `0` | in `model.ts`, return `0` for a failed report's count (reviewer applies it) |
| `kernel/test/loomwright-catalogue.test.ts` — a catalogue entry's `changes` equals the Ask card's sentence for the same action | in `catalogue.ts`, set `changes` to a literal string instead of `changesOf(...)` (reviewer applies it) |
| `kernel/test/loomwright-catalogue.test.ts` — `running.loomwright.run_ids` lists a `running` lane run file (`…-L2`) | in `catalogue.ts`, filter out run ids matching `-L<n>` (reviewer applies it) |
| `kernel/test/loomwright-catalogue.test.ts` — `running.sessions` holds a live session whose `cwd` is inside the workspace and not one outside it | in `catalogue.ts`, drop the `isInsidePath` filter (reviewer applies it) |
| `app/src/screens/loomwright/ActionCard.test.tsx` — an action only the contract names renders a card in Manual | in `ActionsArea.tsx`, render cards from a hard-coded list of known action names instead of `actions` (reviewer applies it) |
| `app/src/screens/loomwright/ActionCard.test.tsx` — Manual Run shows the `step` and sends no second start; Ask shows a link to `#/approvals/<approval_id>`; Auto shows the run's status | in `ActionCard.tsx`, treat every mode as Auto (reviewer applies it) |
| `app/src/screens/loomwright/WorkspaceReadiness.test.tsx` — "5 of 8 ready" links to `#/loomwright/<id>/setup` | in `WorkspaceReadiness.tsx`, link to `workspaceLink(id)` (Backlog) instead of `workspaceLink(id, "setup")` (reviewer applies it) |
| `app/src/screens/loomwright/Overview.test.tsx` — a reason holding `<img src=x onerror=…>` and a URL renders as text, with no `img` element and no `a[href]` from it | in `Overview.tsx`, render the reason with `dangerouslySetInnerHTML` (reviewer applies it) |
| `app/src/screens/loomwright/commands.test.ts` — the four titles register under owner `loomwright` and unregister on unmount | in `commands.ts`, drop the returned unregister from the `useEffect` (reviewer applies it) |

## Subtask Structure

| # | Title | Acceptance Criteria Subset | Est. Files (modify/create) | Skills | Status |
|---|-------|---------------------------|---------------------------|--------|--------|
| 1 | Kernel read projection: the action catalogue and what is running, on lc-2's two GET reads, plus their app contract types | AC4 (data), AC1 (`running` data), AC8 (data), AC12 (kernel half) | 3 modify, 2 create | `skills/unit-testing/SKILL.md` | LAUNCHABLE |
| 2 | The Loomwright screen: overview, tabs, Actions area, Settings readiness link, palette commands, evidence | AC1–AC13 (app half) | 14 modify/delete, 13 create | `skills/frontend-ui/SKILL.md`, `skills/unit-testing/SKILL.md` | BLOCKED (by #1) |

### File Impact Map

| Group | Files to Modify (lines at base) | Files to Create | Confidence |
|-------|----------------|-----------------|------------|
| kernel projection (#1) | `kernel/src/console/loomwright.ts` (448); `kernel/src/loomwright/actions.ts` (1075 — one-word `export` on `singleDrainRefusal` and on `changesOf`; the single authority for single drain and for the change sentence); `app/src/api/contract.ts` (2725 — the single authority for the app's wire types) | `kernel/src/loomwright/catalogue.ts` (new home: `cockpitCatalogueOf`, `workspaceRunningOf`); `kernel/test/loomwright-catalogue.test.ts` | HIGH |
| screen shell (#2) | `app/src/screens/loomwright/LoomwrightScreen.tsx` (33); `app/src/screens/loomwright/ProjectTabs.tsx` (59); `app/src/screens/loomwright/index.tsx` (14 — `Component` becomes a `LoomwrightRoute` that reads `getBridge()` and passes `api` to `LoomwrightScreen`, with a one-line no-kernel view when there is no bridge, as `memory/index.tsx`'s `MemoryRoute` does); `app/src/screens/loomwright/loomwright.css` (61); `app/src/screens/loomwright/LoomwrightScreen.test.tsx` (100); delete `app/src/screens/loomwright/NotBuiltYet.tsx` (17) once nothing imports it | `app/src/screens/loomwright/cockpit-api.ts` (routes + polling hook); `app/src/screens/loomwright/model.ts` (pure: sort, counts, ages, effect words, change text, backlog grouping); `app/src/screens/loomwright/model.test.ts`; `app/src/screens/loomwright/Overview.tsx`; `app/src/screens/loomwright/Overview.test.tsx`; `app/src/screens/loomwright/ProjectTabs.test.tsx` (the five tabs) | HIGH |
| tabs (#2) | `app/src/screens/loomwright/BacklogTab.tsx` (6); `app/src/screens/loomwright/RunsTab.tsx` (6); `app/src/screens/loomwright/CleanupTab.tsx` (6); `app/src/screens/loomwright/SetupTab.tsx` (6); `app/src/screens/loomwright/InsightsTab.tsx` (6) | — | HIGH |
| action area (#2) | `app/src/screens/loomwright/ActionsArea.tsx` (7) | `app/src/screens/loomwright/ActionCard.tsx` (card, mode control, outward-Auto confirm via `components/Dialog`, run panel); `app/src/screens/loomwright/ActionCard.test.tsx` | HIGH |
| reach (#2) | `app/src/screens/settings/WorkspacesSection.tsx` (498 — one import and one cell; the logic lives in `WorkspaceReadiness.tsx`); `app/src/screens/settings/WorkspacesSection.test.tsx` (505 — one test that the cell renders; the component's own cases live in `WorkspaceReadiness.test.tsx`) | `app/src/screens/loomwright/WorkspaceReadiness.tsx`; `app/src/screens/loomwright/WorkspaceReadiness.test.tsx`; `app/src/screens/loomwright/commands.ts` (palette, owner `loomwright`: `loomwrightCommands` + `useLoomwrightCommands(registry, …)`, called from `LoomwrightScreen` inside a `useEffect` that returns the unregister); `app/src/screens/loomwright/commands.test.ts` | MEDIUM |
| evidence (#2) | — | `docs/evidence/lc-3-loomwright-screen.md` | HIGH |

Total: 17 modify/delete + 15 create. Not modified (reused as-is): `app/src/screens/loomwright/route.ts` (`actionLink`, `workspaceLink`), `app/src/components/*`, `app/src/store/fake-bridge.ts` (test bridge), `app/src/commands/registry.ts`.

### Subtask Contracts

```yaml
# Subtask 1 — kernel read projection (LAUNCHABLE)
provides:
  - {kind: "file", path: "kernel/src/loomwright/catalogue.ts"}
  - {kind: "symbol", path: "kernel/src/loomwright/catalogue.ts", name: "cockpitCatalogueOf"}
  - {kind: "symbol", path: "kernel/src/loomwright/catalogue.ts", name: "workspaceRunningOf"}
  - {kind: "symbol", path: "kernel/src/loomwright/actions.ts", name: "singleDrainRefusal"}
  - {kind: "symbol", path: "kernel/src/loomwright/actions.ts", name: "changesOf"}
  - {kind: "file", path: "kernel/test/loomwright-catalogue.test.ts"}
  - {kind: "type", path: "app/src/api/contract.ts", name: "LoomwrightCatalogueEntry"}
  - {kind: "type", path: "app/src/api/contract.ts", name: "LoomwrightWorkspaceRunning"}
requires: []
lanes:
  - "kernel/src/loomwright/catalogue.ts"
  - "kernel/src/loomwright/actions.ts"
  - "kernel/src/console/loomwright.ts"
  - "kernel/test/loomwright-catalogue.test.ts"
  - "app/src/api/contract.ts"
external_requires: []

# Subtask 2 — the Loomwright screen (BLOCKED by #1)
provides:
  - {kind: "file", path: "app/src/screens/loomwright/cockpit-api.ts"}
  - {kind: "file", path: "app/src/screens/loomwright/model.ts"}
  - {kind: "file", path: "app/src/screens/loomwright/Overview.tsx"}
  - {kind: "symbol", path: "app/src/screens/loomwright/Overview.tsx", name: "Overview"}
  - {kind: "file", path: "app/src/screens/loomwright/ActionCard.tsx"}
  - {kind: "symbol", path: "app/src/screens/loomwright/ActionCard.tsx", name: "ActionCard"}
  - {kind: "file", path: "app/src/screens/loomwright/WorkspaceReadiness.tsx"}
  - {kind: "symbol", path: "app/src/screens/loomwright/WorkspaceReadiness.tsx", name: "WorkspaceReadiness"}
  - {kind: "file", path: "app/src/screens/loomwright/commands.ts"}
  - {kind: "file", path: "app/src/screens/loomwright/model.test.ts"}
  - {kind: "file", path: "app/src/screens/loomwright/Overview.test.tsx"}
  - {kind: "file", path: "app/src/screens/loomwright/ProjectTabs.test.tsx"}
  - {kind: "file", path: "app/src/screens/loomwright/ActionCard.test.tsx"}
  - {kind: "file", path: "app/src/screens/loomwright/WorkspaceReadiness.test.tsx"}
  - {kind: "file", path: "app/src/screens/loomwright/commands.test.ts"}
  - {kind: "file", path: "docs/evidence/lc-3-loomwright-screen.md"}
requires:
  - {from: "1", kind: "type", path: "app/src/api/contract.ts", name: "LoomwrightCatalogueEntry"}
  - {from: "1", kind: "type", path: "app/src/api/contract.ts", name: "LoomwrightWorkspaceRunning"}
lanes:
  - "app/src/screens/loomwright/**"
  - "app/src/screens/settings/WorkspacesSection.tsx"
  - "app/src/screens/settings/WorkspacesSection.test.tsx"
  - "docs/evidence/lc-3-loomwright-screen.md"
external_requires:
  - "Validation 2: the installed Studio app with this repo and one other workspace saved (owner's Mac)"
```

**Subtask 1 detail (read-only; no new route, write, table, state or policy):**
- `cockpitCatalogueOf(...)` answers, per `cockpitActionsOf(contract)` entry in contract order: `name`, `kind`, `description` (a command's one-line `description` from the install's `LoomwrightContract.commands`, else null), `effect`, `exclusive`, `needs_input`, `secret_input`, `refuses`, `report`, `source`, `mode` and `forced_manual` (from `cockpitModesOf`), `last_run` (the workspace's latest `loomwright_action_runs` row for that action, or null), and `unavailable` (`singleDrainRefusal`'s `{error, message}` for an exclusive action, else null; read only, nothing started).
- each catalogue entry also carries `changes`: `changesOf(action, project)` (exported from `actions.ts`, unchanged).
- `workspaceRunningOf(...)` answers `{ loomwright: {state, run_ids} | {error, message}, sessions: [{id, agent, status}] }`: `readActiveRunState(store, path)` (`kernel/src/automate/retired-runs.ts`) run files reading `running` (lane run ids keep their `-L<n>` suffix, which the app labels as lanes), and a store query on `sessions` with the same WHERE clause `GET /status` uses in `kernel/src/api/server.ts` (`WHERE status IN ('starting', 'running') ORDER BY id`, selecting `id, agent, status, cwd`) filtered to `cwd` inside the workspace path with `isInsidePath`. Both are plain store reads, CLI-safe under `kernel/test/feature-seams.test.ts`.
- `GET /loomwright/workspaces/:id` adds `actions` (catalogue) and `running`; each overview row (`GET …/overview`) adds `running`. A workspace with no resolved contract answers `actions: []`.
- `app/src/api/contract.ts` adds `LoomwrightCatalogueEntry`, `LoomwrightWorkspaceRunning`, `running` on `LoomwrightWorkspaceOverview` and `actions` on `LoomwrightWorkspaceResponse`, mirroring the kernel exactly.

## Parallelism Analysis

### Dependency Graph
```
Subtask 1 ──→ Subtask 2
```

### File Overlap Matrix

| Group A | Group B | Overlapping Files | Serialize? |
|---------|---------|-------------------|------------|
| Subtask 1 | Subtask 2 | none (Subtask 2 reads `app/src/api/contract.ts`, does not edit it) | YES (type dependency) |

### Batch Plan
- **Batch 1:** Subtask 1
- **Batch 2:** Subtask 2 (after Subtask 1)
- **Recommended workers:** 1
- **Estimated batches:** 2

## Skill References

| Subtask | Skills |
|---------|--------|
| 1 | `skills/unit-testing/SKILL.md` |
| 2 | `skills/frontend-ui/SKILL.md`, `skills/unit-testing/SKILL.md` |

## Risk Assessment

| Risk | Impact | Mitigation |
|------|--------|------------|
| Feasibility (Phase 2.5): the kernel read projection is outside the requirement's Touches and brushes its non-goal "New kernel behaviour: everything goes through lc-2's routes" | MEDIUM | The owner ruled it in scope (2026-12-03, `## Owner decisions (Launch Pad)`). Keep Subtask 1 strictly read-only: no new route, write, table, state or policy; the Phase 4.5 review checks the diff against that line. |
| Feasibility (Phase 2.5): Validation 2's Ask janitor row is unreachable under the 18.3.0 pin (`janitor-act` `manual_only`; `janitor` `policy_blocked`) | HIGH | Cleanup's Run still shows; in 18.3.0 it answers the Manual step. The evidence file records the step unreachable with lc-2's reason, never as passed. |
| Feasibility (Phase 2.5): Validation 2 needs the installed app, two saved workspaces, screenshots and a token-spending Auto run | MEDIUM | The worker records what it can observe and marks the rest `owner-pending` with exact steps, as lc-2's evidence does; the verdict line is honest. |
| Feasibility (Phase 2.5): context-bound size (32 files) | MEDIUM | Two subtasks; pure logic in `model.ts` so components stay thin and the tests cheap. |
| D9 says hi-fi mockups precede screen code, and no cockpit mockup exists in `docs/design/mockups/`; the requirement names the phase 7 polish gate instead | MEDIUM | Build only from existing tokens and `app/src/components/`; no new visual language. Flag in the PR body that no mockup was drawn, so the owner can ask for one. |
| AC10's commands are registered only while the Loomwright screen is mounted (the existing per-screen pattern); from other screens only the shell's "Loomwright" command reaches it | LOW | Recorded in Design decisions with its revisit condition (a shell host in `App.tsx`). |
| A large board (580 items) | MEDIUM | Grouped by state with Done/Abandoned collapsed; render group counts first, rows only for open groups. |
| Report bodies are untrusted and unversioned in shape (backlog, janitor) | MEDIUM | `model.ts` reads each field defensively (`isRecord` style, as `settings/model.ts`); an unexpected shape shows "this report's shape is not understood", never a crash or an empty table. |
| `actionLink` takes a `Record<string,string>` while a signal's `resolve.args` is a word list | LOW | Pass the words as one `args` field (space-joined) and split them on the Actions area; covered by a test. |

## Configuration
- **Workers:** 1
- **Mode:** sequential
- **Estimated batches:** 2
- **Base Branch:** main
- **Split reason:** context-bound

## Handoff
```
/supervisor job: .supervisor/jobs/pending/2026-12-03-lc-3-loomwright-screen.md
```

## Outcome
- **Status:** completed
- **Completed:** 2026-12-04T02:55:00Z
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/356
- **Branch:** feature/lc-3-loomwright-screen
- **Files changed:** 35
- **Heal loop ran:** true
- **Heal decision:** PASS
- **Heal iterations:** 2
- **Red team advisory:** disabled
- **Until-mergeable dispatched:** false
- **Test guard:** armed
- **Summary:** Kernel read projection (catalogue + running on lc-2's two GETs, plus a read-only report scope field) and the Loomwright screen (overview, five tabs, Actions area, Settings readiness link, palette commands, OWNER-PENDING evidence). Phase 4.5: round 1 FAIL (3 HIGH + 1 MEDIUM fixed), round 2 PASS with 1 MEDIUM (fixed), round 3 PASS; 3 LOW dismissed below the MEDIUM floor.

## Not verified
- **App screen use of actions/running** — the screen was not built when subtask 1 finished; types only typechecked (subtask 1)
- **GET /loomwright/workspaces/:id and /overview on a running kernel with a real Loomwright 18.3.0 install** — route tests use a stand-in install (subtask 1)
- **Installed app #/loomwright overview, five tabs and Actions area** — no app window available; Validation 2 steps 1, 2, 4, 5 owner-pending (subtask 2)
- **Light/dark rendering and the phase 7 polish gate** — no local app runtime; CSS is token-only (subtask 2)
- **Settings → Workspaces readiness link in the built app (e2e)** — e2e suite not run; unit test covers it (subtask 2)
- **Janitor row run in Ask** — unreachable under the 18.3.0 pin (janitor-act manual_only) (subtask 2)
