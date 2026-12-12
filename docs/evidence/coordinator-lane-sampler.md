# The parallel coordinator's `lane-sampler.sh` (2026-12-12)

## The gap
Studio refused Loomwright's wave sampler on every Studio-driven `/automate --parallel` run. The sampler never ran, so
`automate-hold.sh tick-run` never ran either. The owner's machine hold rule (D70) was never evaluated mid-wave, and
`run_hold_entered` / `run_hold_released` never fired. From the store (`sqlite3 -readonly`, `events`):

| event | at (UTC) | session | Loomwright | command (tail) | decision |
|---|---|---|---|---|---|
| 98411 | 2026-12-08 17:04:09 | 339 | 18.11.4 | `--parent-run-id automate-2026-12-08-223227 --parent-pid $PPID` | deny `bash_shell_metacharacter` |
| 98860 | 2026-12-09 01:29:24 | 343 | 18.11.4 | `--parent-run-id automate-2026-12-09-005520 --parent-pid $PPID` | deny `bash_shell_metacharacter` |
| 108450 | 2026-12-11 19:23:23 | 487 | 18.16.1 | `--parent-run-id automate-2026-12-09-005520 --parent-pid 20275` | deny `bash_prefix_not_allowed` |

Session 487's transcript shows that 108450 was issued with `run_in_background: true`. The run policy reads only
`command`, so that is the detached form the coordinator uses. A trailing `&` stays a refused metacharacter.

## Root cause
- **Studio (fixed here):** `AUTOMATE_PARALLEL_SCRIPTS` (`kernel/src/automate/launch.ts`) left the sampler out on
  purpose, and `run-exclusions.ts` recorded it as "posts outward past the approval gate". That did not hold. The
  sampler's crossings call `send-webhook.sh`, which posts only to the webhook URL the owner set (user-scope
  `~/.claude/loomwright/egress.json` or `LOOMWRIGHT_WEBHOOK_URL`). The already-admitted `automate-lanes.sh` takes the
  same path (`automate-lanes.d/notify-guards.sh`). The sampler's other children are `automate-hold.sh tick-run` (no
  push, no kill), `machine-load.sh`, `ci-slot.sh status` and `proc-registry.sh register`. The coordinator's admitted
  `lane-launch` and the driver already run that last one.
- **Not derived from `capabilities.json`:** #432 derives policy only for cockpit starts (`loomwright/action-policy.ts`).
  Kernel run policies, the coordinator's included, stay hand-kept. The active install (18.16.1) declares no `scripts`.
- **Loomwright (a separate gap, not fixed here):** on Loomwright main (#1162), the `/automate` declaration is keyed to
  `commands/automate.md`'s text (`build-capabilities.sh` `named_scripts` over the command doc and its split parts, plus
  `via` docs). It names none of `skills/automate-loop/lanes.md`'s coordinator scripts: `lane-sampler.sh`,
  `automate-wave.sh`, `automate-budget.sh` and `automate-trail.sh` are in neither `runs` nor `mentions`. If Studio's run
  policies are ever derived from the declaration, Loomwright must declare these first, for example with a `runs` entry
  `via: skills/automate-loop/lanes.md` (scoped to `--parallel`).

## The admitted shape
For the coordinator role only (`ToolPolicy.loomwrightLaneCoordinator`), the admitted command is exactly:

`bash <active install>/scripts/lane-sampler.sh --parent-run-id <the coordinator's own run id> --parent-pid <digits>`

The two pairs may come in either order. Nothing else is admitted.
- **Pinned run id:** a resume is pinned at launch (`loomwrightRunId`). A new run's coordinator is pinned per call by
  the gate to its checkout's one running parallel run (`soleRunningParallelParent`, the lane watch's own attribution).
  No running parallel run, or two, pins nothing, and the call is refused.
- **Still refused:** `$PPID` or any expansion, a foreign run id, a pid of 0 or with a leading zero, `--root`,
  `--fleet-log`, `--interval`, `--max-samples`, `--once`, `--help`, a repeated pair, `&`, and every non-coordinator
  policy.

## Live acceptance (read-only harness)
`live-108450.harness.ts` (under `coordinator-lane-sampler/`) reads event 108450 and session 487's checkout with
`sqlite3 -readonly`. It resolves the admitted paths from the real 18.16.1 install and decides the exact command with
this branch's kernel policy. It writes nothing. Output, 2026-12-12:

```json
{
  "event": { "id": 108450, "recorded": { "decision": "deny", "reason": "bash_prefix_not_allowed" } },
  "session_487_checkout": "/Users/vikashruhil/studio-work/loomwright",
  "sampler_path_admitted": ["/Users/vikashruhil/.claude/plugins/cache/atelier/loomwright/18.16.1/scripts/lane-sampler.sh"],
  "coordinator_resume_pinned_to_005520": { "decision": "allow", "reason": "bash_prefix_allowed" },
  "coordinator_fresh_pinned_from_checkout": { "pinned_run_id": "automate-2026-12-09-005520", "decision": { "decision": "allow", "reason": "bash_prefix_allowed" } },
  "foreign_run_223227": { "decision": "deny", "reason": "bash_prefix_not_allowed" },
  "ppid_form_98411": { "decision": "deny", "reason": "bash_shell_metacharacter" },
  "sequential_backlog_policy": { "decision": "deny", "reason": "bash_prefix_not_allowed" }
}
```

To rerun: `cd kernel && npx vitest run --root . --dir ../docs/evidence/coordinator-lane-sampler` (vitest collects only
`*.test.ts`, so copy the harness to a `.test.ts` name in a scratch directory and point `--dir` at that directory).

## What still waits for the live system
The full proof comes after the parent installs this kernel, on the next parallel wave:
- a `tool_decision` `allow` event whose command is `…/lane-sampler.sh --parent-run-id <run>`;
- a running `lane-sampler.sh --parent-run-id <run>` process beside the coordinator;
- a new line in `<run>.fleet.log` for each sample.
