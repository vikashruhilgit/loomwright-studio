# Supervisor Job: lc-4 — Wright uses Loomwright, and Loomwright updates reach the owner as proposals

## Environment
- **Project:** loomwright-studio (lane checkout L4 of automate-2026-12-03-162227)
- **CLAUDE.md:** ✓ Found (fresh)
- **Git:** clean (0 files), branch: main
- **GitHub CLI:** ✓ Authenticated
- **Blockers:** 0 | **Warnings:** 0
- **Source requirement:** .supervisor/requirements/lw-cockpit/2026-12-03-170300-lc-4-wright-uses-loomwright-and-loomwright-updates-reach-me-as-proposals.md
- **Base commit:** 990687b2a47b40270ccbc7ccd68da16239f9b413

## Feasibility

| # | Check | Verdict | Detail |
|---|-------|---------|--------|
| 1 | Tech Stack Compatibility | GO | Strict TypeScript + vitest in `kernel/`; no new dependency (zod, node:* only). |
| 2 | Dependency Availability | GO | lc-2's engine (`startCockpitAction`, `workspaceReportsView`, `readinessOf`, `cachedReportBodies`) and lc-1's `resolveCockpitContract` are on `main`. |
| 3 | Architecture Fit | CAUTION | The lc-2 engine is registered only inside `kernel/src/console/loomwright.ts` (`ENGINES` WeakMap, "this part contributes no tool"), so the two Wright tools need a registration seam there; Wright's tool list (`PROPOSED_ALLOWED_TOOLS`) and its past lists must grow the wa-f way; the Auto→Ask reset needs a migration because `loomwright_action_modes.set_by` is `CHECK (set_by = 'owner')`. All outside the requirement's Touches. |
| 4 | Scope vs Supervisor Capability | CAUTION | ~22 files: past the 12-file `context-bound` bound, so split into 3 subtasks. |
| 5 | Hard Blockers | GO | None. Running-system Validation 2 needs a live Wright session with a model configured; a worker records what it could run. |

**Overall Verdict:** CAUTION

## Task
**Goal:** Give Wright a bounded "Loomwright" guide section and two Wright-only cockpit tools (`kernel_loomwright_state`, `kernel_loomwright_action`), and make the version watcher diff the cockpit fields, reset broadened Auto actions to Ask, and send one notification that lists the changed workspace checklists and the affected playbooks as proposals.

**Problem Statement:**
The owner needs Wright to know what each Loomwright command is for, when to run it, and what state each project is in, and needs each Loomwright release to reach their setup and playbooks as proposals, never as silent changes.
Currently `loomwrightManifestSummary` reaches Wright's context but nothing explains the cockpit (effects, signals, modes); Wright has no way to read a project's reports/signals/readiness or to start a cockpit action; and the version note (`version-note.ts`) diffs only agents, commands, skills, result schemas, hooks and the host switch, not reports, actions, setup modules or signals.
Success looks like: Wright answers "what needs attention in <project>?" from `kernel_loomwright_state` with report ages; a cleanup ask with janitor-act set to Ask creates one card; moving between two fixture contracts that differ by one setup module and one action's effect gives one notification and resets that Auto action to Ask.

## Design decisions
- decision: How the two Wright tools in `kernel/src/loomwright/cockpit-tools.ts` reach lc-2's engine (the deps live only in `console/loomwright.ts`'s `ENGINES` WeakMap)
  chosen: a registry in `cockpit-tools.ts` (`registerCockpitToolEngine(store, engine)` / module-level `WeakMap<Store, …>`), filled by `registerLoomwrightCockpit` in `console/loomwright.ts` with the engine it already builds (overview row, workspace read, `startCockpitAction` over its `CockpitActionDeps`); with nothing registered (the `studio` CLI) both tools answer a plain `cockpit_unavailable` error result
  rejected: import `console/loomwright.ts` from `loomwright/cockpit-tools.ts` — blast radius: makes `loomwright/` depend on `console/` (whose `workspaces.ts` already imports `loomwright/readiness.ts`); a layering inversion (a design choice, not one a test pins)
  rejected: rebuild a second `CockpitActionDeps` inside the tools from `ContributedToolContext` — test cost and correctness: it would need the kernel's Wright settings, kill switch and runners a second time and could diverge from the routes' engine
  evidence: `kernel/src/console/loomwright.ts`: "So `kernel.ts` builds the deps once and registers them per store (`registerLoomwrightCockpit`, a module-level `WeakMap<Store, …>`)"; `ContributedToolContext` carries `store`, `sessions`, `sessionId`, `now` only
  revisit when: the engine moves out of `console/` into `loomwright/` (then the tools read it directly)
  status: confirmed
- decision: Where the cockpit diff and the update proposals live (`version-note.ts` is 846 lines, past the 500-line module-layout threshold)
  chosen: a new `kernel/src/loomwright/cockpit-updates.ts` holding the cockpit diff (`diffCockpitSections`), the proposal planner (changed workspace checklists, matched playbooks, broadened Auto actions) and the Auto→Ask reset write; `version-note.ts` only calls it inside `checkLoomwrightVersion`, renders its result into the note and the one notification, and gains the new Breaking kinds. `cockpit-updates.ts` reads saved workspaces and playbooks by direct read-only SQL on the store (never by importing `console/workspaces.ts` or `playbooks/`), so its imports stay inside the `loomwright/index.ts` header's list (`node:*`, siblings, the feature seam, `../notifications/record.js`, type-level modules)
  rejected: append everything to `version-note.ts` — module layout: 846 lines already, a separate concern (it reads workspaces, playbooks and modes, not just the contract)
  evidence: `wc -l kernel/src/loomwright/version-note.ts` → 846; requirement Touches names `kernel/src/loomwright/cockpit-updates.ts`
  revisit when: never for this item
  status: confirmed
- decision: How the kernel records its own Auto→Ask reset when the table only admits the owner (`set_by TEXT NOT NULL CHECK (set_by = 'owner')`)
  chosen: migration `028` rebuilds `loomwright_action_modes` with `CHECK (set_by IN ('owner', 'kernel'))` (copy rows, drop, rename, same indexes), and a new narrowing writer in `kernel/src/loomwright/actions.ts` (`resetBroadenedAutoModes(store, …)`: only `UPDATE … SET mode = 'ask', set_by = 'kernel' … WHERE mode = 'auto'`) does the reset; `cockpit-updates.ts` calls it inside `checkLoomwrightVersion`'s transaction. `actions.ts` stays the one module that writes the table, beside the owner's `setCockpitMode`
  rejected: keep `set_by = 'owner'` on the reset — it would falsely attribute a kernel write to the owner (invariant 3: the safety kernel acts, it never impersonates the owner)
  rejected: delete the row (falls back to `manual`) — contradicts the AC, which says the action "is set back to Ask"
  rejected: put the reset `UPDATE` in `cockpit-updates.ts` — breaks the one-writer pin `kernel/test/loomwright-actions.test.ts` ("actions.ts is the one kernel module that writes loomwright_action_modes"); `actions.ts` already owns the only writer, `setCockpitMode`
  evidence: `kernel/src/store/migrations/027_loomwright_cockpit.ts`: `set_by       TEXT NOT NULL CHECK (set_by = 'owner'),`; `kernel/src/loomwright/actions.ts`: `ON CONFLICT (workspace_id, action) DO UPDATE SET mode = excluded.mode, set_at = excluded.set_at, set_by = 'owner'`; `kernel/test/loomwright-actions.test.ts`: `it("actions.ts is the one kernel module that writes loomwright_action_modes"`
  revisit when: a later item gives the kernel a second reason to write a mode
  status: confirmed

## Acceptance Criteria

**Part 1: Wright**
- [ ] AC1: Given a resolved cockpit contract, when Wright's Studio guide is built (`wrightGuide` in `kernel/src/brain/guide.ts`, fed by `kernel/src/brain/context.ts`), then it contains one "### Loomwright" subsection listing each command with one line and its effect, each signal as "when you see <X>, the action is <Y>", and the modes rule (Manual returns the owner's steps and runs nothing, Ask creates a card, Auto starts the run; Wright never sets a mode or schedule). The section has its own character bound, and with the largest fixture contract (`kernel/test/fixtures/loomwright/capabilities-cockpit-full.json`) the whole Wright guide stays `<= MAX_WRIGHT_GUIDE_CHARS`, pinned in `kernel/test/brain-guide.test.ts`. The crew guide never carries the section.
- [ ] AC2: Given a registered cockpit engine, when Wright calls `kernel_loomwright_state()` (read-only), then it gets the cached overview (every saved workspace: report status and age, signal hits, readiness); with `workspace` it gets that workspace's signals, report summaries and readiness. Every report-derived value is wrapped as untrusted data (an `<untrusted-data>` block or `untrustedReportValue`), and each report carries its age so a stale one can be named.
- [ ] AC3: Given an action and a workspace, when Wright calls `kernel_loomwright_action(workspace, action, args)`, then it runs `startCockpitAction` with `startedBy: "wright"`: Manual returns the owner's steps and runs nothing (no `loomwright_action_runs` row), Ask creates the approval card, Auto starts the run; the answer carries the run id when there is one. The tool's shape has no mode or schedule field and it never calls `setCockpitMode` or `setReportSchedule`.
- [ ] AC4: Given a session whose agent is not Wright, when it calls either tool, then the call is refused (`not_lead`) and nothing runs; neither name is in any crew-grantable catalogue text, a charter (`validateCharter`) that lists either name is refused, and both are in Wright's `PROPOSED_ALLOWED_TOOLS` with the previous list appended to the past proposed lists so an unedited Wright file upgrades (the wa-f way).
- [ ] AC5: Given the Wright guide's Loomwright section, when Wright is asked about a project's Loomwright state, then the guide tells it to answer from `kernel_loomwright_state` with report ages and to offer a refresh when a report is stale (pinned as guide text in `brain-guide.test.ts`).

**Part 2: Updates**
- [ ] AC6: Given two contracts, when the version watcher diffs them, then the diff and the note cover the cockpit fields (reports, actions, setup modules, signals: added, removed, changed); a command's changed `effect` or `exclusive`, a removed report and a removed action are Breaking lines; the first sighting of a section moving from `pinned` to `contract` is noted once; and the contract schema version staying 1 raises no Breaking line.
- [ ] AC7: Given a new contract that adds an action, a report or a setup module, when the cockpit reads it, then the new entry appears with no Studio change: a new action has no mode row (so it runs as Manual), and a new setup module adds a row to every workspace's readiness checklist on its next run (verified by test against `readiness.ts`, with no change to it).
- [ ] AC8: Given an update, when the version watcher records it, then exactly one notification (`kernel:loomwright_version`) lists the workspaces whose checklist changed, each with its Setup link `#/loomwright/<workspace id>/setup`, and the playbooks whose current step text names a command or flag the update removed or changed, each with the line "Ask Wright to update this playbook". The kernel writes no playbook and no setup change for these: they are proposals only.
- [ ] AC9: Given an action whose mode is Auto and whose effect became broader (`read` < `local-write` < `outward`; an unknown effect counts as the strongest), when the update is recorded, then that mode becomes Ask with `set_by = 'kernel'` (written only by `resetBroadenedAutoModes` in `actions.ts`) in the same transaction as the notification, and the notification says so. No other mode is changed, and nothing else is applied by itself.
- [ ] AC10: Given an owner who chooses "Ask Wright to update this playbook", when Wright's thread receives that ask, then the guide's Loomwright section tells Wright to propose a new playbook version through the existing `kernel_playbook_update` draft and `kernel_playbook_dry_run` flow, which the owner approves or discards (pinned as guide text).

**Validation**
- [ ] AC11: Given the kernel, when `cd kernel && npm ci && npm test` runs, then `brain-guide.test.ts` (bound and content), `loomwright-cockpit-tools.test.ts` (no crew grant; Manual returns steps without a run; Ask creates one card; Auto starts; no mode or schedule writes), `loomwright-version-note.test.ts` (each new section, a breaking effect change, `pinned` to `contract`, the Auto-to-Ask reset, playbook matching) and `loomwright-cockpit-updates.test.ts` pass, along with the full suite.
- [ ] AC12: Given the running-system checks (Wright names janitor's actionable count and the follow-up drafts with their ages; a cleanup ask with janitor-act on Ask creates one card; switching between two fixture contracts that differ by one setup module and one action's effect gives one notification and resets that Auto action to Ask), when they are run, then a committed evidence file `docs/evidence/lc-4-wright-and-updates.md` contains the commands, outputs and a `Verdict: PASS for 2026-12-03-170300-lc-4-wright-uses-loomwright-and-loomwright-updates-reach-me-as-proposals Validation 2` line above them (or states plainly which check could not be run and why), and the PR body links to it.

## Scope widening
- kernel/src/agents/charter-files.ts
- kernel/src/agents/past-tool-lists.ts
- kernel/src/brain/context.ts
- kernel/src/brain/settings.ts
- kernel/src/console/loomwright.ts
- kernel/src/loomwright/actions.ts
- kernel/src/store/migrations/028_loomwright_mode_reset.ts
- kernel/src/store/migrations/index.ts
- kernel/test/agents-settings-upgrade.test.ts
- kernel/test/auth.test.ts
- kernel/test/brain-memory-propose.test.ts
- kernel/test/brain-skill-propose.test.ts
- kernel/test/brain-threads.test.ts
- kernel/test/brain.test.ts
- kernel/test/console-workspaces.test.ts
- kernel/test/fixtures/loomwright/capabilities-cockpit-update.json
- kernel/test/integrations-foundation.test.ts
- kernel/test/integrations-github-app-migration.test.ts
- kernel/test/integrations-github-declared.test.ts
- kernel/test/loomwright-adapter.test.ts
- kernel/test/phase-8-foundation.test.ts
- kernel/test/playbooks-target-repo.test.ts
- kernel/test/store.test.ts
- kernel/test/tool-catalogue.test.ts
- kernel/test/tools-sdk-list.test.ts
- accepted: AUT-OVERLAP 2026-12-04

## Touched-file invariants

> Grounded at base `990687b2a47b40270ccbc7ccd68da16239f9b413`. Every worker re-checks the entries for the files in its lanes before hand-back.

- **`kernel/src/brain/guide.ts`** — keep: the bound constants `export const MAX_WRIGHT_GUIDE_CHARS = 26_000;` and `export const MAX_CREW_GUIDE_CHARS = 20_000;` unchanged; `studioGuide` still dispatches on `agent === "wright" ? wrightGuide(input) : crewGuide(input)`; reuse: `clipLine` for any clipped contract text; the new input field goes on `export interface GuideInput {`; pinned by: `kernel/test/brain-guide.test.ts` (`expect(w.length).toBeLessThanOrEqual(MAX_WRIGHT_GUIDE_CHARS);`).
- **`kernel/src/brain/context.ts`** — keep: `guideSection` stays kernel text, never wrapped, and a resumed thread still omits the guide (`RESUMED_LEAD`-style line "This message continues the conversation above."); the contract is read once through the existing `readLoomwrightContract` import, and an absent/broken Loomwright leaves the Loomwright guide section out rather than throwing; mirror: `studioGuide(agent, { ...` call shape.
- **`kernel/src/loomwright/index.ts`** — keep: CLI-safe imports only (comment: "it imports only types and zod: never the Agent SDK"); `loomwrightContribution` stays the one contribution with `name: "loomwright"`, and its tools become `[capabilitiesTool, stateTool, actionTool]` in that registration order (update the header comment "contributes one tool"); pinned by: `kernel/test/feature-seams.test.ts` (`["loomwright", "notifications", "triggers", "approvals", "brain", "playbooks", "agents", "console", "integrations", "gui", "automate"]`, unchanged) and `kernel/test/loomwright-adapter.test.ts` (`expect(loomwrightContribution.tools).toEqual([capabilitiesTool]);` and the merged-names `["kernel_loomwright_capabilities"]`, test "registers its one tool") — both move to the three tools in registration order.
- **`kernel/src/console/loomwright.ts`** — keep: owner-only routes and the `503 cockpit_unavailable` answer with no engine; the engine is still built once in `registerLoomwrightCockpit` and the unregister removes the tool engine too; reuse: `overviewRow` / `cachedReportBodies` for the state tool rather than a second view; update the header comment that says this part "contributes no tool" so it stays true (the tools are the `loomwright` feature's, this part only registers the engine for them).
- **`kernel/src/features/catalogue.ts`** — keep: `TOOL_JOBS` is the closed job vocabulary (`export const TOOL_JOBS = Object.freeze(`), unchanged — both new tools declare `job: "general"` (as `kernel_loomwright_capabilities` does), no new job; `buildToolCatalogue` still lists every registered tool exactly once (the catalogue describes, it does not grant); the two Wright-only names are excluded only from the crew-grantable outputs `catalogueText` and `allowedToolsForJobs`, through one exported frozen set (`WRIGHT_ONLY_TOOLS`), never by a second list elsewhere; pinned by: `kernel/test/tool-catalogue.test.ts` (`expect(CATALOGUE.tools.map((t) => t.name)).toEqual(REGISTERED);` stays green; add the AC4 pin there: neither name in `catalogueText(CATALOGUE)` nor in `allowedToolsForJobs(CATALOGUE, ["general"])`).
- **`kernel/src/brain/settings.ts`** + **`kernel/src/agents/past-tool-lists.ts`** — keep: the upgrade rule "exactly one of the lists the kernel once proposed"; mirror: the wa-f/D52 pattern — the list before this change is appended to the past lists in the same change; pinned by: `kernel/test/brain.test.ts` (`allowed.indexOf("mcp__kernel__kernel_loomwright_capabilities") + 1`), `kernel/test/agents-settings-upgrade.test.ts`, and the "last past list" pins `kernel/test/brain-skill-propose.test.ts` (`expect(last).toHaveLength(32);`, `expect(PROPOSED_ALLOWED_TOOLS.at(-1)).toBe(FULL);`) and `kernel/test/brain-memory-propose.test.ts` (`const before = PAST_PROPOSED_TOOL_LISTS.at(-2)`, `expect(last).toHaveLength(32);`) — append the two new names at the END of `PROPOSED_ALLOWED_TOOLS` and the current 33-tool list as the new last past list; those pins move to index-from-the-start reads (or `at(-2)`/`at(-3)`) so they still describe the wa-f and D52 lists.
- **`kernel/src/agents/charter-files.ts`** — keep: `allowedTools: z.array(token(200)).max(64),` grammar; the refusal for a Wright-only name is a validation message like the existing `is not a job in the kernel's catalogue` one, never a silent drop.
- **`kernel/src/loomwright/version-note.ts`** — keep: crash safety ("the note is written before the row and never over an existing file"; the row and the notification commit in one transaction) — the Auto→Ask reset joins that same transaction; nothing from a hook's script/matcher/paths reaches the note; `escapeMarkdown`/`code` for every contract string; `MAX_NOTIFICATION_BODY` bound respected (clip with a "… more" line); the baseline observation stays silent; reuse: the `breakingLine` switch for new kinds; pinned by: `kernel/test/loomwright-version-note.test.ts`.
- **`kernel/src/loomwright/actions.ts`** — keep: it is the one kernel module that writes `loomwright_action_modes` (comment: "the one kernel module" … "that writes `loomwright_action_modes` (tested)"); `setCockpitMode` still writes `set_by = 'owner'` only; the new `resetBroadenedAutoModes` only narrows (`auto` → `ask`, `set_by = 'kernel'`) and never widens; pinned by: `kernel/test/loomwright-actions.test.ts` (`actions.ts is the one kernel module that writes loomwright_action_modes`).
- **`kernel/src/store/migrations/index.ts`** — keep: append-only migration order; pinned by the "last migration is 27 / loomwright_cockpit" pins (43 occurrences, found with `grep -rnE 'loomwrightCockpit\)|\[27, "loomwright_cockpit"\]|length: 27 \}|toBe\(27\)|, 26, 27\]' kernel/test`) in `kernel/test/auth.test.ts` (1), `kernel/test/brain-threads.test.ts` (2), `kernel/test/console-workspaces.test.ts` (3), `kernel/test/integrations-foundation.test.ts` (4), `kernel/test/integrations-github-app-migration.test.ts` (4, `expect(migrations.at(-1)).toBe(loomwrightCockpit);`), `kernel/test/integrations-github-declared.test.ts` (1), `kernel/test/phase-8-foundation.test.ts` (4), `kernel/test/playbooks-target-repo.test.ts` (3) and `kernel/test/store.test.ts` (21, incl. `expect(err.knownVersion).toBe(27);`) — every one moves to the new last migration / 28, and `store.test.ts` gains a row for the new CHECK (`'kernel'` accepted, `'wright'` still refused). The 028 copy step inserts into `loomwright_action_modes_new` (never the live table name, never via an `_old` rename), so the one-writer pin's regex (`loomwright_action_modes\b`) still finds only `actions.ts`.
- **`kernel/test/tools-sdk-list.test.ts`** — keep: every registered tool has a row (`kernel_loomwright_capabilities: [],`); add rows for the two new tools.

## Closed enumerations touched

> Sibling grep at base `990687b2`: `grep -rnF 'command_removed' --exclude=CHANGELOG.md kernel app docs` → 2 hits in 1 file. `grep -rnF "set_by = 'owner'" kernel app` → 3 hits for `loomwright_action_modes` in `kernel/src/loomwright/actions.ts` (+ the CHECK in `027_loomwright_cockpit.ts`). `grep -rnF 'kernel_loomwright_capabilities' --exclude=CHANGELOG.md kernel/src kernel/test app/src docs` → 23 hits in 13 files.

- **New Breaking kinds** (e.g. `command_effect_changed`, `command_exclusive_changed`, `report_removed`, `action_removed`; sibling: `command_removed`) — must be named in:
  - `kernel/src/loomwright/version-note.ts` — `export const BREAKING_KINDS = ["command_removed", "agent_removed", "host_switch_changed", "schema_above_known"] as const;` — extend.
  - `kernel/src/loomwright/version-note.ts` — `breakingLine` switch (`case "command_removed":`) — extend (exhaustive switch).
- **`kernel`** as a `set_by` value of `loomwright_action_modes` (sibling: `owner`):
  - `kernel/src/store/migrations/028_loomwright_mode_reset.ts` (new) — `CHECK (set_by IN ('owner', 'kernel'))` — extend.
  - `kernel/src/loomwright/actions.ts` — `set_by = 'owner'` in `setCockpitMode` — no change there: the owner's route still writes `owner`; the new `resetBroadenedAutoModes` in the same file is the only writer of `kernel` — extend (new function).
- **New tool names** `kernel_loomwright_state`, `kernel_loomwright_action` (sibling: `kernel_loomwright_capabilities`); each declares `job: "general"` from the unchanged `TOOL_JOBS` (no new job id):
  - `kernel/src/loomwright/index.ts` — `tools: Object.freeze([capabilitiesTool]),` — extend.
  - `kernel/test/loomwright-adapter.test.ts` — `expect(loomwrightContribution.tools).toEqual([capabilitiesTool]);` — extend.
  - `kernel/test/tool-catalogue.test.ts` — `const REGISTERED = [...PHASE1_TOOL_NAMES, ...SHIPPED_TOOLS.map((t) => t.name)];` — no change: derived from the shipped tools.
  - `kernel/src/brain/settings.ts` — `PROPOSED_ALLOWED_TOOLS` — extend.
  - `kernel/src/agents/past-tool-lists.ts` — past lists — extend (append the pre-change list).
  - `kernel/test/tools-sdk-list.test.ts` — `kernel_loomwright_capabilities: [],` table — extend.
  - `kernel/src/sessions/dry-run.ts` — `DRY_RUN_READ_ONLY_TOOLS` — no change: a playbook dry run never gets cockpit tools.
  - `kernel/test/brain-role-upgrade.test.ts` — role text fixture listing `kernel_loomwright_capabilities` — no change: a past role text, not a closed list.

## Pin mutations

| Pin | Mutation (one line, applied to the code the pin protects) |
|-----|-------------------------------------------------------------|
| `kernel/test/brain-guide.test.ts` — Wright guide with the full fixture cockpit stays within the bound | flip `26_000` → `2_000` in `kernel/src/brain/guide.ts` |
| `kernel/test/loomwright-cockpit-tools.test.ts` — a crew session is refused `not_lead` | delete the `not_lead` refusal line in `kernel/src/loomwright/cockpit-tools.ts` |
| `kernel/test/loomwright-cockpit-tools.test.ts` — Manual returns steps and writes no `loomwright_action_runs` row | flip `if (started.mode === "manual")` → `if (false)` in `kernel/src/loomwright/cockpit-tools.ts` (the tool then reports a run for a Manual action; the pin asserts `run: null` and zero run rows) |
| `kernel/test/loomwright-cockpit-tools.test.ts` — an Ask call creates one card and its run has `started_by = 'wright'` | flip `startedBy: "wright"` → `startedBy: "owner"` in `kernel/src/loomwright/cockpit-tools.ts` |
| `kernel/test/tool-catalogue.test.ts` — neither Wright-only name is in `catalogueText` / `allowedToolsForJobs` | delete the `WRIGHT_ONLY_TOOLS` filter line in `kernel/src/features/catalogue.ts` |
| `kernel/test/loomwright-version-note.test.ts` — a changed command effect is a Breaking line | delete `"command_effect_changed"` from `BREAKING_KINDS` in `kernel/src/loomwright/version-note.ts` |
| `kernel/test/loomwright-cockpit-updates.test.ts` — a broadened Auto action becomes Ask with `set_by = 'kernel'` | flip `SET mode = 'ask'` → `SET mode = 'auto'` in `kernel/src/loomwright/actions.ts` (the `resetBroadenedAutoModes` update) |


## File Impact Map

| Group | Files to Modify (lines at base) | Files to Create | Confidence |
|-------|----------------|-----------------|------------|
| wright (Part 1) | `kernel/src/brain/guide.ts` (413), `kernel/src/brain/context.ts` (319), `kernel/test/brain-guide.test.ts` (552 — append: the guide's own test file is the one home for its bound/content pins), `kernel/src/loomwright/index.ts` (105), `kernel/src/console/loomwright.ts` (448), `kernel/src/features/catalogue.ts` (582 — append one frozen set: the catalogue is the single authority for what a crew can be granted), `kernel/src/brain/settings.ts` (151), `kernel/src/agents/past-tool-lists.ts` (449), `kernel/src/agents/charter-files.ts` (718 — append one refusal: `validateCharter` is the single authority for charter grammar), `kernel/test/tools-sdk-list.test.ts` (434), `kernel/test/brain.test.ts` (1374 — one existing pin adjusted, no new tests), `kernel/test/agents-settings-upgrade.test.ts` (583 — one past-list row, no new tests), `kernel/test/loomwright-adapter.test.ts` (916 — the contribution pin moves to three tools, no new tests), `kernel/test/tool-catalogue.test.ts` (490 — the catalogue's own test file is the one home for the AC4 crew-text pin), `kernel/test/brain-skill-propose.test.ts` (480), `kernel/test/brain-memory-propose.test.ts` (566 — last-past-list pins re-indexed only) | `kernel/src/loomwright/cockpit-tools.ts` (the two tools + the engine registry), `kernel/test/loomwright-cockpit-tools.test.ts` | HIGH (tests: MEDIUM) |
| updates (Part 2) | `kernel/src/loomwright/actions.ts` (1075 — append one narrowing function: the single-writer authority for `loomwright_action_modes`, pinned), `kernel/src/loomwright/version-note.ts` (846 — only the call into `cockpit-updates.ts`, the new Breaking kinds and their render lines; everything else in the new module), `kernel/test/loomwright-version-note.test.ts` (945 — append only the note/notification cases the requirement names; diff and planner cases go to the new test file), `kernel/src/store/migrations/index.ts` (61), `kernel/test/integrations-github-app-migration.test.ts` (162), `kernel/test/store.test.ts` (2438 — 21 version pins moved to 28, one CHECK row added; the store's own test file is the one home), `kernel/test/auth.test.ts` (1300), `kernel/test/brain-threads.test.ts` (921), `kernel/test/console-workspaces.test.ts` (504), `kernel/test/integrations-foundation.test.ts` (968), `kernel/test/integrations-github-declared.test.ts` (694), `kernel/test/phase-8-foundation.test.ts` (724), `kernel/test/playbooks-target-repo.test.ts` (333) — these seven only move last-migration pins, no new tests | `kernel/src/loomwright/cockpit-updates.ts` (cockpit diff, proposal planner, Auto→Ask reset), `kernel/src/store/migrations/028_loomwright_mode_reset.ts`, `kernel/test/loomwright-cockpit-updates.test.ts`, `kernel/test/fixtures/loomwright/capabilities-cockpit-update.json` (the second fixture: `capabilities-cockpit-full.json` plus one setup module and one action with a broader effect) | HIGH |
| evidence | — | `docs/evidence/lc-4-wright-and-updates.md` | HIGH |

**Total estimated files:** 29 modify + 7 create

## Subtask Structure

| # | Title | Acceptance Criteria Subset | Est. Files (modify/create) | Skills | Status |
|---|-------|---------------------------|---------------------------|--------|--------|
| 1 | Wright's Loomwright guide section and the two Wright-only cockpit tools | AC1, AC2, AC3, AC4, AC5, AC10, AC11 (Part 1 tests) | 16 modify, 2 create | `skills/unit-testing/SKILL.md` | LAUNCHABLE |
| 2 | Cockpit diff in the version note, update proposals, Auto→Ask reset | AC6, AC7, AC8, AC9, AC11 (Part 2 tests) | 13 modify, 4 create | `skills/unit-testing/SKILL.md`, `skills/error-handling/SKILL.md` | LAUNCHABLE |
| 3 | Running-system evidence | AC12 | 0 modify, 1 create | — | BLOCKED (by #1, #2) |

### Subtask Contracts

```yaml
# Subtask 1
provides:
  - {kind: "file", path: "kernel/src/loomwright/cockpit-tools.ts"}
  - {kind: "symbol", path: "kernel/src/loomwright/cockpit-tools.ts", name: "registerCockpitToolEngine"}
  - {kind: "symbol", path: "kernel/src/loomwright/cockpit-tools.ts", name: "kernel_loomwright_state"}
  - {kind: "symbol", path: "kernel/src/loomwright/cockpit-tools.ts", name: "kernel_loomwright_action"}
  - {kind: "symbol", path: "kernel/src/brain/guide.ts", name: "### Loomwright"}
  - {kind: "symbol", path: "kernel/src/brain/settings.ts", name: "mcp__kernel__kernel_loomwright_state"}
  - {kind: "file", path: "kernel/test/loomwright-cockpit-tools.test.ts"}
requires: []
lanes:
  - "kernel/src/brain/guide.ts"
  - "kernel/src/brain/context.ts"
  - "kernel/test/brain-guide.test.ts"
  - "kernel/src/loomwright/index.ts"
  - "kernel/src/loomwright/cockpit-tools.ts"
  - "kernel/test/loomwright-cockpit-tools.test.ts"
  - "kernel/src/console/loomwright.ts"
  - "kernel/src/features/catalogue.ts"
  - "kernel/src/brain/settings.ts"
  - "kernel/src/agents/past-tool-lists.ts"
  - "kernel/src/agents/charter-files.ts"
  - "kernel/test/tools-sdk-list.test.ts"
  - "kernel/test/brain.test.ts"
  - "kernel/test/agents-settings-upgrade.test.ts"
  - "kernel/test/loomwright-adapter.test.ts"
  - "kernel/test/tool-catalogue.test.ts"
  - "kernel/test/brain-skill-propose.test.ts"
  - "kernel/test/brain-memory-propose.test.ts"
external_requires: []

# Subtask 2
provides:
  - {kind: "file", path: "kernel/src/loomwright/cockpit-updates.ts"}
  - {kind: "symbol", path: "kernel/src/loomwright/cockpit-updates.ts", name: "diffCockpitSections"}
  - {kind: "symbol", path: "kernel/src/loomwright/version-note.ts", name: "command_effect_changed"}
  - {kind: "symbol", path: "kernel/src/loomwright/actions.ts", name: "resetBroadenedAutoModes"}
  - {kind: "file", path: "kernel/src/store/migrations/028_loomwright_mode_reset.ts"}
  - {kind: "file", path: "kernel/test/loomwright-cockpit-updates.test.ts"}
  - {kind: "file", path: "kernel/test/fixtures/loomwright/capabilities-cockpit-update.json"}
requires: []
lanes:
  - "kernel/src/loomwright/actions.ts"
  - "kernel/src/loomwright/version-note.ts"
  - "kernel/src/loomwright/cockpit-updates.ts"
  - "kernel/test/loomwright-version-note.test.ts"
  - "kernel/test/loomwright-cockpit-updates.test.ts"
  - "kernel/src/store/migrations/028_loomwright_mode_reset.ts"
  - "kernel/src/store/migrations/index.ts"
  - "kernel/test/integrations-github-app-migration.test.ts"
  - "kernel/test/store.test.ts"
  - "kernel/test/auth.test.ts"
  - "kernel/test/brain-threads.test.ts"
  - "kernel/test/console-workspaces.test.ts"
  - "kernel/test/integrations-foundation.test.ts"
  - "kernel/test/integrations-github-declared.test.ts"
  - "kernel/test/phase-8-foundation.test.ts"
  - "kernel/test/playbooks-target-repo.test.ts"
  - "kernel/test/fixtures/loomwright/capabilities-cockpit-update.json"
external_requires: []

# Subtask 3
provides:
  - {kind: "file", path: "docs/evidence/lc-4-wright-and-updates.md"}
requires:
  - {from: "1", kind: "file", path: "kernel/src/loomwright/cockpit-tools.ts"}
  - {from: "2", kind: "file", path: "kernel/src/loomwright/cockpit-updates.ts"}
lanes:
  - "docs/evidence/lc-4-wright-and-updates.md"
external_requires:
  - "a live Studio kernel with Wright's model set, for the chat checks of Validation 2"
```

## Parallelism Analysis

### Dependency Graph
```
Subtask 1 ──→ Subtask 3
Subtask 2 ──→ Subtask 3
```

### File Overlap Matrix

| Group A | Group B | Overlapping Files | Serialize? |
|---------|---------|-------------------|------------|
| Subtask 1 | Subtask 2 | none (Subtask 2 imports `cockpit-updates.ts` directly from `version-note.ts`; it does not edit `loomwright/index.ts`) | NO |
| Subtask 1 | Subtask 3 | none | YES (requires) |
| Subtask 2 | Subtask 3 | none | YES (requires) |

### Batch Plan
- **Batch 1:** Subtask 1, Subtask 2 (parallel)
- **Batch 2:** Subtask 3 (after 1 and 2)
- **Recommended workers:** 2
- **Estimated batches:** 2

## Skill References

| Subtask | Skills |
|---------|--------|
| 1 | `skills/unit-testing/SKILL.md` |
| 2 | `skills/unit-testing/SKILL.md`, `skills/error-handling/SKILL.md` |
| 3 | — |

## Risk Assessment

| Risk | Impact | Mitigation |
|------|--------|------------|
| Feasibility (Phase 2.5): the guide crowds out memory or breaks `MAX_WRIGHT_GUIDE_CHARS` (Wright's guide is already long) | HIGH | Give the Loomwright section its own bound (a `MAX_LOOMWRIGHT_GUIDE_CHARS` with a "(N more)" line), pin it with the full fixture contract; never raise `MAX_WRIGHT_GUIDE_CHARS` silently — if it must move, say so in the PR. |
| Feasibility (Phase 2.5): files outside the requirement's Touches (registration seam, Wright tool list, charter refusal, migration, pins) | MEDIUM | Recorded in `## Scope widening` (pending-coordinator); each is the minimum the AC needs. |
| Invariant 3/1: a tool or the update path widens what runs | HIGH | The action tool only calls `startCockpitAction` (modes are the owner's); the only kernel write to a mode is the narrowing Auto→Ask; playbooks and setup are never changed by the update path. Tests assert no `setCockpitMode`/`setReportSchedule` call and no playbook write. |
| Report bodies and contract text are untrusted | HIGH | Wrap every report value (`untrustedReportValue` / `<untrusted-data>`); `escapeMarkdown` contract strings in the note; never put a report value into an invocation. |
| Playbook matching false positives (a step text that merely mentions a command) | LOW | Accepted by the requirement: a false match costs one dismissed suggestion. Match whole command tokens (`/loomwright:<name>` and removed/changed `--flag`s). |
| Migration 028 rebuild of `loomwright_action_modes` on a live data dir | MEDIUM | Copy-drop-rename in one transaction, same indexes and FKs; a test opens a 027 store with rows and checks they survive. |
| The notification's links are plain hashes in the body: the app's menubar opens `kernel:<reason>` notifications in place (`app/src/screens/menubar/links.ts`), and the composer hand-off for "Ask Wright to update this playbook" is app work | MEDIUM | Kernel side ships the exact link text and line; the app affordance is left to a follow-up and named in the PR body, not built here (Touches is kernel-only). |
| Running-system Validation 2 needs a live Wright with a model | MEDIUM | Subtask 3 records what it ran; anything it could not run is stated plainly in the evidence file, never claimed. |

## Configuration
- **Workers:** 2
- **Mode:** parallel
- **Estimated batches:** 2
- **Base Branch:** main
- **Split reason:** context-bound

## Handoff
```
/supervisor job: .supervisor/jobs/pending/2026-12-03-lc-4-wright-loomwright-and-updates.md
```

## Outcome
- **Status:** completed_with_escalation
- **Completed:** 2026-12-04T03:08:03Z
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/357
- **Branch:** feature/lc-4-wright-loomwright-and-updates
- **Files changed:** 44
- **Heal loop ran:** true
- **Heal decision:** ESCALATED
- **Heal iterations:** 2
- **Heal reason:** needs_human
- **Heal remaining issues:** 1
- **Red team advisory:** disabled
- **Until-mergeable dispatched:** false
- **Test guard:** unarmed (marker_missing)
- **Summary:** lc-4 shipped. Part 1: Wright's Loomwright guide section, plus kernel_loomwright_state and kernel_loomwright_action, which are Wright-only. Part 2: the version watcher diffs the cockpit, writes one proposals notification, and resets Auto to Ask (migration 028). Heal round 1 fixed the state tool cutting off signal values, plus two out-of-date docs (ced2295c). Round 2 fixed an Auto setting surviving an action's remove-then-return (ddee8fc1). Round 3 was a reviewer PASS with one MEDIUM finding escalated for the owner's ruling: the reconsent rule is wider than AC9's "No other mode is changed". The supervisor chose not to run a third fix round, which would never have been re-reviewed. Validation 2 evidence: NOT PASS (check 3 passed; check 1 not re-walked on janitor after the fix; check 2 unreachable under 18.3.0). Gates: rules none, CI green, 6065 tests pass. Risk classification: high_risk (migrations, size).

## Not verified
- **live kernel fixture-contract switch (AC12)** — covered by subtask 3's in-process walk (subtask 2)
- **app handling of Setup links / Ask Wright line** — this item changes only the kernel (subtask 2)
- **kernel_loomwright_state / kernel_loomwright_action in a live Wright session** — no model or API key (subtask 1)
- **Wright chat with a real model** — no API key; the owner's data dir and Keychain were deliberately left alone (subtask 3)
- **live "Ask Wright to update this playbook" notification line** — no matching playbook in the walk's data dir; unit-tested only (subtask 3)
