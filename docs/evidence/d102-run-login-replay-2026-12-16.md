# D102: the expired run login, replayed on a copy of the store (2026-12-16)

**What it shows.** Coordinator 651 of run `automate-2026-12-09-005520` failed `failed:auth` on the `cli-login` run provider. With D102, that raises one owner card that names the cause and the owner's one step. The next step end is held under the card, with no "Run step ended" card and no wake, and the owner's Retry queues one wake.

## The live case (owner's store, read only)

| Event | At (UTC) | What |
|---|---|---|
| 126547 | 02:21:04.541 | Step `20261215T173037962Z-bf0615` (session 645's `automate-lanes.sh lane-wait`) exited 0 |
| 126549 | 02:21:04.545 | `coordinator_wake` by `run_step`, queue 15050 |
| 126567 | 02:21:39.641 | Session 651 (`cli-login`) `running` → `failed:auth`; its output: "Failed to authenticate: OAuth session expired and could not be refreshed" |
| 126572 | 02:21:40.396 | `lw-manager-stop:651` queued; Manager 652 (API key, $0.17) ran and did nothing |
| 126585–7 | 02:23:55.881 | Step `20261215T174109583Z-aaf35c` (session 647's lane-wait) exited 0; notification 420 "Run step ended: automate-lanes.sh lane-wait", settled `told_owner`, `why: coordinator_failed:auth` |

At 02:28Z `claude auth status` (CLI 2.1.333, the stripped env) read `loggedIn: true`, `authMethod: "claude.ai"`, `loginExpiresAt: 2027-01-14T15:45:26.928Z`. The stored login was valid; the isolated session couldn't refresh its expired access token. That answers the D60 open question, and it means the provider's health read can't detect this case.

## The replay

`kernel/test/d102-run-login-replay-live.test.ts`, opt-in with `D102_LIVE_DB` pointing at a `.backup` copy (taken 2026-12-16 02:28Z) and a copy of `run-steps/`. The test rolls the copy back to event 126547, with coordinator 649, and puts back every later live event except the ones the kernel derives itself and Manager 652's. It puts 651 back as the live kernel ran it, then runs the kernel's step check at each live moment. No process, script or model runs.

```
outcomes:
  02:21:04.545Z  bf0615  exited  woke  (queue 15050, the same resume the live kernel queued)
  02:21:40.000Z  (no step ends; the pass notices 651 and raises card #200)
  02:23:55.882Z  aaf35c  exited  held  why: run_login_expired
  02:28:00.000Z  (nothing)
wake block after 651: run_login_expired
notifications since the cut: one, kernel:run-login, "Loomwright runs' sign-in on this Mac has expired"
wakes before Retry: [run_step bf0615]
after Retry (03:00Z) and a later pass: [run_step bf0615, run_login_card #200]: one wake, nothing more
```

The card as raised:

```
Loomwright runs' sign-in on this Mac has expired.
Loomwright work runs on this Mac's own Claude login (not Studio's API key), and run automate-2026-12-09-005520's session 651 could not sign in with it: "Failed to authenticate: OAuth session expired and could not be refreshed".
The kernel has stopped waking Loomwright runs on that login, so each one doesn't fail the same way.
What only you can do: open Terminal on this Mac, run `claude`, and sign in again if it asks (type /login). Studio can't sign in for you, and it won't switch Loomwright work to Studio's API key.
Approve (Retry): once you have signed in, the kernel resumes each run it held.
Deny (Leave it): the runs stay where they are, on the Tasks page; resume them there when you're ready.
```

Before the fix, the same unit test (`kernel/test/d102-run-login.test.ts`) run against `origin/main` failed as the live case did: the step settled `told_owner` with `why: coordinator_failed:auth`, and no card was raised.

**Not covered by the replay:** the Manager skip (`wakeStops`), which is a unit test (`manager-wake-beside-coordinator.test.ts`), and a real sign-in followed by Retry. That needs the owner's own terminal and is not run here.
