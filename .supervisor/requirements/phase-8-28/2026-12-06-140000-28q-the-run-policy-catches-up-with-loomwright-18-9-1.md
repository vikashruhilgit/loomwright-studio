# 28q — The run policy catches up with Loomwright 18.9.1

**As the** owner,
**I want** each call Loomwright 18.9.1 makes from a run session either admitted in its exact shape or denied with a recorded reason,
**so that** a page run gets through its worker's checks and its job close-out without breaking, and nothing new runs project code or reaches past the kernel.

## Why
On 2026-12-06 a page run ran on studio-sandbox: run `20261206-125135`, sessions 318, 319 and 320 (agent `lw-manager`), Loomwright 18.9.1. Its `tool_decision` deny rows (`~/.loomwright-studio/studio.db`, read-only), including its subagents' calls, which carry the same session ids, were:
- `bash_prefix_not_allowed`:
  - `bash -n <file>.sh`, the worker's syntax check (events 81104-81113);
  - `cp .supervisor/jobs/.brief-scratch.md .supervisor/jobs/pending/…` (80956);
  - `run-pin-mutations.sh` (81139, 81151);
  - `run-ground-truth.sh … --no-cmd` (81649);
  - `run-benchmark.sh` (81652);
  - `rules-audit-line.sh --root .` (81655);
  - `automate-helpers.sh closeout-others` (80685);
  - `npm test --prefix <checkout>` (81090);
  - the reviewer's `bash <checkout>/kazoo.sh` (81631) and `mktemp -d` (81628).
- `bash_shell_metacharacter`:
  - `reconcile-jobs.sh --finalize <brief> done < .supervisor/jobs/.outcome.md` (81679). The brief stayed in `jobs/in-progress/`.
  - `;`- and `&&`-joined commands (80669, 81062-81081, 81611, 81614, 81727). The run retried them one call at a time.
- `tool_not_allowed`: `SendMessage` to the run's own context-keeper, `to: aadc9fc8ad8c8bdd5` (81008).

The brief also named `worker-rule-selfcheck.sh`, `resolve-routing.sh seat …`, `find … -newer`, `printenv` and `stat -f`. None of them appears as a call in the run's events or transcripts.
- The worker's own result says "worker-rule-selfcheck.sh not run (hook bash_prefix_not_allowed)", but it never made the call.
- `resolve-routing.sh seat` is in 18.9.1's instructions (`commands/supervisor.md:46` and 15 more call sites).
- `printenv`, `find -newer` and `stat -f` are in no 18.9.1 or 18.10.0 instruction a run reads. The only hit is `stat -f` in `skills/context7-lookup/SKILL.md`, an example the run never reads.

**Re-derivation (the 28j approach).** The active install moved to 18.10.0 on the day, with 18.9.1 orphaned. So the conformance test ran live against 18.10.0 (`STUDIO_LIVE=1`), and the fixture was refreshed from it. The 18.9.1 → 18.10.0 diff is the usage-budget work, `launch-pad.md`, `review-pr.md`, `review-heal/SKILL.md` and line moves.
- 18.10.0 adds `automate-budget.sh check|fit` from the session, and `bash scripts/ci-local.sh --wait` (`agents/worker.md:109`).
- Nine cited past-the-rail lines moved.

## Owner decisions
2026-12-06, asked with the trade-offs:
- **The close-out redirect: "Admit exact shape".** Admit the whole command `bash <admitted reconcile-jobs.sh> --finalize .supervisor/jobs/in-progress/<brief>.md <done|failed> < <file>`, with `<file>` under `.supervisor/jobs/`. It is the rail's only redirect.
- **SendMessage: "Keep denied".** Whether the SDK keeps an agent id inside the session is unverified, and the run recovered without it.
- **`bash -n`, `cp`, `rules-audit-line.sh`, `resolve-routing.sh seat|seats|write-seats`: "suggest".** That was taken as the recommendation: admit all four, each by exact shape.
- **Keep denied, each with a reasoned row: "Keep all denied".** That covers `run-pin-mutations.sh`, `ci-local.sh`, `run-ground-truth.sh`, `worker-rule-selfcheck.sh`, `automate-budget.sh`, `npm test --prefix`, `bash <repo>/kazoo.sh` and `;`-chains.

## Acceptance criteria
- [ ] `bash -n <file>` is admitted only as exactly three words, the file a literal operand confined by the session gate. `bash -n -c …`, `bash -n a b` and `bash -n ../x` are refused (`checkout_confinement`). `bash -x f`, `bash -c …` and `bash f` stay `bash_prefix_not_allowed`.
- [ ] `cp` is admitted with no option, and every operand is confined as `mv`'s are: inside the checkout or its worktrees, not under `~/.claude`, `.git`, `.supervisor/automate/` or the run lock.
- [ ] The close-out redirect is admitted (`loomwright_finalize_stdin`) only:
  - at the admitted `reconcile-jobs.sh` path, so only where a run policy lists it;
  - with `--finalize`, a brief directly in `jobs/in-progress/`, and `done|failed`;
  - with exactly one ` < ` naming a plain relative path under `.supervisor/jobs/`.
  
  The session gate confines both paths, so a symlink out is refused. Every other redirect stays `bash_shell_metacharacter`.
- [ ] `rules-audit-line.sh` is admitted for the inline phases, and `resolve-routing.sh` allow-only (`seat|seats|write-seats`) for backlog, resume and review_pr.
- [ ] Each call kept denied has a reasoned row. `SendMessage` records event 81008.
- [ ] The conformance fixture is Loomwright 18.10.0, and the test passes in fixture and live mode.

## Validation (must pass before merge)
1. `cd kernel && npm test`, typecheck, and `STUDIO_LIVE=1 npx vitest run test/loomwright-conformance.test.ts`.
2. Running system: on the next page run on studio-sandbox:
   - the worker's `bash -n` runs;
   - Launch Pad's `cp` runs;
   - the completion tail's `reconcile-jobs.sh --finalize … < …` moves the brief to `jobs/done/`;
   - no `tool_decision` deny remains that has no row.

## Not covered
- `SendMessage`: kept denied until the SDK's routing of an agent id is probed (owner, 2026-12-06).
- Run `20261206-125135` and studio-sandbox#62 are not touched.

## Touches
kernel/src/sessions/run-confinement.ts
kernel/src/sessions/policy.ts
kernel/src/sessions/loomwright-scripts.ts
kernel/src/automate/launch.ts
kernel/src/automate/run-exclusions.ts
kernel/test/fixtures/loomwright-18.10.0-instructions.json
kernel/test/loomwright-conformance.test.ts
kernel/test/sessions-policy.test.ts
kernel/test/run-confinement.test.ts
kernel/test/automate-launch.test.ts
docs/architecture/automate.md

## Status: pending
