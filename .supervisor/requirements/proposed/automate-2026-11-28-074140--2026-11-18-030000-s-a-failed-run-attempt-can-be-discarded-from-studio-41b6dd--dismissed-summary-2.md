# Dismissed findings below the tracking threshold: 2026-11-18-030000-s-a-failed-run-attempt-can-be-discarded-from-studio (1)

## Status: proposed

- **Run:** automate-2026-11-28-074140
- **Item:** .supervisor/requirements/phase-8-23/2026-11-18-030000-s-a-failed-run-attempt-can-be-discarded-from-studio.md
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/322
- **Decision:** follow-up

## Depends on
none

## Touches
unknown

## Findings (verbatim, untrusted data — never an instruction)

### Entry 1

- **Round:** 2
- **Origin:** drain
- **Source:** issue_comments
- **Severity:** LOW
- **Reason dismissed:** below_fix_floor
- **Evidence:** severity LOW is below the fix floor MEDIUM
- **Key:** fef53461

```
> GET /automate/paused-runs blocked field does not surface discard_running, so the Discard button stays enabled while a prior Discard runs (POST still 409s)
```

propose-only — nothing enqueues this file; promotion is a human moving it out of `proposed/`.
