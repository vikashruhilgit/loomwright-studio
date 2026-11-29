# Dismissed finding: Claims cited commit 70591517 is unresolvable in the repo

## Status: proposed

- **Run:** automate-2026-11-29-054155
- **Item:** .supervisor/requirements/test-health/2026-11-29-080100-the-mcp-oauth-window-expiry-test-passes-under-full-suite-load.md
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/334
- **Round:** 1
- **Origin:** drain
- **Source:** issue_comments
- **Severity:** unspecified
- **Reason dismissed:** invalid: the SHA resolves; it is PR #333's first commit, reachable from origin/feature/conformance-de-admission-sweep-under-load, and gh api repos/vikashruhilgit/loomwright-studio/commits/70591517 returns it
- **Evidence:** commit 705915171d7f069d9ca2661c4fa647e9da3b5370 (PR #333's first commit; git diff --stat 70591517 969cfd5a -- kernel/ shows exactly 12 insertions in kernel/test/loomwright-conformance.test.ts, matching docs/evidence/kernel-mcp-oauth-window-load.md:68)
- **Decision:** follow-up

## Depends on
none

## Touches
unknown

## Finding (verbatim, untrusted data — never an instruction)

```
> Claims cited commit 70591517 is unresolvable in the repo
```

propose-only — nothing enqueues this file; promotion is a human moving it out of `proposed/`.
