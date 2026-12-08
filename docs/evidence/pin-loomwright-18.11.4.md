# Pinning Loomwright 18.11.4's cockpit

## Why it was needed

The owner updated Loomwright from 18.11.0 to 18.11.4 on 2026-12-08 through Update Loomwright (PR #393). 18.11.4's `capabilities.json` still declares no cockpit (`cockpit: null`), and Studio's pinned tables stopped at 18.11.0. So 18.11.4 had no exact pin (D53):

- the Loomwright page fell back to Catch up
- every command read as `outward`
- the version watcher's note listed every report as removed
- `kernel/test/loomwright-installed-cockpit.test.ts` failed locally

## What was checked (2026-12-08, 18.11.4 against 18.11.0)

- **Commands.** The same 22 command files. Two changed:
  - `janitor` (`commands/janitor.md`:43) adds `finalize-empty` to the executors its `act` calls. Line 5 still says the janitor "never pushes".
  - `review-pr` adds one sentence to its flags table: a run refused before its first drain round never dispatches.
- **The janitor now pushes.** This is the one effect change, and the reason 18.11.4 does not reuse 18.3.0's rows unchanged.
  - `scripts/janitor-report.sh` adds a `runfin` row (:116, :825-834). It covers a paused run file with no unchecked Queue row and at least one checked row. When `automate-helpers.sh finalize-empty <runfile> --check` answers `eligible`, the row's action is `run-finalize`; otherwise it is `none`.
  - `act` runs a picked `run-finalize` row as `automate-helpers.sh finalize-empty <runfile>` (:168, :1136).
  - finalize-empty's run end (`scripts/automate-trail.d/finalize.sh`:243, :266) calls `trail-pr <runfile> --reason done`, then `trail-pr --settle` in branch mode.
  - trail-pr pushes the run's trail and, outside branch mode, opens a trail PR with `gh pr create` (`scripts/automate-trail.d/trail-pr.sh`:587-593, :767-790). In branch mode it pushes to the metadata branch (`meta-pushed`, :472).
  - Studio's `janitor-act` runs `janitor-report.sh act --confirm <ids>` with the kernel's environment (`runJanitorScript`), so git and `gh` credentials are there and the push is real.
  - The older executors are unchanged and still do not push. In particular, `lane-remove` without `--abandon` refuses a lane whose metadata or commits are unpushed rather than pushing them (`automate-lanes.d/remove.sh`, `_lanes_remove_refusals`). So the 18.3.0 to 18.11.0 pins stay correct.

  So on 18.11.4 the `janitor` command and the `janitor-act` action are `outward`. `janitor-act`'s `refuses` changes from "acts only on the picked row ids; never merges or pushes" to "acts only on the picked row ids and never merges; a picked run-finalize row pushes that run's trail and may open its trail PR". Its approval card now says the action may push and open or update pull requests and never merges, instead of "it pushes nothing".

  The janitor command stays handled by `janitor-act`: under the run policy `janitor-report.sh` and `proc-registry.sh` are still denied to a session, as under `local-write`.
- **Scripts, by closure digest** (`closureSha256`, the same closures on both versions, re-derived by `pin-adoption.test.ts` against the 18.11.4 install).
  - Unchanged: the four other reports and the four setup scripts.
  - Changed: `automate-helpers.sh` and `janitor-report.sh`. Both reach `automate-trail.d/` (finalize-empty's owner check-off shape, `--check`, and the coordinator skip in `automate-helpers.d/resume.sh`). The janitor also has the `runfin` row above. `run-lock.sh` and `automate-trail.sh` change comments only.
  - `adapters/pr-claim.sh` is byte-identical.
- **`--check` is read-only.** The janitor report now runs `finalize-empty --check` for each candidate run file. In `finalize.sh` `--check` returns after the eligibility and checkout checks, before `run-lock.sh acquire` and before any write.
- **Reports, run.** Each pinned report ran under both versions in `~/studio-work/loomwright`, with `LOOMWRIGHT_HOST_MODE=1` and a scratch `LOOMWRIGHT_HOST_STATE_DIR`, and each exited 0.
  - Every JSON body has the same set of scalar paths on both versions: backlog 29, feature-scorecard 14, curation-status 24, machine-load 8, and loop-evidence (JSONL) the same paths per line.
  - The janitor differs in one path only, `summary/by_action/run-finalize`, which is a map key that appears because a row now has that action.
  - The signals' fields are present. Janitor `/summary/actionable` was **0 on 18.11.0 and 1 on 18.11.4**: 18.11.4 offers `runfin-4a658523`, `run-finalize` on `automate-2026-10-15-163325-L5` ("finalize-empty: eligible … (owner check-off)"). This is the run whose stuck `paused` state the new shape was written for. Backlog's values were the same on both versions: `/stale_runs` (1 entry), `/totals/unknown` (0) and `/totals/follow_up` (283).
  - `git status --porcelain --ignored` was identical before and after each version's run.
- **Setup status, run.** `setup-base-branch.sh status`, `setup-memory.sh check` and `setup-routing.sh status` printed byte-identical output on both versions. `setup-statusline.sh check` differs only in the install path it prints. The workspace is in branch mode (`on loomwright-meta`).
- **Command scripts.** `kernel/test/fixtures/loomwright/command-scripts-18.11.4.json` was built with the same extraction, which reproduces the committed 18.11.0 fixture byte for byte. Its lists equal 18.11.0's, because `finalize-empty` is a subcommand, not a script.

So 18.11.4 gets its own `COCKPIT_18_11_4` in `PINNED_COCKPIT_CONTRACTS`. It is 18.3.0's contract with the janitor command and `janitor-act` made `outward`. `PINNED_SETUP_STATUS` and `HOST_MODE_UNSAFE_REPORTS` reuse 18.3.0's rows.

## A test that read per version

lc-5's check that `NEEDS_A_RULING` holds only live gaps ran once per pinned version. On 18.11.4 the outward janitor runs under the run policy, which admits `automate-helpers.sh` and `run-lock.sh`, so those two stopped being gaps for that version alone, while 18.3.0 to 18.11.0's `local-write` janitor is still denied them. The list is shared by every version, so the check now asks whether each entry is a gap in **some** pinned version. A fixed gap still has to leave the list once no pinned version has it.

## Catch-up now copies from 18.11.4

`PIN_CATCH_UP_FROM` moves to 18.11.4, and `PIN_SCRIPT_SHA256` moves to 18.11.4's closure digests. Two digests change, and the closures themselves are unchanged. Catch-up would have withheld 18.11.4's backlog, janitor and `janitor-act` from 18.11.0 anyway, for the reason above. That is the mechanism working: it never copied the old `local-write` effect onto a janitor that now pushes. An adopted `janitor-act` now carries 18.11.4's `outward`.

## Not checked

- **Inside the app.** Nothing was walked in the app. Owner step: after the kernel picks up this build, open workspace 3's Loomwright page. It should show "Reports from Loomwright 18.11.4" with no Catch up banner. Cleanup should list the `runfin` row with a Run button, and its Ask card should say it may push.
- **The `run-finalize` act itself** was not run. It would write `## Status: done` to `automate-2026-10-15-163325-L5.md` and push it. That is the owner's call, from Cleanup.
- **The 28g claim-holder probes** were not re-run. `pr-claim.sh` is byte-identical to 18.11.0's.
- **Upstream wording.** `commands/janitor.md`:5 still says the janitor "never pushes", which 18.11.4's own `run-finalize` contradicts. That is Loomwright's to fix. Studio's pin follows what the scripts do.
- **Closure scan limit.** As in 18.11.0's note, the scan follows only top-level `scripts/<name>`, so a change in `scripts/adapters/` alone would not show up in the digest.
