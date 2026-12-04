# 28g — The kernel gives an /automate run session Loomwright's PR claim holder

**As the** owner,
**I want** every `/automate` run session the kernel starts to carry `LOOMWRIGHT_CLAIM_HOLDER` in its environment,
**so that** a ticket run passes Loomwright's PR claim guard at PICK instead of stopping before any work.

## Why
2026-12-03, phase 8 re-walk after 28a/28c/28d/28f (kernel reinstalled from main `58eaf5f0`): run session 281 (crew `p8-26-1`, run `20261203-163153`) stopped at PICK with `{"do":"done","status":"stopped","stop":"claim_holder_not_in_session"}`, no item picked and no PR opened. Loomwright 18.2.0 added the PR claim (absent in 18.1.2, present in 18.2.0 and 18.3.0): in its claim scope (a repo whose owner is in `LOOMWRIGHT_CLAIM_OWNERS`, by default `vikashruhilgit`), `automate-next-step.sh` `ns_claim_init` runs `pr-claim.sh session-check <holder>` and, under `--inline-phases`, stops unless the session's own environment carries the holder. A session can't set its own environment, so the kernel, which starts it, must.
- Defect evidence: observed (session 281 output; `pr-claim.sh scope` on the sandbox prints `in_scope`; `session-check` with none set answers `session_mismatch session=unset`, exit 13).

## Owner decisions
- 2026-12-03: "yes file and fix it".

## Design
- One holder per repo per machine: `loomwright@<short host>/studio-<owner>-<repo>` (Loomwright's `loomwright@<hostname -s>/<label>` shape, HOLDER_RE `^[A-Za-z0-9._:@/+-]{1,100}$`). Not per run: the run id is Loomwright's and unknown before the session starts, and a resume, `review_pr` or merge session of the same run must carry the holder the run file recorded at PICK. One drain per checkout (invariant 4) keeps two Studio runs from sharing it.
- Set only for the run sessions `automate/launch.ts` starts or resumes (every kind), on the start and every resume attempt. Any other session gets none, and a holder inherited from the daemon's environment is dropped.
- `LOOMWRIGHT_CLAIM_HOLDER` is a kernel-owned session env name, so no Loomwright host switch may name it.

## Acceptance criteria
- [ ] A kernel-started `/automate` run session (start and resume) has `LOOMWRIGHT_CLAIM_HOLDER` set to the repo's holder, and the holder passes Loomwright's HOLDER_RE.
- [ ] A session started without a holder has none in its env, even when the daemon's env has one.
- [ ] A holder Loomwright would refuse is `invalid_params` before any session row is written.

## Validation (must pass before merge)
1. `cd kernel && npm test`.
2. Running system: after reinstalling the kernel, the next ticket run passes PICK (no `claim_holder_not_in_session`) and its run file records `- claim_holder: loomwright@<host>/studio-vikashruhilgit-studio-sandbox`.

## Touches
kernel/src/sessions/kernel-env.ts
kernel/src/sessions/manager.ts
kernel/src/sessions/types.ts
kernel/src/automate/launch.ts
kernel/test/sessions-claim-holder.test.ts
kernel/test/automate-launch.test.ts
kernel/test/automate-resume.test.ts
kernel/test/automate-launch-routes.test.ts
docs/architecture/automate.md

## Status: pending

<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-12-04T09:32:23Z
- **Brief:** unknown
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/347
