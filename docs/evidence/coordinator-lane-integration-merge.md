# The parallel coordinator's lane-integration merge (2026-12-12)

## The gap
In run `automate-2026-12-09-005520`, session 499 (the coordinator's resume), the coordinator ran
`automate-lanes.sh lane-scope-decide <L9> serialize --after L8` (event 111963, allowed). Loomwright 18.16.1
(`automate-lanes.d/scope.sh`) answered `integrate` and printed `git merge --no-ff 4c768c29… -m "Merge lane L8 …"` to run
in L9's checkout. Studio refused both forms the coordinator tried:

| event | command (shape) | decision |
|---|---|---|
| 111967 | `cd <L9> && git status … ; git branch …; git merge --no-ff <sha> -m "…"` | deny `bash_shell_metacharacter` |
| 111970 | `git -C <L9> merge --no-ff <sha> -m "…"` | deny `checkout_confinement` |
| 112019 | the Manager escalates: the owner must run the merge by hand | `run_question_escalated` |

A serialized lane could never be released without the owner handling kernel internals.

## Root cause
The run policy admitted 111970's words (`git merge` with `--no-ff` and `-m`, judged through `git -C`). The session gate's
25c confinement refused it twice over:
- the lane is a separate clone at `<checkout>-lanes/<run>/L<n>`, not the checkout or one of its worktrees;
- the operand is a commit, where 25c admits only a local branch.

Nothing tells the gate a coordinator's own lanes apart from any outside directory.

**Not derivable from `capabilities.json`.** The merge is a git line Loomwright prints, not a script call. Loomwright
declares no script or step for it (18.16.1 declares no scripts; main's #1162 declaration has no lane-integration entry).
`lane-scope-decide`'s own text is the only contract. The lane set the gate reads is the kernel's own record: the
session's resume launch (`runLaunchOf`), or the lane watch's `lane_runs` link, plus the run's `.lanes` table.

**Should Loomwright run the merge itself?** It refuses to, on purpose: the AG6 static guard says no lane subcommand
merges, and the printed line says a conflict is the owner's. A cleaner contract would be a Loomwright helper that
runs exactly that merge, with a fixed sha and message, and stops on a conflict, for example
`lane-scope-decide … --integrate`. Studio could then admit one script call instead of reading git argv. That is a
Loomwright decision and isn't built here.

## The admitted form
For the coordinator alone (`ToolPolicy.loomwrightLaneCoordinator`): exactly
`git -C <lane dir> merge --no-ff <40-hex sha> -m <message>`. The `--no-ff` and `-m` pair may come in either order,
each once, with one operand. The gate runs git in the lane (`loomwright/lane-integration-gate.ts`). `<lane dir>`, resolved
on disk, must be `<checkout>-lanes/<run>/L<n>` and listed under that path in `<run>.lanes`, with a state other than
`removed` or `abandoned`, for a run this session coordinates. A commit whose tree would bring in run state is
`loomwright_run_state`, as for any merge.

**Still refused:**
- another run's lane, the primary checkout, an unlisted or ended lane, or a session that coordinates nothing;
- a branch name or short sha, a missing `--no-ff` or `-m`, extra options or operands, `-c` before the subcommand;
- every other git verb, and the `cd … &&` form.

## Live acceptance (read-only harness)
`coordinator-lane-integration-merge/live-111970.harness.ts` opens the store with `readonly: true`, reads events
111967 and 111970 and session 499's checkout, and decides with this branch's code. Output, 2026-12-12:

```json
{
  "policy_111970": { "decision": "allow", "reason": "bash_prefix_allowed" },
  "gate_111970_session_499": { "kind": "ok", "gitCwd": "/Users/vikashruhil/studio-work/loomwright-lanes/automate-2026-12-09-005520/L9" },
  "gate_111970_other_session_498": "not a lane merge of this session (normal confinement applies: deny)",
  "rail_111970": { "kind": "ordinary" },
  "other_runs_lane": "not a lane merge of this session (normal confinement applies: deny)",
  "primary_checkout": "not a lane merge of this session (normal confinement applies: deny)",
  "cd_form_111967": { "decision": "deny", "reason": "bash_shell_metacharacter" }
}
```

The next resume runs in a new session. The gate finds its run from that session's own resume launch, so it does not
wait for the lane watch's link (every 15 s).

## What still waits for the live system
After install, the coordinator's resume runs the printed merge in L9 with an `allow` decision and re-runs
`lane-scope-decide … serialize --after L8`, which releases L9 (`L9 serialized after L8 — merged L8's PR #1166 exact head …`).
No manual merge is needed. A merge conflict still stops for the owner, as Loomwright says.
