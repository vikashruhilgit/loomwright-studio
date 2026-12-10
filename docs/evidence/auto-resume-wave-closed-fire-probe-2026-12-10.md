# Loomwright's `fire --trigger wave_closed`: what it answers (probe, 2026-12-10)

**Status:** probed against the real script. `kernel/src/loomwright/coordinator-wake.ts` (`fireAnswer`, D69) branches on these lines.
**Install:** `~/.claude/plugins/cache/atelier/loomwright/18.13.1`, the active install when the probe began on 2026-12-10. The resumed, claim-held and not-merged cases were re-run on 18.14.0, which became active the same day, with the same lines; the two versions print identical answer lines. The probe used a scratch git root and a throwaway run file (`automate-2099-01-01-000000`), never a real run.
**Why:** the review of PR #415 pointed out that the kernel decides from `fire`'s words, and that those words had been read from the script's source but never seen from a run.

## Setup

- **Run file:** a scratch repo whose `.supervisor/automate/<run>.md` has `# Automate Run:`, `## Status: running` and `## Run Config` with `- parallel: true`.
- **Script seams:**
  - `gh` is a stub that prints the state given to it (`LOOMWRIGHT_GH_BIN`).
  - Lane status comes from a JSON file (`LOOMWRIGHT_AUTO_RESUME_STATUS_JSON`).
  - `LOOMWRIGHT_AUTO_RESUME_LAUNCHER=/usr/bin/true` is the kernel's host launcher.
  - `LOOMWRIGHT_HOST_MODE=1` is set.
- **Isolation:**
  - `LOOMWRIGHT_DESKTOP_NOTIFICATIONS=0`.
  - `LOOMWRIGHT_WEBHOOK_DRY_RUN=1`.
  - A scratch `HOME`.
- **Command:** `bash automate-auto-resume.sh fire .supervisor/automate/<run>.md --trigger wave_closed --pr https://github.com/o/r/pull/9`.

## Answers (stdout, exit code 0 in every case)

| Case | Line | Kernel reads it as |
|---|---|---|
| Merged, run lock clear | `auto-resume: wave_closed — resumed the coordinator (pid 41741) — https://github.com/o/r/pull/9 merged` | resumed: the kernel queues the coordinator |
| The same fire again, in the claim's grace | `auto-resume: held — claimed by pid 41741 (wave_closed, since 2026-12-10T14:32:04Z)` | held: handled (the kernel's own unused claim is `own_claim_grace`) |
| PR open | `auto-resume: held — https://github.com/o/r/pull/9 is not merged (OPEN)` | retry |
| `gh` read nothing | `auto-resume: held — https://github.com/o/r/pull/9 is not merged (unreadable)` | retry |
| `pause_after_wave: on` | `auto-resume: held — pause_after_wave is on — the owner resumes each wave (/automate --resume automate-2099-01-01-000000)` | held: handled |
| A lane `awaiting_input` | `auto-resume: held — a question to the owner is open (L1 question)` | held: handled |
| Lane status not JSON | `auto-resume: held — lane status unreadable (fail closed)` | retry |
| `## Status: paused` | `auto-resume: held — run status is paused, not running` | retry (the kernel's own check stops it first) |
| Not a run file | `auto-resume: held — not a run file: .supervisor/automate/automate-2099-01-01-000000.md` | retry |

Read from the source, not run:
- `another driver is live (<run-lock probe line>)` and `the owner stopped auto-resume`, read as handled.
- The token-ceiling holds, read as handled.
- The claim-contention holds `another resumer is reclaiming the claim` (line 272 in 18.13.1 and 18.14.0) and `claim taken by another resumer` (line 276), read as handled. They are the same claim check as the probed `claimed by pid` hold, reached when two resumers race to reclaim a dead claim.
- `FAILED to start the coordinator`, read as retry. It cannot happen under a host launcher, which never fails the script's liveness check.

## Side effects that shape the kernel's retry

- **Each held `wave_closed` fire appends to the run's `## Progress`** (`_ar_progress "held — wave_closed …"`). Two `not merged` fires wrote two `auto-resume` lines. So the kernel retries an answer no sooner than `FIRE_RETRY_MS` (5 min), not every 15 s pass.
- **A held answer from the claim check writes nothing:** `_ar_claim` returns before any progress write.
- **A resumed fire leaves its claim in place** (`<run>.auto-resume.claim`, handed to the launcher's pid for the grace window). The second fire showed it held.

## What the kernel does with it

- Any answer it can't read, an unknown wording from a later Loomwright included, is retried and never recorded as handled. The kernel fails toward the wake.
- A merge counts as handled only after a hold that hands the run to someone else (another resumer or driver) or to a rule the owner set.
- Re-run this probe when the active Loomwright install changes `automate-auto-resume.sh`.
