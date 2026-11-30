# One dedupe-key evaluator for the dry-run preview and the fire-time check

## Status: done
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/336

**Follow-up of:** phase 3 item 07 (Wright dry-runs a playbook and asks to enable it), job `2026-10-17-playbook-dry-run-and-enable`, and item 08 (enabled playbooks fire once per dedupe key), which were built in parallel lanes.

## Triage (2026-11-30, main `86a787d7`)

Promoted from `proposed/2026-10-17-one-dedupe-key-evaluator-for-dry-run-preview-and-fire.md`. Both items are on `main` and the two evaluators still differ, read from code, not yet reproduced by a test:
- format: `previewDedupeKey` (`kernel/src/playbooks/dry-run.ts:266`) joins `<field>=<value>` with `|`; `evaluateDedupeKey` (`kernel/src/playbooks/runs.ts:165`) records `JSON.stringify` of the fields;
- a repeated field: the preview accepts it, the fire refuses it `dedupe_spec_invalid`;
- `date` for a `once` spec: the preview takes the spec's own offset (`nextFiresOf`), the fire takes the kernel's `timeZone`, so near midnight the two can name different days.
The dry run's preview is what the owner approves on the enable card, so a preview that is not the fire's key misleads that approval. The poll dry run (`dry-run-poll.ts:278`) already calls `evaluateDedupeKey`.

## Problem

Two pieces of code evaluate a playbook's `dedupe_key_spec` (a JSON list of the closed `DEDUPE_KEY_FIELDS`: `playbook.id`, `playbook.version`, `trigger.id`, `trigger.scheduled_at`, `date`):

- item 07's preview, `previewDedupeKey` in `kernel/src/playbooks/dry-run.ts`: the key the next fire would get, shown in a dry run's result, the mirror and the enable approval. Format: `<field>=<value>` joined with `|`, in the spec's order; `date` is the fire's local date in the cron's zone (or at a `once` spec's own offset).
- item 08's fire-time evaluator in `kernel/src/playbooks/runs.ts`: the key that decides what a fire skips.

If the two ever differ (format, field order, how `date` is computed), the owner approves a playbook on a preview that is not what the kernel then checks. Today nothing forces them to agree.

## Scope

1. Once both items are on `main`, make item 08's evaluator the one implementation, exported from `runs.ts` (or a small shared module), and have `dry-run.ts` call it for the preview. Remove `previewDedupeKey`'s own logic.
2. One test pins that the preview for a fire equals the key the fire records for the same playbook, trigger and instant (a cron trigger across a zone's date boundary, and a `once` spec with a non-UTC offset).
3. Update `docs/architecture/dry-run.md` ("a preview; item 08 owns the fire-time check") to say the preview is the fire-time evaluator itself.

## Acceptance criteria

- [ ] First a test that fails on today's `main` for at least one listed difference, before the change.

- [ ] Exactly one function computes a dedupe key from a spec; the dry run's preview and the fire use it.
- [ ] The pin in scope 2 is red when the two diverge.
- [ ] A spec naming a polled item's field (`item.id`, `item.revision`) still previews that field as per item, and a spec the fire would refuse is shown as refused in the dry run, not as a key.
- [ ] `cd kernel && npm run typecheck && npm test` and `bash scripts/check-docs.sh` pass.

## Depends on
none

## Touches
kernel/src/playbooks/dry-run.ts
kernel/src/playbooks/runs.ts
kernel/test/playbooks-dry-run.test.ts
docs/architecture/dry-run.md

<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-11-30T17:13:08Z
- **Brief:** .supervisor/jobs/done/2026-11-30-dry-run-dedupe-preview-is-fire-time-key.md
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/336
