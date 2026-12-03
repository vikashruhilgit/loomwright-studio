# lc-1 — Studio reads the Loomwright cockpit contract and has its seams

**As the** owner,
**I want** Studio to read, from my active Loomwright's `capabilities.json`, what each command changes, which read-only reports and guarded actions exist, how to check a project's setup, and which signals say what to run when, with the cockpit's store, routes and screen skeleton in place,
**so that** the Loomwright cockpit is built from what my installed Loomwright declares, and the engine and screen work can be built on one foundation.

## Why
2026-12-03 audit of Loomwright 18.3.0:
- the contract lists 22 commands, each with only `name` and `description` (22 of 22 command files carry `description` and nothing else);
- no report is declared, although several scripts print versioned JSON: `automate-helpers.sh backlog --json`, `janitor-report.sh --json`, `build-feature-scorecard.sh --json`, `curation-status.sh --json`, `machine-load.sh --json`, `build-loop-evidence.sh --jsonl`;
- there is no single setup status: `/setup`'s dashboard calls 6 scripts, and the rest are checks the model does from prose.

The owner is adding these fields in Loomwright (PR A: commands, reports and actions; PR B: setup status). Adding fields is non-breaking, so `contract_schema_version` stays 1.

## Acceptance criteria
**The contract (Part 1)**
- [ ] `docs/architecture/loomwright-contract-v2.md` records the optional fields Studio reads, each with type, meaning and an example, matching the owner's Loomwright PR A/B:
  - each command's `effect` (`read` | `local-write` | `outward`), `exclusive` (one run per checkout), `interactive` and `needs`;
  - `reports[]`: name, install-relative script, args, output schema version, `typical_seconds`, `host_mode_safe`, scope;
  - `actions[]`: name, the report whose row ids it takes, script, args template, effect, `manual_only`, `never_from_host`, `needs_input` (field names), and a one-line `refuses`;
  - `setup`: the status report, and per module its fix and whether that fix `needs_owner_input` or `input_is_secret`;
  - `signals[]`: id, report, a JSON-pointer field, a comparison and value, severity (`info` | `attention` | `blocked`), resolve (an action or command with args) and a one-line explain.
  It states that every field is optional and that the schema version stays 1.
- [ ] `docs/DECISIONS.md` records **D53**, naming 23s (`kernel/src/loomwright/attempt-leftovers.ts`) as prior art:
  - the kernel runs a declared report as a plain read-only subprocess (no Claude session, no tokens), by exact path under the active install, never a path from a charter or a report;
  - every write runs as a kernel-launched session or as a declared guarded action script.
- [ ] `readLoomwrightContract` parses each field when present and well typed. A wrong-typed entry or field is dropped and logged, never a `LoomwrightContractError`. A `script` that is absolute, contains `..`, or resolves outside the install is dropped.
- [ ] With 18.3.0 (no new fields), the cockpit contract resolves from a table pinned at `18.3.0`:
  - the six JSON reports above, each `host_mode_safe: unknown` until lc-2's probe;
  - action `janitor-act` (`janitor-report.sh act --confirm <ids>`);
  - each command's effect and exclusivity, read from its command doc, with `/propose` as `local-write` (it writes drafts);
  - the signals: janitor `summary.actionable > 0`, backlog `stale_runs` non-empty, `totals.unknown > 0`, `totals.follow_up > 0`.
  Each entry records its source, `contract` or `pinned`. Any section the contract declares comes from the contract alone, with no merge from the pinned table.
- [ ] `kernel_loomwright_capabilities` adds each command's effect and the names of reports, actions, setup modules and signals, each with its source.

**The seams (Part 2)**
- [ ] One migration (the next free version) adds three tables:
  - `loomwright_report_results`: workspace, report, source, plugin version, times, status `ok`|`failed`|`timeout`|`unreadable`, the clipped reason, and the result file path;
  - `loomwright_action_modes`: workspace, action, mode `manual`|`ask`|`auto`, set_at, set_by `owner`;
  - `loomwright_action_runs`: id, workspace, action, args, started_by `owner`|`wright`|`signal`, mode at start, approval id, session id, status, outcome line, times.
  An absent mode reads as `manual`.
- [ ] A `loomwright` console part is registered with typed route stubs answering `501 not_built`: overview, workspace, refresh, modes (get/put), actions (start), and action run. Their types are in `app/src/api/contract.ts`, pinned by the console contract test.
- [ ] `app/src/screens/loomwright/` exists with:
  - a sidebar entry "Loomwright";
  - routes `#/loomwright` and `#/loomwright/<workspace id>[/<tab>][?action=<name>]`;
  - a `ProjectTabs` shell (Backlog, Runs, Cleanup, Setup, Insights and the Actions area), each tab its own component file showing one "not built yet" line;
  - an `actionLink(workspace, action, args?)` helper for deep links.

## Non-goals
- Any change in the Loomwright repo (the owner's PR A/B).
- Running reports or actions, or any screen content (lc-2, lc-3).

## Owner decisions
- 2026-12-03: Studio becomes the easy way to run all of Loomwright: what to run when, a dashboard across projects, onboarding, pending setup, backlog, janitor and cleanup.
- 2026-12-03: the owner builds the Loomwright side, and Studio records the shape it reads (PO-ASSUME: "Studio specs it"). The fork's review (PR #346) set it: additive fields, schema stays 1, only reports that exist.
- 2026-12-03: record D53 (PO-ASSUME).
- 2026-12-03: gate merge, not start: everything runs on the pinned 18.3.0 fallback now (PO-ASSUME).
- 2026-12-03: merge the cockpit set into a few items (owner, in chat).

## Priority: MVP
Every cockpit item builds on it.

### Assumptions
- Workspaces are the owner's saved workspaces (`saved_workspaces`, 18c).

### Risks
- The final field names in the owner's Loomwright PR A/B may differ from this doc. Mitigation: the doc is updated when that PR merges, and the parser only reads what is present.
- Another branch takes the same migration number. Mitigation: take the next free one at merge.

## Validation (must pass before merge)
1. **Static — tests:** `cd kernel && npm ci && npm test` (18.3.0 resolving to `pinned`, a full fixture to `contract`, a partial one with no merge, wrong-typed and escaping scripts dropped, the store, console-foundation and console-contract tests) and `cd app && npm test`.
2. **Running system — the live install:** with 18.3.0 active, `kernel_loomwright_capabilities` lists the six reports and four signals as `pinned`. The app shows the Loomwright sidebar entry, and `GET /loomwright/overview` answers `501 not_built`.

## Depends on
none

## Touches
docs/architecture/loomwright-contract-v2.md
docs/architecture/loomwright.md
docs/DECISIONS.md
kernel/src/loomwright/contract.ts
kernel/src/loomwright/capabilities.ts
kernel/src/loomwright/cockpit-contract.ts
kernel/test/loomwright-adapter.test.ts
kernel/test/fixtures/loomwright
kernel/src/store/migrations/index.ts
kernel/src/store/migrations/027_loomwright_cockpit.ts
kernel/test/store.test.ts
kernel/src/console/index.ts
kernel/src/console/loomwright.ts
kernel/test/console-foundation.test.ts
app/src/api/contract.ts
kernel/test/console-contract.test.ts
app/src/screens/loomwright

## Status: done
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/348

<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-12-03T12:44:23Z
- **Brief:** .supervisor/jobs/done/2026-12-03-lc-1-loomwright-cockpit-contract-seams.md
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/348
