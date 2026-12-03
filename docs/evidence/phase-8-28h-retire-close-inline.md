# Phase 8 item 28h: Retire's close parked a run that never saved its phase mode

**Date:** 2026-12-03. **Loomwright:** 18.3.0. **Kernel:** `main` d835616f (28a, 28c, 28d, 28f and 28g installed). **Sandbox:** `vikashruhilgit/studio-sandbox`, branch mode.

## What was seen

The owner retired run `20261203-163153` in the app. That run's first PICK had stopped on 28g's `claim_holder_not_in_session` before Loomwright saved anything. The kernel's close, `kernel/src/loomwright/run-close.ts` as of 28c, did two things:

1. It ran `queue-checkoff … abandoned` for both items. Both lines now read `- [x] …  # abandoned: retired by the owner in Loomwright Studio`.
2. It ran `automate-next-step.sh --resume <checkout>/.supervisor/automate --run 20261203-163153 --session-id studio-retire-20261203-163153`, with no `--inline-phases`.

The `automate_run_retired` event (id 53061, `2026-12-03T11:51:43.677Z`) recorded:

```json
"loomwright": {"abandoned": ["…ticket-github-vikashruhilgit-studio-sandbox-54-ca95dff4.md", "…ticket-clickup-86bd8cwxa-34ec1b82.md"],
               "close": {"outcome": "parked", "do": "park", "status": "paused", "pause_reason": "phase_relay_unavailable"}}
```

The run file read `## Status: paused`, with `- pause_reason: phase_relay_unavailable` and the progress line `phase-check: unavailable — no claude on PATH`.

## Why

- Loomwright saves a run's inline mode in `<run>.next-step.json` as `flag_inline_phases` (18.3.0 `automate-next-step.sh` line 4336). Neither this run's state file nor the earlier retired run's carried it.
- Without that flag, the driver treats the run as fresh phases (`ns_fresh`, line 740). Fresh phases run `phase-check` before PICK (`ns_phase_guard`, lines 1866-1875), and that check needs `claude` on `PATH`.
- `automate-helpers.sh phase-check` in the sandbox answered `phase-check: ok` with an interactive shell's `PATH`. With the kernel service's `PATH` (`/opt/homebrew/bin:<nvm node>/bin:/usr/bin:/bin:/usr/sbin:/sbin`, read from the launchd plist) it answered `phase-check: unavailable — no claude on PATH`.

## The fix, checked by hand

The same resume, with the service's exact `PATH`, plus `--inline-phases` and `LOOMWRIGHT_CLAIM_HOLDER` set to the run's recorded `- claim_holder:`:

```
env -i HOME=$HOME PATH=<service PATH> LOOMWRIGHT_CLAIM_HOLDER=loomwright@MacBook-Pro/20261203-163153 \
  bash <install>/scripts/automate-next-step.sh --resume .supervisor/automate --run 20261203-163153 \
  --session-id studio-retire-20261203-163153 --inline-phases
```

The last line answered `{"do":"done","step":"terminate","run_id":"20261203-163153","item":null,"pr":null,"coordinator_model":"session","status":"done","remaining":0}`. The run file reads `## Status: done`. The trail was meta-pushed (`trail-pr: meta-pushed loomwright-meta`, branch mode), with no PR. This finished the owner's Retire on that run. 28h makes the kernel's close make the same call.
