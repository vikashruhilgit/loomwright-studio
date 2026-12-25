# A lane the owner stops stays stopped (D208)

Taken 2026-12-25 with the real Loomwright 19.2.0 scripts, a stub `claude` and a temp folder. Never the live run.

| File | What it shows |
|---|---|
| `probe.sh`, `probe-output.txt` | Loomwright alone: a held lane refuses every way of starting it (exit 4), and a lane's planning session survives `lane-remove --stop` and the end of the lane's own process |
| `proof.sh`, `proof.ts`, `proof-output.txt` | This kernel on the same scripts, in two processes (the second is the restart): the stop holds, the planning session ends, nobody is woken for that lane, the Manager's Restart and a relaunch are refused before and after the restart, another lane's death still wakes the coordinator, and Continue brings the lane back each of its three ways |
| `replay-on-old-code.txt` | `kernel/test/lane-owner-stop.test.ts` against the kernel before the change: the wake for `state L35 died` and the accepted "Restart L35" |

Run the proof from `kernel/`: `bash ../docs/evidence/owner-stop-stays/proof.sh <temp dir>`.

For Loomwright: `lane-remove --stop` and the `_lane-run` wrapper do not end the lane's own phase session. Studio now does it on its Stop; a lane stopped from a terminal still leaves one running.
