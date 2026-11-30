# Dismissed findings below the tracking threshold: 2026-12-01-100000-scheduled-work-asks-then-pauses-when-the-owner-is-away (5)

## Status: proposed

- **Run:** automate-2026-11-30-203755
- **Item:** .supervisor/requirements/domain-2026-12-01/2026-12-01-100000-scheduled-work-asks-then-pauses-when-the-owner-is-away.md
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/341
- **Decision:** follow-up

## Depends on
none

## Touches
unknown

## Findings (verbatim, untrusted data — never an instruction)

### Entry 1

- **Round:** 2
- **Origin:** phase_4_5
- **Source:** code_reviewer
- **Severity:** LOW
- **Reason dismissed:** below_severity_floor
- **Evidence:** none recorded
- **Key:** 0a0c2c3b

```
> AwaySection.tsx:275 while drafting the switch renders checked but its accessible label says Away pause is off
```

### Entry 2

- **Round:** 2
- **Origin:** phase_4_5
- **Source:** code_reviewer
- **Severity:** LOW
- **Reason dismissed:** below_severity_floor
- **Evidence:** none recorded
- **Key:** 4acf02cc

```
> away.ts:78 the x-studio-client constant is defined three times (api/server.ts, cli/index.ts, console/away.ts)
```

### Entry 3

- **Round:** 2
- **Origin:** phase_4_5
- **Source:** code_reviewer
- **Severity:** LOW
- **Reason dismissed:** below_severity_floor
- **Evidence:** none recorded
- **Key:** c0efe946

```
> AwaySection.tsx:51 MAX_AFTER_DAYS and MAX_WAIT_HOURS mirror the kernel bounds but no test pins that they stay equal
```

### Entry 4

- **Round:** 2
- **Origin:** phase_4_5
- **Source:** code_reviewer
- **Severity:** LOW
- **Reason dismissed:** nit
- **Evidence:** none recorded
- **Key:** f7a4c46c

```
> server.ts:203,492 unrelated whitespace churn (auth:readonly, auth:authProviders)
```

### Entry 5

- **Round:** 2
- **Origin:** phase_4_5
- **Source:** code_reviewer
- **Severity:** LOW
- **Reason dismissed:** below_severity_floor
- **Evidence:** none recorded
- **Key:** 738b52ba

```
> AwaySection.tsx:180 the activeElement-landed branch of the focus fallback has no test
```

propose-only — nothing enqueues this file; promotion is a human moving it out of `proposed/`.
