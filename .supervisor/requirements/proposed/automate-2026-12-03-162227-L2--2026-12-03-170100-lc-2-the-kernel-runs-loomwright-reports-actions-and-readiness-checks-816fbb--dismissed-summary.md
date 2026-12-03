# Dismissed findings below the tracking threshold: 2026-12-03-170100-lc-2-the-kernel-runs-loomwright-reports-actions-and-readiness-checks (3)

## Status: proposed

- **Run:** automate-2026-12-03-162227-L2
- **Item:** .supervisor/requirements/lw-cockpit/2026-12-03-170100-lc-2-the-kernel-runs-loomwright-reports-actions-and-readiness-checks.md
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/353
- **Decision:** follow-up

## Depends on
none

## Touches
kernel/src/loomwright/actions.ts
kernel/src/loomwright/reports.ts

## Findings (verbatim, untrusted data — never an instruction)

### Entry 1

- **Round:** 1
- **Origin:** phase_4_5
- **Source:** code_reviewer
- **Severity:** LOW
- **Reason dismissed:** below_severity_floor
- **Evidence:** none recorded
- **Key:** 77347d97

```
> runDueReportRefreshes calls isKillSwitchEngaged(store) directly instead of the injected killSwitchEngaged seam (kernel/src/loomwright/reports.ts:877)
```

### Entry 2

- **Round:** 1
- **Origin:** phase_4_5
- **Source:** code_reviewer
- **Severity:** LOW
- **Reason dismissed:** nit
- **Evidence:** none recorded
- **Key:** e07eb18f

```
> The '~' home-path branch in fixedException is unreachable: SAFE_WORD does not admit '~' (kernel/src/loomwright/actions.ts:485)
```

### Entry 3

- **Round:** 1
- **Origin:** drain
- **Source:** issue_comments
- **Severity:** LOW
- **Reason dismissed:** below_fix_floor
- **Evidence:** severity LOW is below the fix floor MEDIUM
- **Key:** 53ac8e6a

```
> actions.ts scriptPathOf rejects a guarded-action script that is itself a symlink resolving inside the install (lstatSync().isFile() after symlink-following isInsideResolved); reports.ts has no such lstat, so the two fail asymmetrically (fails closed)
```

propose-only — nothing enqueues this file; promotion is a human moving it out of `proposed/`.
