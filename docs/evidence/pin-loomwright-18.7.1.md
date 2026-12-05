# Pinning Loomwright 18.7.1's cockpit

## Why it was needed

On 2026-12-04 the owner upgraded Loomwright from 18.3.0 to 18.7.1 (`claude plugin update loomwright@atelier`). The kernel recorded the new contract at 19:19 UTC (`loomwright_contract_seen` row 39). 18.7.1's `capabilities.json` declares no cockpit (`cockpit: null`). Studio's pinned tables had a row only for 18.3.0, and D53 takes a pinned row only for the install's exact version. So Studio's own resolver (`resolveCockpitContract`) returned an empty cockpit for 18.7.1, run on the real contracts:

| Loomwright | Reports | Actions | Signals | Commands with an effect |
|---|---|---|---|---|
| 18.3.0 | 6 | 1 | 4 | 22 of 22 |
| 18.7.1 | 0 | 0 | 0 | 0 of 22 |

It failed closed, as D53 intends, but it failed silently: no Loomwright report, action, setup check or signal until a row was added.

## What was checked (2026-12-05, against `~/.claude/plugins/cache/atelier/loomwright/18.7.1`)

- **Commands.** The same 22 command files. Four changed (`automate`, `backlog`, `launch-pad`, `supervisor`): `automate` gains `--same-session` and a usage-budget step before PICK, `launch-pad` moves phase text into `skills/supervisor-readiness/launch-pad/` section files, and the other two only reword lines. None changes a command's strongest effect or whether it takes the run lock.
- **Scripts.** Byte-identical to 18.3.0: the six report scripts, `janitor-report.sh` (the `janitor-act` action; its `act --confirm <ids>` usage unchanged), the four pinned setup status scripts and `setup-providers.sh`, and `scripts/adapters/pr-claim.sh`.
- **Reports, run.** Each pinned report was run under both versions in the Loomwright workspace (`~/studio-work/loomwright`). Each JSON body has the same shape (the same set of scalar paths). `git status --porcelain --ignored` was identical before and after, so all six still write nothing to the checkout. The signals' fields are present in 18.7.1's bodies: janitor `/summary/actionable`, and backlog `/stale_runs`, `/totals/unknown` and `/totals/follow_up`.
- **Setup status, run.** The four pinned setup checks print the same lines under both versions, and leave the checkout clean.
- **Command scripts.** Every command names the same scripts as in 18.3.0 (`kernel/test/fixtures/loomwright/command-scripts-18.7.1.json`, built the same way as 18.3.0's; that extraction was checked to reproduce 18.3.0's committed fixture exactly).
- **PR claim holder (`docs/OPEN_QUESTIONS.md`, 28g).** The seven probes in [the 28g evidence](phase-8-28g-claim-holder.md) give the same answers on 18.7.1: the sandbox holder is accepted, `someone@h/x` and a holder with a space are refused (exit 2), `session-check` exits 0 with the variable set and 13 without it, and the sandbox PR is `in_scope` while another owner's is `skipped reason=out_of_scope`.

So 18.7.1 reuses 18.3.0's rows unchanged in `PINNED_COCKPIT_CONTRACTS`, `PINNED_SETUP_STATUS` and `HOST_MODE_UNSAFE_REPORTS`.

## Not checked

- **Inside the app.** Nothing was walked in the app. Owner step: after the kernel picks up this build, open a Loomwright workspace. Reports should run again with "Reports from Loomwright 18.7.1", and Setup and the janitor action should be back.
- **`--same-session` and the usage budget step.** These are new `/automate` behaviour, and Studio's `/automate` launches were not re-run against 18.7.1 here.

## Keeping it from happening again

`kernel/test/loomwright-installed-cockpit.test.ts` resolves the newest installed Loomwright's cockpit and fails when it has no reports or a command with no effect, naming the three tables to pin. CI has no install, so it runs locally: the next upgrade fails the next local test run, not the owner's cockpit. A mutation check, an install relabelled 99.0.0, failed with that message. The lasting fix is for Loomwright to declare `cockpit` in its own `capabilities.json`, which contract v2 already prefers over the pinned table.
