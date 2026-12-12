# 28l: probe of the claim-off value against Loomwright 18.16.1

Probed 2026-12-12 against the installed Loomwright 18.16.1 (`~/.claude/plugins/cache/atelier/loomwright/18.16.1`). `scripts/adapters/pr-claim.sh` execs `scripts/adapters/orca/pr-claim.sh`. Each row ran `LOOMWRIGHT_CLAIM_OWNERS=<value> bash scripts/adapters/pr-claim.sh scope https://github.com/vikashruhilgit/studio-sandbox/pull/65`; every call exited 0, and `scope` makes no GitHub call.

| `LOOMWRIGHT_CLAIM_OWNERS` | answer |
|---|---|
| `studio.claim-off` (Studio's off value, `CLAIM_OFF_OWNERS`) | `skipped reason=out_of_scope` |
| unset | `in_scope` (the default `vikashruhilgit`, today's park) |
| blank | `in_scope` (blank reads as unset) |
| `vikashruhilgit` | `in_scope` |
| `VikashRuhilGit` | `in_scope` (case-insensitive) |
| `vikashruhil` (a prefix) | `skipped reason=out_of_scope` (no substring match) |
| `studio.claim-off,vikashruhilgit` | `in_scope` (a list; any token may match) |
| `*` | `skipped reason=out_of_scope` (no glob: `set -f`) |

The rule, read off `scripts/adapters/orca/pr-claim.sh` lines 335-348 (`in_scope`): the value is split on commas and whitespace with globbing off, and each token is compared to the repo owner for exact, lower-cased equality. A non-blank value that names no token equal to the owner is out of scope. A blank or unset value falls back to `DEFAULT_OWNERS='vikashruhilgit'` (line 143).

So `studio.claim-off` is out of scope for every repo: a GitHub login has only letters, digits and single hyphens, so no owner lowercases to a token containing `.`. Pinned to 18.16.1. A later Loomwright that changes `in_scope` needs this probe re-run (`docs/OPEN_QUESTIONS.md`).
