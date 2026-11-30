# Supervisor Job: One dedupe-key evaluator for the dry-run preview and the fire-time check

## Environment
- **Project:** starfish-clone (Loomwright Studio checkout)
- **CLAUDE.md:** ✓ Found (fresh)
- **Git:** clean (0 files), branch: main
- **GitHub CLI:** ✓ Authenticated
- **Blockers:** 0 | **Warnings:** 0
- **Source requirement:** .supervisor/requirements/triage-2026-11-30/2026-11-30-020000-the-dry-run-dedupe-preview-is-the-fire-time-key.md
- **Base commit:** bc8202489ee348c1ae752966d9e39c1560d62aad

## Feasibility

| # | Check | Verdict | Detail |
|---|-------|---------|--------|
| 1 | Tech Stack Compatibility | GO | Strict TypeScript + vitest in `kernel/`; no new dependency |
| 2 | Dependency Availability | GO | Both evaluators and the host-zone helper already exist in `kernel/src/playbooks/` |
| 3 | Architecture Fit | GO | Mechanism only (invariant 1): the owner's `dedupe_key_spec` is evaluated as stored; the change removes a second implementation |
| 4 | Scope vs Supervisor Capability | GO | ~9 files, well under the `context-bound` bound; single agent |
| 5 | Hard Blockers | CAUTION | The plan needs files outside the requirement's `## Touches` (a test that imports `previewDedupeKey`, two docs that restate the `<per item>` preview, one `export` keyword, one evidence file); asked once at Launch Pad Phase 6 (`LP-SCOPE`) |

**Overall Verdict:** CAUTION

## Task
**Goal:** Make item 08's fire-time evaluator `evaluateDedupeKey` (`kernel/src/playbooks/runs.ts`) the only code that computes a dedupe key from a spec. The dry run's preview calls it with the fire's own zone, and `previewDedupeKey` is removed.

**Problem Statement:**
The owner needs the dedupe key a dry run previews, which they approve on the enable card, to be exactly the key the kernel checks when the playbook fires.
Currently `previewDedupeKey` (`kernel/src/playbooks/dry-run.ts`) differs from `evaluateDedupeKey` in three ways, read from code at base `bc820248`:
- **Format:** the preview writes `<field>=<value>` joined with `|`, while the fire writes `JSON.stringify` of the fields.
- **Repeated field:** the preview accepts a repeated field, while the fire refuses it `dedupe_spec_invalid`.
- **`date`:** the preview uses the cron's zone (or a `once` spec's own offset), while the fire uses the kernel host's zone (`kernel/src/brain/handler.ts`: `deps.timeZone ?? (() => Intl.DateTimeFormat().resolvedOptions().timeZone)`).

This means the owner can approve a playbook on a preview that is not what the kernel then checks.
Success looks like this: one evaluator, a pin that turns red when the preview and the fire diverge, and a dry run that shows a spec the fire would refuse as refused rather than as a key.

**Interpretation of requirement AC 4 (recorded so the reviewer can check it):**
- The top-level preview exists only for a timed trigger (`cron` / `once`; `nextFiresOf` gives a poll trigger no fires).
- A timed fire carries no item, so the fire refuses a spec naming `item.id` / `item.revision` with `dedupe_spec_invalid`, and the preview therefore shows it as refused.
- "Still previews that field as per item" is met by the poll playbook's per-item preview (`poll.items[].dedupe_key`, already `evaluateDedupeKey` in `dry-run-poll.ts`), which keeps showing each item's own evaluated values.
- The `<per item>` placeholder goes away, because the fire never records that text.

## Acceptance Criteria
- [ ] **AC1 (red first).** Given base `bc8202489ee348c1ae752966d9e39c1560d62aad`, when the new parity test (AC3) is added to `kernel/test/playbooks-dry-run.test.ts` and run before any source change, then it fails on at least one listed difference (format, repeated field, or `date` zone). A committed evidence file `docs/evidence/dry-run-dedupe-preview-parity.md` contains:
  - the command run;
  - the failing assertion excerpt at base;
  - the same test passing after the change.

  The PR body links to that file.

  **Entry point (identical at base and after):** the test drives only APIs that exist at base. These are the dry-run tool end to end (`dryRunTools`, the way the existing `kernel/test/playbooks-dry-run.test.ts` dry runs do), reading the result's `dedupe_key`, and the fire through `handlePlaybookMessage` with `timeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone`, the host zone, which is the production default in `kernel/src/brain/handler.ts`. It never imports a symbol the change adds, so at base it fails on an assertion (format at least), not on a missing export.
- [ ] **AC2 (one evaluator).** Given the change, when `kernel/src` is searched, then:
  - `previewDedupeKey` and the `DedupeFire` type no longer exist;
  - the dry run's top-level preview (`firesAndKey` in `kernel/src/playbooks/dry-run.ts`) obtains its key only by calling `evaluateDedupeKey` from `./runs.js`, with input `{ playbook: row.id, version: row.version, triggerId: trigger.id, scheduledAt: <first next fire> }` and the kernel host's zone;
  - the zone comes from the existing `hostTimeZone` in `kernel/src/playbooks/dry-run-poll.ts`, now exported. It is not a third copy of the helper (one already lives in `drafts.ts`, one in `dry-run-poll.ts`).

- [ ] **AC3 (parity pin).** Given one playbook and its linked trigger, when the dry-run tool's `dedupe_key` and the dedupe key the fire records in `playbook_runs.dedupe_key` are computed for the same playbook, trigger and instant, then they are byte-equal. The fire runs through `handlePlaybookMessage` with `timeZone` = the host zone `H`, read at test time. The test covers both of these cases:
  - **(a)** a `cron` trigger whose `tz` is chosen at test time so that its next fire falls on a different calendar date there than in `H`. For example, pick `Pacific/Kiritimati` (UTC+14) unless `H`'s date matches it, then `Pacific/Pago_Pago` (UTC−11). Assert the dates differ as a precondition, so the case cannot silently degenerate.
  - **(b)** a `once` spec with a non-UTC offset, chosen the same way, whose own date part differs from that instant's date in `H` (also asserted as a precondition).

  `dedupe_spec` includes `date`.

  The pin is red when the two diverge (see `## Pin mutations`).
- [ ] **AC4 (item fields and refused specs).**
  - **Refused spec.** Given a timed (cron or once) playbook whose spec the fire would refuse (a repeated field such as `["date","date"]`, or `["item.id"]` / `["item.revision"]` with no item), when it is dry-run, then:
    - the result's `dedupe_key` is `null` and the result carries `dedupe_error: "dedupe_spec_invalid"`;
    - an unknown zone carries `dedupe_error: "dedupe_zone_invalid"`;
    - the summary shows the preview as refused, naming the error (for example `Dedupe key for the next fire (preview): refused (dedupe_spec_invalid).`), never as a key;
    - `dedupe_error` is stored in `result_json` and read back by `latestDryRun` (`recordOf`).
    - Its type reuses the existing union (`DedupeKeyResult`'s error in `runs.ts`), not a new literal list.
  - **No next fire.** Given no spec, or no next fire (a poll trigger, which `nextFiresOf` gives no fires and which `finishWithoutSession` also passes through `firesAndKey`, or a past `once`), when it is dry-run, then `dedupe_key` is `null` and `dedupe_error` is absent. A stored poll dry run gains no spurious refusal.
  - **Poll playbook.** Given a poll playbook whose spec names `item.id` / `item.revision`, when it is dry-run, then each `poll.items[].dedupe_key` still carries that item's own evaluated value. The existing `kernel/test/playbooks-dry-run-poll.test.ts` pins stay green, unchanged.
- [ ] **AC5 (green).** Given the change, when `cd kernel && npm run typecheck && npm test` and `bash scripts/check-docs.sh` run, then all pass.
- [ ] **AC6 (docs).** Given the change, then:
  - `docs/architecture/dry-run.md` says the top-level `dedupe_key` preview is the fire-time evaluator itself (`evaluateDedupeKey`). It names the JSON format, the kernel host's zone for `date`, and `dedupe_error` for a refused spec, in the `result_json` and tool-result field lists. It no longer says "What a fire actually skips is item 08's check, not this" or that the preview joins `<field>=<value>` with `|`.
  - `docs/architecture/playbooks.md` (the `dedupe_key` bullet) and `docs/ARCHITECTURE.md` (the "closed sets grow" bullet) no longer say the dry-run preview shows the item fields as `<per item>`.

## Scope widening
- docs/ARCHITECTURE.md
- docs/architecture/playbooks.md
- docs/evidence/dry-run-dedupe-preview-parity.md
- kernel/src/playbooks/dry-run-poll.ts
- kernel/test/integrations-foundation.test.ts
- accepted: LP-SCOPE 2026-11-30

## Touched-file invariants

> Grounded at base `bc8202489ee348c1ae752966d9e39c1560d62aad`. Every worker re-checks the entries for the files in its lanes before hand-back.

- **`kernel/src/playbooks/runs.ts`**
  - **Keep:** the evaluator's output byte-identical, because stored `playbook_runs.dedupe_key` values are compared as strings by `doneWithKey`, and any change to the format makes every past `done` fire stop counting. The anchors are `return { ok: true, key: JSON.stringify(key) };`, the repeated-field refusal `Object.hasOwn(key, field)`, and the item refusal `if (input.item === undefined) return { ok: false, error: "dedupe_spec_invalid" };`.
  - **Keep:** the signature `export function evaluateDedupeKey(spec: string, input: DedupeKeyInput, timeZone: string): DedupeKeyResult`. Only its doc comment may change, to name the dry run as a caller.
  - **Pinned by:** `kernel/test/playbooks-runs.test.ts` (`'{"date":"2026-10-15"}'`), `kernel/test/playbooks-runs-items.test.ts` (`'{"playbook.id":3}'`) and `kernel/test/integrations-foundation.test.ts` (`evaluateDedupeKey refuses a spec naming either field`).
- **`kernel/src/playbooks/dry-run.ts`**
  - **Keep:** a dry run's `playbook_runs.dedupe_key` column stays null. The preview lives only in `result_json` (`docs/architecture/dry-run.md`: `The row's \`dedupe_key\` column stays null`).
  - **Keep:** the module-load rule in its header (`The \`studio\` CLI loads this module`). `./runs.js` is already loaded through `./dry-run-poll.js` (`import { doneWithKey, evaluateDedupeKey } from "./runs.js";`), so importing it directly adds no module to the CLI's graph.
  - **Keep:** the summary sentence prefix `Dedupe key for the next fire (preview):`, pinned in `kernel/test/playbooks-dry-run.test.ts`. The key text after it changes to the JSON key.
  - **Keep:** `recordOf` tolerating unreadable or absent fields (`// Unreadable: shown as having no entries.`). A stored row without `dedupe_error` reads as before.
  - **Reuse:** `nextFiresOf` for the instants. Its `firstDate` / `dateIn` may be removed once nothing reads them, with its pin in `kernel/test/playbooks-dry-run.test.ts` (`firstDate: "2026-10-15"`) updated to match.
- **`kernel/src/playbooks/dry-run-poll.ts`**
  - The only change is adding `export` to `function hostTimeZone(): string {`. Its body and the poll path's call `evaluateDedupeKey(row.dedupe_key_spec, { playbook: row.id, version: row.version, triggerId: trigger.id, scheduledAt, item: { ref: item.ref, revision: item.revision } }, timeZone)` stay unchanged.
  - **Mirror:** `kernel/test/playbooks-dry-run-poll-unit.test.ts` mocks `../src/playbooks/runs.js` with `evaluateDedupeKey: mocks.key`, spreading `importActual`. Any timed dry run that test drives now reaches the mock, so it must still pass.
- **`kernel/test/playbooks-dry-run.test.ts`, `kernel/test/integrations-foundation.test.ts`**
  - The `previewDedupeKey` pins are replaced, never deleted without a replacement:
    - `previewDedupeKey joins the spec's fields in order` gives way to the AC3 and AC4 pins;
    - `the dry-run preview shows each as <per item>` becomes the AC4 refused-spec pin for a timed playbook naming `item.id`.
  - The expected summary line containing `Dedupe key for the next fire (preview): playbook.id=1|trigger.scheduled_at=` and the `dedupeKey = \`playbook.id=${id}|trigger.scheduled_at=` fixture take the JSON key, for example `{"playbook.id":1,"trigger.scheduled_at":"…"}`.

## Pin mutations

| Pin | Mutation (one line, applied to the code the pin protects) |
|-----|-------------------------------------------------------------|
| `kernel/test/playbooks-dry-run.test.ts` — AC3 parity pin, cron case (a) | In `kernel/src/playbooks/dry-run.ts`, replace the `hostTimeZone()` zone argument the preview passes to `evaluateDedupeKey` with the cron spec's own `tz`. The test chose that `tz` so its date differs from `H`'s, so the pin turns red whatever the CI host's zone is |
| `kernel/test/playbooks-dry-run.test.ts` — AC3 parity pin, once case (b) | Same mutation, using a fixed `"+14:00"`-style zone in place of `hostTimeZone()`. Alternatively, pass the once spec's raw `at` string as `scheduledAt` instead of the UTC instant (the `trigger.scheduled_at` field then differs) |
| `kernel/test/playbooks-dry-run.test.ts` — AC4 refused-spec pin (repeated field, `dedupe_error` field) | In `kernel/src/playbooks/dry-run.ts`, delete the line that copies the evaluator's error into the result's `dedupe_error` |
| `kernel/test/playbooks-dry-run.test.ts` — AC4 `dedupe_zone_invalid` pin | In `kernel/src/playbooks/dry-run.ts`, map every evaluator error to `"dedupe_spec_invalid"` (flip the copied error to the literal) |
| `kernel/test/playbooks-dry-run.test.ts` — AC4 summary pin (`refused (dedupe_spec_invalid)`) | In `formatDryRunSummary`, delete the branch that renders `refused (<error>)`, so the summary falls back to `none` |
| `kernel/test/playbooks-dry-run.test.ts` — AC4 readback pin (`latestDryRun` carries `dedupe_error`) | In `recordOf`, delete the line that reads `dedupe_error` from the parsed `result_json` |
| `kernel/test/playbooks-dry-run.test.ts` — AC4 no-next-fire pin (no `dedupe_error`) | In `firesAndKey`, delete the early return for a missing first fire, so the evaluator runs with no instant and reports an error |
| `kernel/test/playbooks-dry-run.test.ts` — changed `dedupeKey` fixture (`{"playbook.id":…,"trigger.scheduled_at":…}`) and changed summary-line pin | Restore the old join in `dry-run.ts`: replace the evaluator call with `` fields.map((f) => `${f}=${values[f]}`).join("|") `` |
| `kernel/test/playbooks-dry-run.test.ts` — `nextFiresOf` pin, only if its `firstDate` expectation changes | Flip the `once` branch's `own?.[1]` to the UTC date slice in `nextFiresOf` |
| `kernel/test/integrations-foundation.test.ts` — AC4 pin for a timed playbook naming `item.id` | In `kernel/src/playbooks/dry-run.ts`, delete the line that copies the evaluator's error into the result's `dedupe_error` |

## Subtask Structure

| # | Title | Acceptance Criteria Subset | Est. Files (modify/create) | Skills | Status |
|---|-------|---------------------------|---------------------------|--------|--------|
| 1 | Dry-run preview calls `evaluateDedupeKey`; parity and refused pins; docs | all | 8 modify, 1 create | `skills/unit-testing/SKILL.md` | LAUNCHABLE |

### File Impact Map

| Group | Files to Modify (lines at base) | Files to Create | Confidence |
|-------|----------------|-----------------|------------|
| kernel source | `kernel/src/playbooks/dry-run.ts` (678; net shrink, because `previewDedupeKey` is removed. Its one added field, `dedupe_error`, belongs to the dry-run result this file alone owns) | — | HIGH |
| kernel source | `kernel/src/playbooks/runs.ts` (972; doc comment only, as the single evaluator the requirement names) | — | MEDIUM |
| kernel source | `kernel/src/playbooks/dry-run-poll.ts` (455; one `export` keyword: reuse the existing `hostTimeZone` rather than a third copy) | — | HIGH |
| kernel tests | `kernel/test/playbooks-dry-run.test.ts` (1161; the requirement's Touches names this file, and the new pins replace its `previewDedupeKey` describe block in place) | — | HIGH |
| kernel tests | `kernel/test/integrations-foundation.test.ts` (947; it imports `previewDedupeKey`, and the one `<per item>` pin is rewritten in place) | — | HIGH |
| docs | `docs/architecture/dry-run.md` (183), `docs/architecture/playbooks.md` (152), `docs/ARCHITECTURE.md` (328) | `docs/evidence/dry-run-dedupe-preview-parity.md` | HIGH |

## Subtask Contracts

```yaml
# Subtask 1
provides:
  - {kind: "symbol", path: "kernel/src/playbooks/runs.ts", name: "evaluateDedupeKey"}
  - {kind: "symbol", path: "kernel/src/playbooks/dry-run-poll.ts", name: "hostTimeZone"}
  - {kind: "symbol", path: "kernel/src/playbooks/dry-run.ts", name: "dedupe_error"}
  - {kind: "file", path: "docs/evidence/dry-run-dedupe-preview-parity.md"}
requires: []
lanes:
  - "kernel/src/playbooks/dry-run.ts"
  - "kernel/src/playbooks/runs.ts"
  - "kernel/src/playbooks/dry-run-poll.ts"
  - "kernel/test/playbooks-dry-run.test.ts"
  - "kernel/test/integrations-foundation.test.ts"
  - "docs/architecture/dry-run.md"
  - "docs/architecture/playbooks.md"
  - "docs/ARCHITECTURE.md"
  - "docs/evidence/dry-run-dedupe-preview-parity.md"
external_requires: []
```

## Parallelism Analysis

single-agent (no fan-out)

### Batch Plan
- **Recommended workers:** 1

## Skill References

| Subtask | Skills |
|---------|--------|
| 1 | `skills/unit-testing/SKILL.md` |

### Cited-line premise check

| ref | resolves | premise | deciding line | as of |
|-----|----------|---------|----------------|-------|
| `kernel/src/playbooks/dry-run.ts:266` | yes | HOLDS | `export function previewDedupeKey(spec: string \| null, fire: DedupeFire \| null): string \| null {` | tip 5 minutes ago, fetched <1h |
| `kernel/src/playbooks/runs.ts:165` | yes | HOLDS | `export function evaluateDedupeKey(spec: string, input: DedupeKeyInput, timeZone: string): DedupeKeyResult {` | tip 5 minutes ago, fetched <1h |
| `dry-run-poll.ts:278` | yes (suffix → `kernel/src/playbooks/dry-run-poll.ts`) | HOLDS | `const key = evaluateDedupeKey(row.dedupe_key_spec, { playbook: row.id, …` | tip 5 minutes ago, fetched <1h |

## Risk Assessment

| Risk | Impact | Mitigation |
|------|--------|------------|
| Feasibility (Phase 2.5): the plan touches paths outside the requirement's Touches (`kernel/test/integrations-foundation.test.ts`, `kernel/src/playbooks/dry-run-poll.ts`, `docs/architecture/playbooks.md`, `docs/ARCHITECTURE.md`, `docs/evidence/dry-run-dedupe-preview-parity.md`) | MEDIUM | Each is required: one imports the removed function, two restate the removed `<per item>` preview, one avoids a third copy of a helper, and one holds AC1's evidence. No other path is widened |
| Prior churn (postmortem ledger): `docs/ARCHITECTURE.md`, `kernel/test/integrations-foundation.test.ts`, `docs/architecture/playbooks.md`, `docs/architecture/dry-run.md` and `kernel/src/playbooks/runs.ts` had prior rounds; recurring classes are `self_heal_churn` and `drain_churn`, and a `self_heal_miss` was recorded | HIGH | Keep doc edits to the named sentences. Run the full kernel suite plus `check-docs.sh` before hand-back. Grep the docs for any remaining `<per item>` or `field>=<value>` description of the timed preview |
| The owner-visible preview changes: JSON instead of `a=b\|c=d`, and `date` in the kernel host zone instead of the cron's zone | MEDIUM | This is the requirement's point, since the preview must be what the fire checks. Old stored dry runs keep their old text (`recordOf` reads the string as is), and a new dry run shows the new form |
| AC4 interpretation: `<per item>` is dropped for timed playbooks, which are shown as refused instead | MEDIUM | Recorded in `## Task`. A timed fire carries no item, so it refuses such a spec, and the poll per-item preview keeps the "per item" view |
| `kernel/test/playbooks-dry-run-poll-unit.test.ts` mocks `evaluateDedupeKey` for the whole `runs.js` module | LOW | Run it. If it drives a timed dry run, give the mock a timed-path return or check that it is not reached |
| The parity test must not depend on the CI host's zone | MEDIUM | Both sides use the host zone `H`, read at test time. The cron `tz` and the `once` offset are picked against `H`, and the dates differing is asserted as a precondition (AC3) |

## Configuration
- **Workers:** 1
- **Mode:** single-agent
- **Estimated batches:** 1
- **Base Branch:** main

## Handoff
```
/supervisor job: .supervisor/jobs/pending/2026-11-30-dry-run-dedupe-preview-is-fire-time-key.md
```

## Outcome
- **Status:** completed
- **Completed:** 2026-11-30T17:06:35Z
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/336
- **Branch:** feature/dry-run-dedupe-preview-is-fire-time-key
- **Files changed:** 10
- **Heal loop ran:** true
- **Heal decision:** PASS
- **Heal iterations:** 1
- **Red team advisory:** disabled
- **Until-mergeable dispatched:** false
- **Test guard:** armed
- **Summary:** The dry run's top-level dedupe preview now calls evaluateDedupeKey with the exported hostTimeZone; previewDedupeKey/DedupeFire removed; refused specs carry dedupe_error (stored, read back, summarised as refused). Parity pin red at base, green after (evidence file committed). Phase 4.5 round 1 raised one MEDIUM (AC4 poll case unpinned) — fixed in 3bcfc6cc with three poll pins; round 2 PASS with no findings. Three LOW findings dismissed below the MEDIUM floor (marker comment posted). Typecheck, 5668 kernel tests and check-docs green; required CI green.

## Not verified
- **app Playbooks and Approvals screens rendering the new JSON or refused dedupe summary text** — no app run; the app only renders the summary text and never parses it (subtask 1)
