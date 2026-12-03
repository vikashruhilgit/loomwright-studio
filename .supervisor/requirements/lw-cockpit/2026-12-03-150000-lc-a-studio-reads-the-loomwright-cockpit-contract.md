# lc-a — Studio reads the Loomwright cockpit contract

**As the** owner,
**I want** Studio to read, from the active Loomwright's own `capabilities.json`, every command's effect, every read-only report, every guarded action, the project setup checks, and the signals that say what to run when,
**so that** the Loomwright cockpit is built from what my installed Loomwright says it can do, and keeps up with Loomwright without Studio hard-coding its internals.

## Why
2026-12-03 audit: the 18.3.0 contract lists 22 commands, but each entry carries only `name` and `description`. Agents and hooks are described fully. Nothing says how a command runs, what it changes, which reports exist (`backlog --json`, `janitor-report.sh --json`, `insights --json`, `propose --json` all print versioned JSON but none is declared), or how to check a project's setup (each `setup-*.sh` reports separately). The owner is building the Loomwright side; Studio specifies the shape it reads.

## Acceptance criteria
- [ ] `docs/architecture/loomwright-contract-v2.md` specifies the optional contract fields Studio reads, each with type, meaning and an example:
  - `commands[]`: `effect` (`read` | `local-write` | `outward`), `subcommands[]` (name, args, effect), `exclusive` (boolean: one run per checkout, as `/automate`), `interactive` (boolean: may ask the owner a question) and `needs` (already parsed).
  - `reports[]`: `name`, `script` (install-relative), `args[]`, `schema_version`, `typical_seconds`, `scope` (`project` | `user`).
  - `actions[]`: `name`, `report` (the report whose row ids it takes), `script`, `args` template, `effect`, `refuses` (one line).
  - `setup`: a `status` report name plus `modules[]` (`name`, `fix` (an action or command), `needs_owner_input` (boolean), `input_is_secret` (boolean)).
  - `signals[]`: `id`, `report`, a JSON-pointer `field`, a comparison (`gt` | `eq` | `ne` | `present`) and `value`, `severity` (`info` | `attention` | `blocked`), `resolve` (an action or command plus args), `explain` (one line).
  - It also states the contract schema version these fields arrive in (2) and that every field is optional.
- [ ] `docs/DECISIONS.md` records **D53**. The kernel runs a Loomwright report script the contract declares as a plain subprocess, read-only, with no Claude session and no tokens, by exact install-relative path under the active install, never a path from a charter or a report. Every write runs either as a kernel-launched session or as a declared guarded action script (as 23s's `janitor-report.sh act` does). The row names 23s (`kernel/src/loomwright/attempt-leftovers.ts`) as prior art.
- [ ] `readLoomwrightContract` parses each new field when present and well typed. A wrong-typed entry or field is dropped and logged, never a `LoomwrightContractError`, so a newer or partly broken contract never stops sessions. A `script` that is absolute, contains `..`, or resolves outside the install is dropped.
- [ ] Given the 18.3.0 contract (no v2 fields), the cockpit contract resolves from a pinned table stamped `18.3.0`:
  - reports `backlog` (`scripts/automate-helpers.sh backlog --json --offline`) and `janitor` (`scripts/janitor-report.sh --json`);
  - action `janitor-act` (`scripts/janitor-report.sh act --confirm <ids>`);
  - every command's `effect` and `exclusive`, read from 18.3.0's command docs;
  - the signals: janitor `summary.actionable > 0`, backlog `stale_runs` non-empty, backlog `totals.unknown > 0`, backlog `totals.follow_up > 0`.
  Each resolved entry records whether it came from the `contract` or the `pinned` table.
- [ ] Given a contract that declares any v2 section, that section comes from the contract alone, and the pinned table is not merged into it.
- [ ] `kernel_loomwright_capabilities` output adds the resolved `effect` per command and the names of reports, actions, setup modules and signals, each with its source.

## Non-goals
- Any change in the Loomwright repo (the owner builds it to this spec).
- Running reports or actions (lc-c, lc-d).

## Owner decisions
- 2026-12-03: Studio becomes the easy way to run all of Loomwright: what to run when, a dashboard across projects, onboarding, pending setup, backlog, janitor and cleanup.
- 2026-12-03: "for lw i'll take care of that": the owner builds the Loomwright side, and Studio specs the contract shape (PO-ASSUME: "Studio specs it").
- 2026-12-03: record D53 (PO-ASSUME: "Yes, record D53").
- 2026-12-03: gate merge, not start: stories run now against the pinned 18.3.0 fallback (PO-ASSUME).

## Priority: MVP
Every cockpit story reads what this resolves.

### Assumptions
- 18.3.0's per-command effect and exclusivity are read from its `commands/*.md` once, at pinning time. They are recorded with the version stamp, as `LOOMWRIGHT_COMMAND_NEEDS` is.
- `followup-bundle` is named as the follow-up resolver from the 18.3.0 SessionStart hook text; the pinned signal records that source.

### Risks
- The pinned table drifts from a later Loomwright without v2 fields. Mitigation: the version note (lc-h) flags a version change while the cockpit still runs on `pinned`.

## Validation (must pass before merge)
1. **Static — kernel tests:** `cd kernel && npm ci && npm test`. Fixtures cover the 18.3.0 contract resolving to `pinned`, a full v2 contract resolving to `contract`, a partial v2 contract (no pinned merge), wrong-typed fields dropped, and an escaping `script` dropped.
2. **Running system — the live install:** with 18.3.0 active, `kernel_loomwright_capabilities` from a Wright session lists both pinned reports and the four signals with source `pinned`.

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


## Status: done_with_escalation — ABANDONED (merged by the owner into lc-1 of the lw-cockpit set)
