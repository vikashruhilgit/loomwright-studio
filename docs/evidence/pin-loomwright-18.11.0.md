# Pinning Loomwright 18.11.0's cockpit

## Why it was needed

The owner's installed Loomwright is 18.11.0 (`~/.claude/plugins/cache/atelier/loomwright/18.11.0`). Its `capabilities.json` still declares no cockpit (`cockpit: null`). Studio's pinned tables stopped at 18.7.1, so 18.11.0 got no exact pin (D53). The Loomwright page fell back to Catch up (#383, #390), which adopts an 18.7.1 entry only when the script's bytes, and the bytes of everything it runs, still match. Four entries did not match: backlog (`scripts/automate-helpers.sh`), janitor and `janitor-act` (`scripts/janitor-report.sh`, through `automate-helpers.sh`), memory (`scripts/setup-memory.sh`) and providers-routing (`scripts/setup-routing.sh`). Catch-up never copies command effects, so every command read as `outward` until a pin was written. That is the strongest effect, and it is what the page showed for the owner's `/automate --backlog … --parallel 3 --limit 42` start on workspace 3. `kernel/test/loomwright-installed-cockpit.test.ts` failed locally for the same reason (CI has no install and skips it).

## What was checked (2026-12-08, 18.11.0 against 18.7.1)

- **Commands.** The same 22 command files. Three changed:
  - `automate` rewords one line about when `resume.md` is read.
  - `launch-pad` gains a usage-budget start check (`automate-budget.sh check --kind launch-pad`, once, before DISCOVER) and `--files` on its Phase 7 line.
  - `review-pr` gains the same check (`--kind drain-round --pr <url>`, once, before the first round) and a `budget_deferred` decision that starts nothing.

  `automate-budget.sh`'s header says `check` and `record` each "Writes nothing". `check --pr` reads the PR with `gh pr view`. With no budget source configured, or as a running step of `/automate` (`LOOMWRIGHT_RUN_ID` set), neither makes a call. So no command's strongest effect changes, and no command changes whether it takes the run lock.
- **Scripts, by closure digest** (`closureSha256` over the pinned closures, which are the same set of files on both versions). These are unchanged: the four other reports, `setup-base-branch.sh` and `setup-statusline.sh`. These changed, and the differences were read:
  - `automate-helpers.sh` adds a `run-archive` dispatch to `automate-trail.sh`, and `automate-trail.d/finalize.sh` adds `run_archive`, factoring finalize-empty's checkout lookup and run end into `_fe_resolve` and `_fe_run_end` with the same steps. `run-lock.sh` changes one comment. Neither `backlog --json` nor `janitor-report.sh --json` / `act` calls `run-archive` or finalize-empty.
  - `setup-routing.sh` adds a `write-run.sh --check-repo` gate inside `provider_write_usable`, which only `apply` calls. `do_status` is unchanged.
  - `setup-memory.sh` itself and `setup-memory.d/` are unchanged. Its closure changed in `run-root.sh` (new hook-only `lw_session_dir` functions) and `send-telemetry.sh` (moves into the payload's session dir). `check` reaches neither: `emit-script-event.sh` runs only on `apply`.
  - `adapters/pr-claim.sh` is byte-identical.
- **Reports, run.** Each pinned report ran under both versions in `~/studio-work/loomwright`, with `LOOMWRIGHT_HOST_MODE=1` and a scratch `LOOMWRIGHT_HOST_STATE_DIR`, and each exited 0. Every JSON body has the same set of scalar paths on both versions: backlog 29, janitor 18, feature-scorecard 14, curation-status 24, machine-load 8, and loop-evidence (JSONL) the same paths per line. The signals' fields are present: janitor `/summary/actionable` (1), and backlog `/stale_runs` (1), `/totals/unknown` (0) and `/totals/follow_up` (283). `git status --porcelain --ignored` was identical before and after each version's run.
- **Setup status, run.** `setup-base-branch.sh status`, `setup-memory.sh check` and `setup-routing.sh status` printed byte-identical output on both versions. `setup-statusline.sh check` differs only in the install path it prints.
- **Command scripts.** `kernel/test/fixtures/loomwright/command-scripts-18.11.0.json` was built with the same extraction, which reproduces the committed 18.3.0 and 18.7.1 fixtures byte for byte. It differs from 18.7.1 only in `launch-pad` (`automate-budget.sh`, `usage-budget.sh`) and `review-pr` (`automate-budget.sh`, `dispatch-pr-review.sh`, `usage-budget.sh`). Rulings:
  - `automate-budget.sh` is **not admitted**. Run-exclusion row `automate-budget` records the owner's 28q ruling (2026-12-06): a session's direct budget call reaches an external budget CLI and history store outside the kernel, and the kernel owns a run's limits (D24, invariant 3). When the call is denied, Loomwright reads the check as unknown and fails open, so the unit still starts. The lc-5 test's `RULED_OUT` list names that row for `launch-pad` and `review-pr`, and asserts the row exists and names the script. An admission was tried first and the conformance sweep caught it (`review_pr: without automate-budget.sh … a row absorbs`).
  - `usage-budget.sh` (both commands) and `dispatch-pr-review.sh` (`review-pr`) are only mentioned: a pointer to where the budget settings are documented, and a description of the detached drain. They go in the lc-5 test's `MENTIONED_ONLY` list. `dispatch-pr-review.sh` starts a headless `claude` the kernel does not own, so it stays out of every policy.

So 18.11.0 reuses 18.3.0's rows unchanged in `PINNED_COCKPIT_CONTRACTS`, `PINNED_SETUP_STATUS` and `HOST_MODE_UNSAFE_REPORTS`.

## Catch-up now copies from 18.11.0

`PIN_CATCH_UP_FROM` is documented as the newest pinned version, so it moves to 18.11.0, and `PIN_SCRIPT_SHA256` moves to 18.11.0's closure digests. Four of them change, and the closures themselves are unchanged. Without this move, a later version byte-identical to 18.11.0 would have had its backlog, janitor, memory and routing entries withheld for differing from 18.7.1. The tests that used 18.11.0 as the unpinned version now use `99.0.0`. The installed-install Catch up test now runs on a copy of 18.7.1's pinned scripts relabelled `99.0.0`, which still shows the #383 split: machine-load is adopted and the janitor is withheld.

## Not checked

- **Inside the app.** Nothing was walked in the app. Owner step: after the kernel picks up this build, open workspace 3's Loomwright page. It should show "Reports from Loomwright 18.11.0" with no Catch up banner, and the Automate action's effect should come from the pin.
- **The 28g claim-holder probes** were not re-run. `pr-claim.sh` is byte-identical to 18.7.1's.
- **The budget checks with a budget source configured.** None is configured on this machine. A cockpit `/launch-pad` or a `/review-pr` run is denied its direct `automate-budget.sh check` (28q), and its fail-open answer was read from the header, not observed in a session.
- **Closure scan limit.** The closure scan follows only top-level `scripts/<name>`. `setup-routing.sh`'s new call to `adapters/providers/write-run.sh` is not in its closure, and neither is `automate-budget.sh`'s `adapters/usage-budget.sh`. Neither is on a path the pin runs (`status`, `check`), but a change in those adapters alone would not show up in the digest.
