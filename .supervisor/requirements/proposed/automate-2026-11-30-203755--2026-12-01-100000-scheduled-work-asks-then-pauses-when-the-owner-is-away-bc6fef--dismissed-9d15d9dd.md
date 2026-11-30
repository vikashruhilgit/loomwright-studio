# Dismissed finding: PUT /away and POST /away/keep can write away-seen.json twice per request (route handler then the gen

## Status: proposed

- **Run:** automate-2026-11-30-203755
- **Item:** .supervisor/requirements/domain-2026-12-01/2026-12-01-100000-scheduled-work-asks-then-pauses-when-the-owner-is-away.md
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/341
- **Round:** 2
- **Origin:** drain
- **Source:** issue_comments
- **Severity:** unspecified
- **Reason dismissed:** invalid as a defect: same value, atomic write, idempotent; the reviewer itself judged it harmless and not worth a fix
- **Evidence:** kernel/src/console/away.ts:155
- **Decision:** follow-up

## Depends on
none

## Touches
unknown

## Finding (verbatim, untrusted data — never an instruction)

```
> PUT /away and POST /away/keep can write away-seen.json twice per request (route handler then the generic noteOwnerSeen hook)
```

propose-only — nothing enqueues this file; promotion is a human moving it out of `proposed/`.
