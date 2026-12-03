# Supervisor Job: lc-1 — Studio reads the Loomwright cockpit contract and has its seams

## Environment
- **Project:** ~/Documents/work/AI/loomwright-studio-lanes/automate-2026-12-03-162227/L1 (lane L1 of `automate-2026-12-03-162227`, `--parallel 2`)
- **CLAUDE.md:** ✓ Found (fresh: names phase 8, D42, the kernel test command)
- **Git:** clean (0 files), branch: main
- **GitHub CLI:** ✓ Authenticated
- **Blockers:** 0 | **Warnings:** 1 (the source requirement lives under gitignored `.supervisor/`, so its provenance is unverified)
- **Source requirement:** .supervisor/requirements/lw-cockpit/2026-12-03-170000-lc-1-studio-reads-the-loomwright-cockpit-contract-and-has-its-seams.md
- **Base commit:** 58eaf5f0fa6b166d42597b1e894858992edfe446

## Feasibility

| # | Check | Verdict | Detail |
|---|-------|---------|--------|
| 1 | Tech Stack Compatibility | GO | Strict TypeScript kernel (vitest, better-sqlite3) and a React + Vite app (vitest). Everything here is TS in existing packages. |
| 2 | Dependency Availability | GO | No new dependency. Logging reuses the kernel's `warn` dep idiom, and routing reuses the app's hash routing (`screenForHash` in `app/src/App.tsx`). |
| 3 | Architecture Fit | GO | Fits D32 (Studio reads `capabilities.json`, never Loomwright's files), the console-part seam (`kernel/src/console/types.ts` `ConsolePart`), append-only migrations, and screens discovered by `import.meta.glob`. |
| 4 | Scope vs Supervisor Capability | CAUTION | About 48 files in two independent halves (contract and seams), so it splits in two (genuine-parallelism, zero file overlap). |
| 5 | Hard Blockers | CAUTION | Files outside Touches: migration 27 breaks 8 test files that pin "last migration = 26" (besides `store.test.ts`), and the new sidebar entry breaks `App.test.tsx`, `frame.test.tsx` and three e2e specs (`app/e2e/smoke.spec.ts`, `shell.spec.ts`, `keyboard.spec.ts`), and needs a glyph in `Sidebar.tsx`. The new PUT route breaks `app/src/api/contract.test.ts`'s PUT pin, and the Validation 2 evidence file is a new `docs/evidence/` file. These are recorded under `## Scope widening` for the coordinator. |

**Overall Verdict:** CAUTION

## Task
**Goal:** Studio parses the optional cockpit fields of Loomwright's `capabilities.json` (with a pinned 18.3.0 fallback table), documents them and D53, and lays down the cockpit's store tables, `501 not_built` console route stubs and app screen skeleton.

**Problem Statement:**
The owner needs Studio to read what each Loomwright command changes, which read-only reports and guarded actions exist, how setup is checked, and which signals say what to run when, so that the cockpit is built from what the installed Loomwright declares.
Today the 18.3.0 contract gives each command only `name` and `description`, declares no reports, and has no single setup status. The cockpit engine (lc-2) and screens (lc-3) have no parsed source and no store, routes or screen to build on.
Success: with 18.3.0 active, `kernel_loomwright_capabilities` lists six reports and four signals as `pinned`, a full fixture resolves as `contract`, `GET /loomwright/overview` answers `501 not_built`, and the app shows a "Loomwright" sidebar entry.

## Design decisions
- decision: where the cockpit field parsers, the pinned 18.3.0 table and section resolution live
  chosen: one new module `kernel/src/loomwright/cockpit-contract.ts` (types, `parseCockpitFields`, `PINNED_COCKPIT_CONTRACTS`, `resolveCockpitContract`), called from `parseLoomwrightContract` in `contract.ts`
  rejected: appending to `contract.ts`. It is a separate concern (optional, drop-not-throw parsing against `contract.ts`'s throw-on-invalid rules), and contract.ts is already 374 lines (module layout).
  rejected: a separate `pinned-cockpit.ts`. It is outside Touches (blast radius).
  evidence: Touches names `kernel/src/loomwright/cockpit-contract.ts`; its script containment reuses `kernel/src/protected-paths.ts:152` `export function isInsideResolved(path: string, root: string)` (symlink-resolving, "a written path inside `root` through a symlink to elsewhere is not inside here"), never a hand-rolled `startsWith(install + sep)`; `contract.ts` header: "A missing, unreadable, malformed or too-old contract is a `LoomwrightContractError`"
  revisit when: the pinned table grows past one version or passes about 150 lines
  status: confirmed
- decision: how a dropped entry or field is "logged"
  chosen: the kernel's existing `warn` dependency idiom, a `warn?: (line: string) => void` defaulting to `(line) => void process.stderr.write(`${line}\n`)`, plus a `dropped: readonly string[]` list on the parsed cockpit contract so tests and callers can see each drop
  rejected: a new logging library. It isn't in the manifest (lockfile axis).
  rejected: throwing `LoomwrightContractError`. The requirement forbids it.
  evidence: `kernel/src/console/output.ts:423` `const warn = deps.warn ?? ((line: string) => void process.stderr.write(`${line}\n`));` and `kernel/src/service/launchd.ts:454`, same idiom
  revisit when: the kernel gains a shared logger module
  status: confirmed
- decision: how the cockpit's route stubs are served
  chosen: a new console part `kernel/src/console/loomwright.ts` (`loomwrightPart: ConsolePart`) appended to `CONSOLE_PARTS` in `kernel/src/console/index.ts`, following `workspacesPart`
  rejected: a new top-level feature contribution. It would add a `SHIPPED_CONTRIBUTIONS` entry outside Touches and break the console's one-part-per-sub-file pattern.
  evidence: `kernel/src/console/index.ts`: `export const CONSOLE_PARTS: readonly ConsolePart[] = Object.freeze([eventsPart, outputPart, controlPart, pausePart, threadsPart, workspacesPart, awayPart]);`
  revisit when: the cockpit needs handlers or due work no console part may own
  status: confirmed
- decision: how the screen's deep-link routes are parsed and built
  chosen: a screen-local `app/src/screens/loomwright/route.ts` (`parseLoomwrightHash`, `actionLink`) reading `window.location.hash`. The shell's `screenForHash` already maps every `#/loomwright…` hash to the screen by its first segment.
  rejected: a router library (react-router). It isn't in `app/package.json` (lockfile axis), and App.tsx's hash routing would need rewiring outside Touches.
  evidence: `app/src/App.tsx` `const id = /^#\/([a-z][a-z0-9-]*)/.exec(hash)?.[1];`; `grep router app/package.json` finds no hits
  revisit when: a second screen needs nested routes
  status: confirmed
- decision: where the three cockpit tables are created
  chosen: one new append-only migration file `kernel/src/store/migrations/027_loomwright_cockpit.ts` (`loomwrightCockpit`), following `024_saved_workspaces.ts` (`CREATE TABLE IF NOT EXISTS`, no trigger, no `events` change), appended to `migrations` in `index.ts`
  rejected: adding the tables to an existing migration. "Append only; never edit a shipped one." (`kernel/src/store/migrations/index.ts`; blast radius, reversibility)
  rejected: three separate migrations. The requirement asks for "One migration (the next free version)" (blast radius).
  evidence: `kernel/src/store/migrations/024_saved_workspaces.ts` `CREATE TABLE IF NOT EXISTS saved_workspaces (`; origin/main's last migration is `026_auth_provider_rejection.ts`
  revisit when: another branch lands migration 27 first (then take the next free number)
  status: confirmed
- decision: where the screen skeleton lives
  chosen: a new screen folder `app/src/screens/loomwright/` exporting `screen: ScreenDefinition` from `index.tsx`, with one component file per tab and the Actions area, found by the shell's `import.meta.glob`
  rejected: adding tabs inside an existing screen (Tasks or Settings). The requirement names its own sidebar entry and `#/loomwright` routes, which needs a screen of its own (fits the stack).
  evidence: `app/src/screens/types.ts` "The shell discovers every `src/screens/<id>/index.tsx` on its own"; `app/src/App.tsx` `import.meta.glob<ScreenModule>("./screens/*/index.tsx", { eager: true })`
  revisit when: the cockpit is folded into another screen by an owner decision
  status: confirmed

## Acceptance Criteria

**Part 1: the contract (Subtask 1)**
- [ ] AC1: Given the new doc `docs/architecture/loomwright-contract-v2.md`, when it is read, then it records every optional field Studio reads, each with type, meaning and a JSON example:
  - `commands[].effect` (`read`|`local-write`|`outward`), `exclusive` (bool, one run per checkout), `interactive` (bool) and the existing `needs`;
  - `reports[]`: `name`, `script` (install-relative), `args` (string[]), `schema_version`, `typical_seconds`, `host_mode_safe`, `scope`;
  - `actions[]`: `name`, `report` (whose row ids it takes), `script`, `args` (a template), `effect`, `manual_only`, `never_from_host`, `needs_input` (field names), `refuses` (one line);
  - `setup`: `report` (the status report), `modules[]` each with its `fix`, `needs_owner_input` and `input_is_secret`;
  - `signals[]`: `id`, `report`, `field` (a JSON pointer), `op` + `value`, `severity` (`info`|`attention`|`blocked`), `resolve` (`{action|command, args}`), `explain` (one line).

  The doc states that every field is optional, that `contract_schema_version` stays 1, and that the names follow the owner's Loomwright PR A/B and are updated when that PR merges. `docs/architecture/loomwright.md` links to it from `## The contract` and its `kernel_loomwright_capabilities` section describes the new output keys.
- [ ] AC2: Given `docs/DECISIONS.md`, when read, then a row **D53** (after D52) says two things:
  - the kernel runs a declared report as a plain read-only subprocess (no Claude session, no tokens), by exact path under the active install, never a path from a charter or a report;
  - every write runs as a kernel-launched session or as a declared guarded action script.

  The row names 23s (`kernel/src/loomwright/attempt-leftovers.ts`, `readJanitor` / `actJanitor`) as prior art.
- [ ] AC3: Given a contract carrying the optional fields, when `readLoomwrightContract` parses it, then each field present and well typed lands on the parsed contract. A wrong-typed entry or field is dropped and logged (a `warn` line plus a `dropped` note), never a `LoomwrightContractError`. A `script` that is absolute, contains a `..` segment, or for which `isInsideResolved(resolve(install, script), install)` (the kernel's existing containment check, `kernel/src/protected-paths.ts`, which follows symlinks) is false is dropped. The cockpit code adds no second containment check. Contracts without the fields parse exactly as today, apart from the new key(s) on the result. An absent optional field adds no key to a command entry, so `kernel/test/job-needs.test.ts`'s `Object.keys(c).sort()` pin on contract command entries stays `["description", "name"]` for a contract without them.
- [ ] AC4: Given an install whose contract is `plugin_version: "18.3.0"` with no cockpit fields, when the cockpit contract is resolved (`resolveCockpitContract`), then it comes from `PINNED_COCKPIT_CONTRACTS["18.3.0"]`:
  - the six reports `backlog` (`scripts/automate-helpers.sh backlog --json`), `janitor` (`scripts/janitor-report.sh --json`), `feature-scorecard` (`scripts/build-feature-scorecard.sh --json`), `curation-status` (`scripts/curation-status.sh status --json`), `machine-load` (`scripts/machine-load.sh --json`) and `loop-evidence` (`scripts/build-loop-evidence.sh --jsonl`), each with `host_mode_safe: "unknown"`;
  - the action `janitor-act` (`scripts/janitor-report.sh` with args `act --confirm <ids>`, report `janitor`);
  - every 18.3.0 command's `effect` and `exclusive`, read from that command's doc in the 18.3.0 install's `commands/` (one source comment per entry), with `/propose` as `local-write`;
  - four signals: janitor `/summary/actionable` `gt 0`, backlog `/stale_runs` `non_empty`, backlog `/totals/unknown` `gt 0`, backlog `/totals/follow_up` `gt 0`.

  Every entry carries `source: "pinned"`. A section the contract declares (its key present) comes from the contract alone, every entry `source: "contract"`, with no merge from the pinned table. A version with no pinned row and no declared fields resolves to empty sections.
- [ ] AC5: Given a session whose recorded install is 18.3.0, when `kernel_loomwright_capabilities` runs, then its output adds:
  - a new key `command_effects`: one `{name, effect, exclusive, source}` per command (`effect`/`exclusive` null when unknown), leaving the existing `commands` entries as `{name, description}`;
  - new keys `reports`, `actions`, `setup_modules` and `signals` as `{name, source}` lists (`{id, source}` for signals).

  Every existing key keeps its value, and no `script`/`args` path reaches the model beyond `install_path`.
- [ ] AC6: Given the fixtures `kernel/test/fixtures/loomwright/capabilities-cockpit-full.json`, `-partial.json` and `-bad.json`, when `cd kernel && npm test` runs, then tests in a new `kernel/test/loomwright-cockpit-contract.test.ts` pin four cases:
  - 18.3.0 resolves to `pinned`;
  - the full fixture resolves to `contract`;
  - the partial fixture (only `reports`) gives contract reports with no pinned merge, and pinned commands/signals only where the contract leaves the section undeclared;
  - wrong-typed entries and the absolute, `..` and symlink-escaping scripts are dropped with a `warn` line and no throw.

  `kernel/test/loomwright-adapter.test.ts`'s key pins (`Object.keys(contract)`, `Object.keys(caps)`) are updated.

**Part 2: the seams (Subtask 2)**
- [ ] AC7: Given a fresh or upgraded store, when migrations run, then migration **27** `loomwright_cockpit` (`kernel/src/store/migrations/027_loomwright_cockpit.ts`, the next free version; origin/main's last is 26) creates three tables with `CREATE TABLE IF NOT EXISTS`, no SQL trigger and no `events` change:
  - `loomwright_report_results` (workspace_id, report, source, plugin_version, started_at, finished_at, status CHECK in `ok`/`failed`/`timeout`/`unreadable`, reason (clipped), result_path);
  - `loomwright_action_modes` (workspace_id, action, mode CHECK in `manual`/`ask`/`auto`, set_at, set_by CHECK `owner`; PK workspace_id+action);
  - `loomwright_action_runs` (id, workspace_id, action, args, started_by CHECK in `owner`/`wright`/`signal`, mode_at_start, approval_id, session_id, status, outcome, started_at, finished_at).

  A store helper (in the migration file's doc or a store accessor) documents that an absent mode reads as `manual`. `kernel/test/store.test.ts` pins the three tables, their CHECKs, a re-run, and the version lists ending in 27. Every other "last migration = 26" pin reads 27, including the `Array.from({ length: 26 }, …)` version-list pins (`grep -rnE 'length: 26|toBe\(26\)' kernel/test`).
- [ ] AC8: Given the console contribution, when the kernel serves the API, then a `loomwright` console part answers each of these routes with `501 {error: "not_built", message}` behind the bearer token:
  - `GET /loomwright/overview`
  - `GET /loomwright/workspaces/:id`
  - `POST /loomwright/workspaces/:id/refresh`
  - `GET /loomwright/workspaces/:id/modes`
  - `PUT /loomwright/workspaces/:id/modes`
  - `POST /loomwright/workspaces/:id/actions/:action/start`
  - `GET /loomwright/action-runs/:id`

  Their typed request/response shapes and `CONTRACT_ROUTES` entries (origin `lc-1`) are in `app/src/api/contract.ts`. `kernel/test/console-contract.test.ts` and `kernel/test/console-foundation.test.ts` pin them, and `app/src/api/contract.test.ts`'s PUT pin includes `PUT /loomwright/workspaces/:id/modes lc-1`.
- [ ] AC9: Given the app, when it renders, then `app/src/screens/loomwright/` provides five things:
  - a sidebar entry "Loomwright" (with a glyph in `Sidebar.tsx`'s `NAV_GLYPHS`, no shortcut);
  - routes `#/loomwright` and `#/loomwright/<workspace id>[/<tab>][?action=<name>]` parsed by `route.ts`;
  - a `ProjectTabs` shell with Backlog, Runs, Cleanup, Setup and Insights tabs and an Actions area, each its own component file showing one "not built yet" line;
  - an `actionLink(workspace, action, args?)` helper producing `#/loomwright/<id>/actions?action=<name>[&…]`, URL-encoded;
  - tests (`route.test.ts`, a render test) passing in `cd app && npm test`, with `App.test.tsx`'s and `frame.test.tsx`'s sidebar lists updated to twelve entries. The e2e sidebar pins `app/e2e/smoke.spec.ts` (ordered labels), `app/e2e/shell.spec.ts` (`NAV_LABELS`, and "one divider, between Integrations and Tasks" still holds) and `app/e2e/keyboard.spec.ts` (`toHaveCount(11)` → 12, and the keymap's screens table lists Loomwright as `none`) are updated, and `cd app && npm run e2e` passes for those three specs.
- [ ] AC10 (Validation 2, running system): Given 18.3.0 is the active install, when the checks run, then a committed evidence file `docs/evidence/lc-1-loomwright-cockpit.md` contains the commands and their output for three checks:
  - `loomwrightCapabilities(readLoomwrightContract(<the real 18.3.0 install, home path written as /Users/<name>/…>))` listing the six reports and four signals as `pinned`;
  - a `GET /loomwright/overview` against a running kernel built from this branch answering `501 not_built`;
  - the app showing the Loomwright sidebar entry.

  The `Verdict: PASS for 2026-12-03-170000-lc-1-studio-reads-the-loomwright-cockpit-contract-and-has-its-seams Validation 2` line (column 0, outside any fence) goes above the output, and only when all three were observed. The PR body links to the file.


## Scope widening
- app/src/App.test.tsx
- app/e2e/smoke.spec.ts
- app/e2e/shell.spec.ts
- app/e2e/keyboard.spec.ts
- app/src/api/contract.test.ts
- app/src/shell/Sidebar.tsx
- app/src/shell/frame.test.tsx
- docs/evidence/lc-1-loomwright-cockpit.md
- kernel/test/auth.test.ts
- kernel/test/brain-threads.test.ts
- kernel/test/console-workspaces.test.ts
- kernel/test/integrations-foundation.test.ts
- kernel/test/integrations-github-app-migration.test.ts
- kernel/test/integrations-github-declared.test.ts
- kernel/test/loomwright-cockpit-contract.test.ts
- kernel/test/phase-8-foundation.test.ts
- kernel/test/playbooks-target-repo.test.ts
- accepted: LP-SCOPE 2026-12-03

## Configuration
- **Base Branch:** main
- **Mode:** parallel
- **Split reason:** genuine-parallelism
- **Workers:** 2

## Touched-file invariants
Stamped at Base commit 58eaf5f0fa6b166d42597b1e894858992edfe446.

- `kernel/src/loomwright/contract.ts` must keep two rules:
  - "nothing is spread from the raw JSON, so unknown fields at every level are dropped, never an error". New fields are built field by field.
  - It "Imports only `node:*`, the dependency-free credential list and the dependency-free list of the kernel's own session variables (the `studio` CLI loads this module)". `cockpit-contract.ts` must likewise import only `node:*`, its siblings and `../protected-paths.js` (node-only: `import { realpathSync } from "node:fs";`, `node:path`), so `contract.ts` may import it.

  Every existing throw (`contract_invalid` …) stays unchanged, and the new fields never throw. Pinned by `kernel/test/loomwright-adapter.test.ts` (`expect(Object.keys(contract)).toEqual([`).
- `kernel/src/loomwright/capabilities.ts` must keep "built field by field from the parsed contract, so nothing a hook does (its script, matcher, writes) and nothing about how the contract was built (`generated_by`) ever reaches a model". The cockpit additions expose names, ids, effects and sources only, never `script`/`args`. Pinned by `kernel/test/loomwright-adapter.test.ts` (`expect(Object.keys(caps)).toEqual([`).
- `kernel/src/store/migrations/index.ts`: "Every migration, in ascending version order. Append only; never edit a shipped one." Append `loomwrightCockpit` after `authProviderRejection`. Every new migration follows `024_saved_workspaces.ts`: "Does not touch `events` or its triggers. Creates no SQL trigger: the integrity check refuses any trigger the kernel does not list. Safe to re-run: `CREATE TABLE IF NOT EXISTS`."
- `kernel/src/console/index.ts`: "The `studio` CLI loads it, so it imports only types, the feature seam and its own parts: never the Agent SDK, the session manager or `kernel.ts` (`kernel/test/feature-seams.test.ts` pins the registry's module graph)". `console/loomwright.ts` imports only types and `./types.js`. Update the header's part list ("Today all seven parts are filled") and `CONSOLE_PARTS`.
- `app/src/api/contract.ts`: each `CONTRACT_ROUTES` entry is one line, which `kernel/test/console-contract.test.ts` reads (`const ENTRY_LINE = /^\{ method: "([A-Z]+)", path: "([^"]+)", origin: "([a-z0-9-]+)" \},$/;`). The `RouteOrigin` union gains `"lc-1"`, and the route type map gains the seven routes.
- `app/src/shell/Sidebar.tsx`: "glyph per screen is a map here, keyed by screen id; no screen folder changes for glyphs" (`NAV_GLYPHS`). `frame.test.tsx` requires "every entry has a decorative glyph".
- `app/src/screens/types.ts` (read, not modified): "The shell discovers every `src/screens/<id>/index.tsx` on its own". The screen exports `screen: ScreenDefinition` with `id: "loomwright"`.

## Closed enumerations touched
- `grep -rnF '"p8-item-18"' app/src/api/contract.ts kernel/test/console-contract.test.ts`. A new origin `lc-1` must join the `RouteOrigin` union (`app/src/api/contract.ts`) and the test's `EXPECTED_ROUTES` list.
- `grep -rnF '"PUT /away d51"' app/src` finds `app/src/api/contract.test.ts` (closed PUT list). Add `"PUT /loomwright/workspaces/:id/modes lc-1"`.
- `grep -rnF '[26, "auth_provider_rejection"]' kernel/test` finds 7 widened test files plus `store.test.ts`, and `grep -rnE 'length: 26|toBe\(26\)' kernel/test` finds `integrations-github-app-migration.test.ts:75`, `integrations-github-declared.test.ts:219`, `phase-8-foundation.test.ts:648`, `playbooks-target-repo.test.ts:121` and `store.test.ts:1957`. Each becomes `[27, "loomwright_cockpit"]` / `length: 27` / `toBe(27)`, and the version arrays gain `27`.
- `grep -rnF '"Budget & audit"' app/src app/e2e` finds the closed sidebar label lists in `app/src/App.test.tsx`, `app/src/shell/frame.test.tsx`, `app/e2e/smoke.spec.ts` and `app/e2e/shell.spec.ts` (`NAV_LABELS`), plus `app/e2e/keyboard.spec.ts:263` `toHaveCount(11)`. Each gains "Loomwright" at its `nav.order` (6.5, between Tasks and Playbooks, after the Integrations divider).

## Pin mutations
- cockpit test "18.3.0 resolves pinned": delete the `"18.3.0"` key from `PINNED_COCKPIT_CONTRACTS` and it must turn red.
- cockpit test "declared section, no merge": change resolution to concatenate pinned reports after contract reports and it must turn red.
- cockpit test "escaping script dropped": remove the `..`/outside-install check and it must turn red, and replace `isInsideResolved` with a text-only prefix check and the symlink-escape case must turn red.
- store test "three cockpit tables": drop `loomwright_action_runs` from the migration's SQL and it must turn red.
- console-foundation test: remove `loomwrightPart` from `CONSOLE_PARTS` and it must turn red.
- console-contract test: remove `PUT /loomwright/workspaces/:id/modes` from `loomwrightPart`'s routes and it must turn red (served-by check), and drop its `EXPECTED_ROUTES` line and it must turn red (list equality).
- app contract test: drop the `PUT /loomwright/workspaces/:id/modes` entry from `CONTRACT_ROUTES` and the PUT-list pin must turn red.
- console route test: make a stub answer 200 instead of 501 and the `not_built` pin must turn red.
- capabilities test: add `script` to a `reports` entry of the tool output and the no-path pin (each report entry's keys are exactly `name, source`) must turn red.
- sidebar pins: drop the Loomwright `nav` from the screen definition and `App.test.tsx`, `frame.test.tsx` and the three e2e specs must turn red.
- screen render test: remove `CleanupTab` from `ProjectTabs` and the five-tabs-plus-Actions pin must turn red.
- route test: make `actionLink` skip `encodeURIComponent` and the case with an action named `a b` must turn red.

## File Impact Map

| Group | Files to Modify (lines at base) | Files to Create | Confidence |
|-------|----------------|-----------------|------------|
| contract docs | `docs/architecture/loomwright.md` (205), `docs/DECISIONS.md` (58) | `docs/architecture/loomwright-contract-v2.md` | HIGH |
| contract code | `kernel/src/loomwright/contract.ts` (374), `kernel/src/loomwright/capabilities.ts` (109) | `kernel/src/loomwright/cockpit-contract.ts` | HIGH |
| contract tests | `kernel/test/loomwright-adapter.test.ts` (898, key-pin updates only, so new cases go to the new file), `kernel/test/fixtures/loomwright/README.md` (11) | `kernel/test/loomwright-cockpit-contract.test.ts`, `kernel/test/fixtures/loomwright/capabilities-cockpit-full.json`, `kernel/test/fixtures/loomwright/capabilities-cockpit-partial.json`, `kernel/test/fixtures/loomwright/capabilities-cockpit-bad.json` | HIGH |
| store | `kernel/src/store/migrations/index.ts` (59), `kernel/test/store.test.ts` (2294, the single authority for migration pins: appending to it), `kernel/test/playbooks-target-repo.test.ts` (331), `kernel/test/integrations-github-app-migration.test.ts` (160), `kernel/test/integrations-github-declared.test.ts` (694, one-line pin change), `kernel/test/auth.test.ts` (1299, one-line pin change), `kernel/test/brain-threads.test.ts` (919, one-line pin change), `kernel/test/console-workspaces.test.ts` (442), `kernel/test/integrations-foundation.test.ts` (964, one-line pin changes), `kernel/test/phase-8-foundation.test.ts` (722, one-line pin changes) | `kernel/src/store/migrations/027_loomwright_cockpit.ts` | HIGH |
| console | `kernel/src/console/index.ts` (131), `kernel/test/console-foundation.test.ts` (299), `kernel/test/console-contract.test.ts` (432), `app/src/api/contract.ts` (2418, the single authority for the app/kernel contract: appending a section), `app/src/api/contract.test.ts` (39) | `kernel/src/console/loomwright.ts` | HIGH |
| app screen | `app/src/shell/Sidebar.tsx` (165), `app/src/shell/frame.test.tsx` (315), `app/src/App.test.tsx` (127), `app/e2e/smoke.spec.ts` (79), `app/e2e/shell.spec.ts` (377), `app/e2e/keyboard.spec.ts` (660, one-line pin change) | `app/src/screens/loomwright/index.tsx`, `app/src/screens/loomwright/LoomwrightScreen.tsx`, `app/src/screens/loomwright/ProjectTabs.tsx`, `app/src/screens/loomwright/route.ts`, `app/src/screens/loomwright/BacklogTab.tsx`, `app/src/screens/loomwright/RunsTab.tsx`, `app/src/screens/loomwright/CleanupTab.tsx`, `app/src/screens/loomwright/SetupTab.tsx`, `app/src/screens/loomwright/InsightsTab.tsx`, `app/src/screens/loomwright/ActionsArea.tsx`, `app/src/screens/loomwright/route.test.ts`, `app/src/screens/loomwright/LoomwrightScreen.test.tsx` | HIGH |
| evidence | — | `docs/evidence/lc-1-loomwright-cockpit.md` | MEDIUM (the running-system check needs a kernel rebuilt from the branch) |

**Module layout:** the new responsibilities each get a CREATE home: cockpit parsing and the pinned table in `cockpit-contract.ts`, the route stubs in `console/loomwright.ts`, the migration in `027_…`, and the screen in `screens/loomwright/`. Large MODIFY files take only pin edits (one-line value changes) or appends to the single authority (`store.test.ts` for migration tests, `app/src/api/contract.ts` for route types). No extract row is needed: no helper is copied across 2+ siblings by this change.

## Subtask Structure

| # | Title | Criteria | Est. Files | Skills | Status |
|---|-------|----------|-----------|--------|--------|
| 1 | Cockpit contract: doc, D53, parser, pinned 18.3.0 table, capabilities | AC1–AC6 | 12 | `skills/unit-testing/SKILL.md`, `skills/error-handling/SKILL.md` | LAUNCHABLE |
| 2 | Cockpit seams: migration 27, console route stubs, contract types, screen skeleton | AC7–AC10 (writes the evidence file; its capabilities output is captured after both subtasks are integrated) | 36 | `skills/unit-testing/SKILL.md`, `skills/frontend-ui/SKILL.md` | LAUNCHABLE |

### Subtask Contracts

```yaml
# Subtask 1
provides:
  - {kind: "file", path: "docs/architecture/loomwright-contract-v2.md"}
  - {kind: "file", path: "kernel/src/loomwright/cockpit-contract.ts"}
  - {kind: "symbol", path: "kernel/src/loomwright/cockpit-contract.ts", name: "PINNED_COCKPIT_CONTRACTS"}
  - {kind: "symbol", path: "kernel/src/loomwright/cockpit-contract.ts", name: "resolveCockpitContract"}
  - {kind: "symbol", path: "docs/DECISIONS.md", name: "D53"}
  - {kind: "file", path: "kernel/test/loomwright-cockpit-contract.test.ts"}
  - {kind: "file", path: "kernel/test/fixtures/loomwright/capabilities-cockpit-full.json"}
requires: []
lanes:
  - "docs/architecture/loomwright-contract-v2.md"
  - "docs/architecture/loomwright.md"
  - "docs/DECISIONS.md"
  - "kernel/src/loomwright/contract.ts"
  - "kernel/src/loomwright/capabilities.ts"
  - "kernel/src/loomwright/cockpit-contract.ts"
  - "kernel/test/loomwright-adapter.test.ts"
  - "kernel/test/loomwright-cockpit-contract.test.ts"
  - "kernel/test/fixtures/loomwright/**"
external_requires:
  - "the Loomwright 18.3.0 install's commands/*.md and scripts/ (read-only, to fill the pinned table)"

# Subtask 2
provides:
  - {kind: "file", path: "kernel/src/store/migrations/027_loomwright_cockpit.ts"}
  - {kind: "symbol", path: "kernel/src/store/migrations/027_loomwright_cockpit.ts", name: "loomwrightCockpit"}
  - {kind: "file", path: "kernel/src/console/loomwright.ts"}
  - {kind: "symbol", path: "kernel/src/console/loomwright.ts", name: "loomwrightPart"}
  - {kind: "file", path: "app/src/screens/loomwright/index.tsx"}
  - {kind: "file", path: "app/src/screens/loomwright/ProjectTabs.tsx"}
  - {kind: "symbol", path: "app/src/screens/loomwright/route.ts", name: "actionLink"}
  - {kind: "file", path: "docs/evidence/lc-1-loomwright-cockpit.md"}
requires: []
lanes:
  - "kernel/src/store/migrations/index.ts"
  - "kernel/src/store/migrations/027_loomwright_cockpit.ts"
  - "kernel/test/store.test.ts"
  - "kernel/test/playbooks-target-repo.test.ts"
  - "kernel/test/integrations-github-app-migration.test.ts"
  - "kernel/test/integrations-github-declared.test.ts"
  - "kernel/test/auth.test.ts"
  - "kernel/test/brain-threads.test.ts"
  - "kernel/test/console-workspaces.test.ts"
  - "kernel/test/integrations-foundation.test.ts"
  - "kernel/test/phase-8-foundation.test.ts"
  - "kernel/src/console/index.ts"
  - "kernel/src/console/loomwright.ts"
  - "kernel/test/console-foundation.test.ts"
  - "kernel/test/console-contract.test.ts"
  - "app/src/api/contract.ts"
  - "app/src/api/contract.test.ts"
  - "app/src/shell/Sidebar.tsx"
  - "app/src/shell/frame.test.tsx"
  - "app/src/App.test.tsx"
  - "app/e2e/smoke.spec.ts"
  - "app/e2e/shell.spec.ts"
  - "app/e2e/keyboard.spec.ts"
  - "app/src/screens/loomwright/**"
  - "docs/evidence/lc-1-loomwright-cockpit.md"
external_requires:
  - "a kernel daemon rebuilt from this branch for the Validation 2 route check"
```

## Parallelism Analysis

### Dependency Graph
```
Subtask 1 (independent)
Subtask 2 (independent)
```

### File Overlap Matrix
| Subtask A | Subtask B | Overlapping Files | Serialization Required |
|-----------|-----------|-------------------|----------------------|
| 1 | 2 | none | NO |

### Batch Plan
- **Batch 1:** Subtask 1, Subtask 2 (parallel: both have empty `requires`, disjoint lanes)
- **Recommended workers:** 2
- **Estimated batches:** 1

Note: AC10's evidence file is written by Subtask 2. Its capabilities line needs Subtask 1's code, so the evidence is captured after integration (Phase 4.5 or the owner's live check). Subtask 2 writes the file with the route and sidebar output and adds the capabilities output once both are merged. Until all three checks are observed, it writes no `Verdict:` line.

## Skill References
- `skills/unit-testing/SKILL.md`: vitest pins and fixtures
- `skills/error-handling/SKILL.md`: drop-and-warn, never throw, for optional fields
- `skills/frontend-ui/SKILL.md`: the screen skeleton uses the existing design tokens and `ScreenDefinition`

## Risk Assessment

| Risk | Impact | Source | Mitigation |
|------|--------|--------|------------|
| Files outside Touches (8 migration-pin tests, sidebar unit and e2e tests and glyph, the app contract PUT pin, the evidence file, the new cockpit test and fixtures) | MEDIUM | Feasibility (Phase 2.5) | Recorded in `## Scope widening` as `pending-coordinator`. All are pin updates or new test, fixture or evidence files, with no behaviour outside the item. |
| Scope: about 48 files | MEDIUM | Feasibility (Phase 2.5) | Split into two disjoint parallel subtasks. |
| The final field names in the owner's Loomwright PR A/B differ from this doc | MEDIUM | Requirement | The doc says it follows PR A/B and is updated when that merges; the parser reads only what is present. |
| Another branch takes migration 27 first (lane L2 runs in parallel) | MEDIUM | Requirement | Re-check `git ls-tree origin/main kernel/src/store/migrations/` before merge and renumber to the next free version. |
| The pinned command effects are read from prose command docs and may be judged wrongly | LOW | Analysis | One source comment per entry citing the doc line. The contract supersedes the table once PR A ships. |
| Validation 2 needs a running kernel rebuilt from the branch and the app shown | MEDIUM | Analysis | The evidence file carries no `Verdict:` line until all three checks are observed. The owner may run the live part. |
| Other tests read `kernel_loomwright_capabilities` output (brain, dry-run, tools-sdk-list tests) | LOW | Analysis | Run the full `npm test`. The output is additive, so only exact-key pins break, and those are updated. |

## Handoff
`/supervisor job: .supervisor/jobs/pending/2026-12-03-lc-1-loomwright-cockpit-contract-seams.md`


## Outcome
- **Status:** completed
- **Completed:** 2026-12-03T12:30:00Z
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/348
- **Branch:** feature/lc-1-loomwright-cockpit-contract-seams
- **Files changed:** 53
- **Heal loop ran:** true
- **Heal decision:** PASS
- **Heal iterations:** 2
- **Red team advisory:** disabled
- **Until-mergeable dispatched:** false
- **Test guard:** unarmed (marker_missing)
- **Summary:** Both subtasks merged (cockpit contract with pinned 18.3.0 table, D53 and the contract-v2 doc; migration 27, the 501 loomwright console part, contract types and the Loomwright screen skeleton). AC10 evidence completed on the integrated branch with the Validation 2 Verdict line. Phase 4.5 took 3 reviews and 2 fix rounds (7 issues fixed: workspace-removal cleanup of cockpit rows, AUTOINCREMENT action-run ids, AC4 declared-section resolution incl. command effects, app explain type, ARCHITECTURE.md drift) and then passed. 4 findings dismissed below the MEDIUM floor (1 nit, 3 LOW). Owner chose "proceed anyway" at SUP-CHILDREN for the turn-limited first subtask-2 worker. Until-mergeable drain not dispatched (.auto_review false in config).

## Not verified
- **kernel_loomwright_capabilities via a live kernel's MCP tool** — the evidence calls loomwrightCapabilities(readLoomwrightContract(...)) directly on the real install, not through a running Wright session (subtask 1)
- **AC10 check 1: loomwrightCapabilities vs the real 18.3.0 install** — captured after integration at Supervisor FINALIZE (commit 0b55d527); listed by the worker as pending at its time (subtask 2)
