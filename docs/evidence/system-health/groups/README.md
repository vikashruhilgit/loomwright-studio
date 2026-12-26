# The better reading (D227, part 2)

The kernel groups the processes, says what started each group, adds up its CPU and memory, and reads the memory in use itself. Only the Memory dial changes on the page: the grouped list is part 3, so nothing in the app asks for `GET /health/groups` yet.

## What it costs

Measured with [bench.mjs.txt](bench.mjs.txt) on the owner's Mac (12 cores, 2026-12-26, 641 processes, load about 6) against `main` at `5be72879`. CPU is the whole cost, the tools it starts included, for one reading. Two rounds each.

| Reading | When it runs | Time | CPU |
|---|---|---|---|
| Today's, with Loomwright 19.2.0 | on the Dock's timer, and the page | 0.72, 0.78 s | 0.77, 0.83 s |
| The same with this change (adds `vm_stat`) | the same | 0.72, 0.83 s | 0.77, 0.86 s |
| `vm_stat` alone | | 0.002 s | 0.002 s |
| Groups | only when asked | 0.05 s | 0.05 s |
| Groups, with a fresh memory figure for each process (`top`) | when asked, at most every 30 s | 0.69 s | 0.69 s |

- The timer's reading costs the same as before. The two second-round figures differ by more than `vm_stat` costs, so that is the Mac's own noise.
- A page that asks for groups every 5 seconds would use about 3% of one core, 2% of it for `top`. Today's reading at that pace uses about 15%.
- `top` is there because `ps` misses compressed memory: one process read 209 MB in `ps` and 350 MB in `top`. If `top` fails, `ps`'s figure is used and `memory_from` says `resident`.

## The memory in use

App + wired + compressed, from `vm_stat` ([D228](../../../decisions/D228.md)). In one live reading, 16.7 GB: apps 7.4, wired 2.7, compressed 6.6. The old way gave 15.5 GB from the same reading. The pictures `system-health-memory-live-*` show the card on that reading.

**Not compared with Activity Monitor yet.** To check: open Activity Monitor, choose the Memory tab, and read **Memory Used** in the box at the bottom. Compare it with the Memory dial at the same moment; the amount moves by a few hundred MB from second to second. App Memory, Wired Memory and Compressed stand beside it, and About on the card lists the same three.

## Who started it, on the live Mac

Read-only, through the real `ps`, `top`, `lsof` and session files, with harmless sleeping processes named like test runs:

- Four started by a Claude session: one group, 4 runs, with that session's title and folder.
- One whose parent and group leader had both ended: its own group, "ended", with its folder and no session named.
- Every open app was one group with its helpers. System services read "unknown", because macOS starts them the same way it adopts a process whose parent ended.

What it can't say:

- A process that outlived its parent while its group's leader still runs is "unknown", even if a session probably started it.
- An app's services that macOS starts itself (Safari's page processes, for example) are grouped under their own name, not the app's.
- Test runs are known by tool: Vitest, Jest, Playwright and pytest. Another tool's runs count under the session or app that started them.

## What it reads and keeps

- No environment is read. Command lines are matched in memory, as today. Of each, only the app's, the program's or the script's file name leaves the kernel.
- A session's title comes from `~/.claude/sessions/<pid>.json`, only for a running session, and only when the file names the same process and start time. The other files in that folder are not opened.
- Nothing is stored, and nothing is stopped or signalled.
