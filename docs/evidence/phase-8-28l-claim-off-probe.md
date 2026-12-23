# 28l: probe of the claim scope values against Loomwright 18.16.1 and 19.0.0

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

So `studio.claim-off` is out of scope for every repo: a GitHub login has only letters, digits and single hyphens, so no owner lowercases to a token containing `.`. Pinned to 18.16.1 here; the 19.0.0 re-run below supersedes the unset and blank rows.

## Re-run on 19.0.0 (2026-12-23)

Probed 2026-12-23 against the Loomwright 19.0.0 release branch (`release/v19.0.0` at `f2d01661`, `plugin.json` version
`19.0.0`, vikashruhilgit/loomwright#1282, extracted with `git archive`). The claim moved out of `adapters/orca/`: its core is
`scripts/pr-claim.sh`, and `scripts/adapters/pr-claim.sh`, the name the kernel admits, is a one-line `exec` of it. Each
row ran `LOOMWRIGHT_CLAIM_OWNERS=<value> bash scripts/adapters/pr-claim.sh scope https://github.com/vikashruhilgit/studio-sandbox/pull/65`
(unset: `env -u LOOMWRIGHT_CLAIM_OWNERS`); every call exited 0, and `scope` makes no GitHub call.

| `LOOMWRIGHT_CLAIM_OWNERS` | answer on 19.0.0 |
|---|---|
| `studio.claim-off` (Studio's off value) | `skipped reason=out_of_scope` |
| unset | `skipped reason=out_of_scope` (**changed**: no default owner) |
| blank | `skipped reason=out_of_scope` (**changed**) |
| `vikashruhilgit` (the repo owner: Studio's on value) | `in_scope` |
| `VikashRuhilGit` | `in_scope` (case-insensitive) |
| `vikashruhil` (a prefix) | `skipped reason=out_of_scope` (no substring match) |
| `studio.claim-off,vikashruhilgit` | `in_scope` (a list; any token may match) |
| `*` | `skipped reason=out_of_scope` (no glob: `set -f`) |
| `someone-else` (another owner) | `skipped reason=out_of_scope` |

The rule, read off `scripts/pr-claim.sh` lines 286-297 (`in_scope`): the list is split on commas and whitespace with
globbing off, and each token is compared to the PR's owner for exact, lower-cased equality; `DEFAULT_OWNERS` is gone, so
an unset or blank list names no owner and every repo is out of scope. This is the breaking change in Loomwright's
`changelog.d/pr-claim-generic-core.md` and `loomwright/docs/PR_CLAIM.md` §Scope.

What Studio does about it: before, `pr_claim` `on` set no value and relied on the 18.x default, so on 19.0.0 every such
run would have silently lost its claim. Now `on` sets the run's repo owner (`claimOwnersFor`,
`kernel/src/sessions/kernel-env.ts`), the `vikashruhilgit` row above, on every start, resume attempt, continuation, lane
command and retire close; `off` keeps `studio.claim-off`, still out of scope; a page run (no playbook) still sets none,
which 19.0.0 reads as out of scope. The holder rule (`valid_holder`, lines 161-165, and the `loomwright@*` check, line
234) reads as on 18.3.0.
