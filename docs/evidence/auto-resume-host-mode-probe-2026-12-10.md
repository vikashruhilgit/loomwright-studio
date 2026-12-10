# Loomwright's auto-resume scan under host mode: probe (2026-12-10)

**Status:** probed against the real script; the premise of `kernel/src/loomwright/auto-resume.ts` (PR #413) holds.
**Install:** `~/.claude/plugins/cache/atelier/loomwright/18.13.1` (active install on 2026-12-10). Scratch roots only, never a real run.

## 1. The plugin's own call does nothing under host mode

The SessionStart hook ships `automate-auto-resume.sh scan --detach` (`hooks/hooks.json`). Run with `bash -x` on an empty git root, `LOOMWRIGHT_AUTO_RESUME_ARM` unset:

| Env | Trace | Effect |
|---|---|---|
| `LOOMWRIGHT_HOST_MODE=1` | `+ return 0` | nothing spawned |
| host mode unset (control) | `+ nohup bash …/automate-auto-resume.sh scan --root <root>` | a background scan starts |

So under Studio, where every Loomwright session runs in host mode, the hook never scans. Studio's scan is the only one, and the review's concern ("two scans per checkout") does not arise. If it ever did, each `fire` takes the run's O_EXCL claim (`<run_id>.auto-resume.claim`), so two resumers still never both act.

## 2. A plain `scan` (Studio's call) acts under host mode

A scratch root with a running `--parallel` run file and its `.lanes` table, lane status stubbed through the script's own seam (`LOOMWRIGHT_AUTO_RESUME_STATUS_JSON`, `{"lanes":[]}`):

```
LOOMWRIGHT_HOST_MODE=1 … automate-auto-resume.sh scan --root <root> --installed 18.13.1
auto-resume: held — nothing to resume (install)
auto-resume: held — nothing to resume (answer)
exit 0
```

`scan` without `--detach` reads the run and fires both triggers with host mode on.

## 3. Why the scan keeps host mode on (read, not probed)

`scripts/automate-lanes.d/common.sh` `_lanes_host_state` exits at once unless `LOOMWRIGHT_HOST_MODE=1`. Under host mode it reuses the lane's recorded host state dir (`<parent>.<lane>.host-state`). Loomwright's own comment there records the failure it prevents: a shared or new state dir meant FINALIZE's push was denied (`automate_run_unrun`, run automate-2026-12-09-005520). A `lane-launch --resume-run` without host mode would skip that reuse. This part is read from the code. No lane was relaunched for this probe, because that would need a real parked lane.
