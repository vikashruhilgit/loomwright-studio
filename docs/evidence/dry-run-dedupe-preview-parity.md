# Evidence: the dry run's dedupe-key preview is the key the fire records

Before this change, a timed playbook's dry run computed its dedupe-key preview with its own function, `previewDedupeKey` in `kernel/src/playbooks/dry-run.ts`. The fire computes the key with `evaluateDedupeKey` in `kernel/src/playbooks/runs.ts`. The owner approved a playbook on the preview, but the kernel checked the fire's key, and the two differed in format, in how they treated a repeated field, and in the zone of `date`. This file records the parity test that shows the difference: its failing run at base, and its passing run after the dry run started calling `evaluateDedupeKey` itself.

All runs below were on 2026-11-30, on macOS (Darwin 25.6.0) with Node v24.11.1 and vitest 5.0.3. The host zone was `Asia/Calcutta` (UTC+05:30), from `Intl.DateTimeFormat().resolvedOptions().timeZone`.

## The test

The test is `describe("the dry run's dedupe-key preview is the key the fire records (one evaluator)")` in `kernel/test/playbooks-dry-run.test.ts`. It uses only APIs that exist both at base and after the change:

- the dry-run tool `kernel_playbook_dry_run`, through the file's existing `bootManager` harness, whose result supplies `dedupe_key`;
- the fire, through `handlePlaybookMessage` with `timeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone` (the host zone `H`, which is the production default in `kernel/src/brain/handler.ts`), whose `playbook_runs.dedupe_key` supplies the fired key.

It imports nothing the change adds, so at base it fails on an assertion, not on a missing export. Both cases use the spec `["date","playbook.id","playbook.version","trigger.id","trigger.scheduled_at"]` and assert that the dry run's `dedupe_key` is byte-equal to the fired key:

- **(a) cron.** The zone is `Pacific/Kiritimati` (UTC+14) with `0 1 * * *`, unless the next fire's date in `H` matches its date there, in which case `Pacific/Pago_Pago` (UTC−11) with `0 23 * * *`. A precondition asserts that the dates differ.
- **(b) once.** The spec is `2026-10-15T01:00:00+14:00`, unless `H`'s date of that instant matches its own date part, in which case `2026-10-14T23:00:00-11:00`. A precondition asserts that the dates differ.

## The command

```sh
cd kernel
npx vitest run test/playbooks-dry-run.test.ts -t "one evaluator"
```

## At base: red

Base `bc8202489ee348c1ae752966d9e39c1560d62aad`. Only the test file had changed: the new describe block and its imports. No source file had changed.

```
 ❯ test/playbooks-dry-run.test.ts (48 tests | 2 failed | 46 skipped) 75ms
   ❯ the dry run's dedupe-key preview is the key the fire records (one evaluator) (2)
     × (a) a cron trigger whose zone puts the next fire on another date than the host's: the preview and the fired key are byte-equal 56ms
     × (b) a once spec whose own offset's date differs from the host's date of that instant: the preview and the fired key are byte-equal 18ms

 FAIL  ... > (a) a cron trigger whose zone puts the next fire on another date than the host's: the preview and the fired key are byte-equal
AssertionError: expected 'date=2026-10-15|playbook.id=1|playboo…' to be '{"date":"2026-10-14","playbook.id":1,…' // Object.is equality
Expected: "{"date":"2026-10-14","playbook.id":1,"playbook.version":1,"trigger.id":1,"trigger.scheduled_at":"2026-10-14T11:00:00.000Z"}"
Received: "date=2026-10-15|playbook.id=1|playbook.version=1|trigger.id=1|trigger.scheduled_at=2026-10-14T11:00:00.000Z"
 ❯ test/playbooks-dry-run.test.ts:1201:28
    1201|     expect(dry.dedupe_key).toBe(fired);

 FAIL  ... > (b) a once spec whose own offset's date differs from the host's date of that instant: the preview and the fired key are byte-equal
AssertionError: expected 'date=2026-10-15|playbook.id=1|playboo…' to be '{"date":"2026-10-14","playbook.id":1,…' // Object.is equality
Expected: "{"date":"2026-10-14","playbook.id":1,"playbook.version":1,"trigger.id":1,"trigger.scheduled_at":"2026-10-14T11:00:00.000Z"}"
Received: "date=2026-10-15|playbook.id=1|playbook.version=1|trigger.id=1|trigger.scheduled_at=2026-10-14T11:00:00.000Z"
 ❯ test/playbooks-dry-run.test.ts:1221:28

 Test Files  1 failed (1)
      Tests  2 failed | 46 skipped (48)
```

Each case fails on two of the listed differences:

- **Format.** The preview wrote `<field>=<value>` joined with `|`, and the fire wrote `JSON.stringify` of the fields.
- **The `date` zone.** The preview gave `2026-10-15`, the date in Kiritimati for case (a) and the `+14:00` spec's own date for case (b). The fire gave `2026-10-14`, the date of that instant in the host zone.

## After the change: green

`firesAndKey` in `kernel/src/playbooks/dry-run.ts` now calls `evaluateDedupeKey` with `{playbook, version, triggerId, scheduledAt: <first next fire>}` and the host zone (`hostTimeZone`, exported from `kernel/src/playbooks/dry-run-poll.ts`). `previewDedupeKey` and `DedupeFire` are removed. The same command passes:

```
 ✓ test/playbooks-dry-run.test.ts > the dry run's dedupe-key preview is the key the fire records (one evaluator) > (a) a cron trigger whose zone puts the next fire on another date than the host's: the preview and the fired key are byte-equal 39ms
 ✓ test/playbooks-dry-run.test.ts > the dry run's dedupe-key preview is the key the fire records (one evaluator) > (b) a once spec whose own offset's date differs from the host's date of that instant: the preview and the fired key are byte-equal 16ms
      Tests  2 passed | 49 skipped (51)
```

## Pin mutations

Each mutation was applied on its own to `kernel/src/playbooks/dry-run.ts`, the named tests were run, and the file was restored. Every pin turned red:

| Mutation | Red pin | Failing assertion |
|---|---|---|
| The preview's zone is the cron spec's `tz` instead of `hostTimeZone()` | AC3 (a) | `expected '{"date":"2026-10-15",…' to be '{"date":"2026-10-14",…'` |
| The preview's zone is a fixed `"+14:00"` | AC3 (b) | the same, for the once case |
| The evaluator's error is not copied into `dedupe_error` | AC4 refused spec (repeated field), and the `integrations-foundation` timed `item.id` pin | `expected undefined to be 'dedupe_spec_invalid'` |
| Every evaluator error is mapped to `"dedupe_spec_invalid"` | AC4 `dedupe_zone_invalid` | `expected 'dedupe_spec_invalid' to be 'dedupe_zone_invalid'` |
| The `refused (<error>)` summary branch is deleted | AC4 summary | the summary ends `…(preview): none.` |
| `recordOf` does not read `dedupe_error` | AC4 readback | `latestDryRun(...).dedupe_error`: `expected undefined to be 'dedupe_spec_invalid'` |
| The early return for a missing first fire is deleted | AC4 no next fire, and the three poll pins in `kernel/test/playbooks-dry-run-poll.test.ts` (`a poll has no next fire, …`: the session path and both no-session paths) | `expected {…} to not have property "dedupe_error"` |
| The old `<field>=<value>`, `\|`-joined format is restored over the evaluated values | the AC1 dry-run fixture and the `studio approvals` summary line | the summary ends `…(preview): playbook.id=1\|trigger.scheduled_at=…` |
