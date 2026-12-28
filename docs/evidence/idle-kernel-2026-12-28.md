# What the kernel does with nothing running (2026-12-28)

For D241. Read-only on the installed kernel; all timing on a private copy of its database and state, in a sandbox with no network and no write outside the copy. The copy was deleted afterwards.

## The installed kernel, from outside

- 2.46 s of processor time in 24 s: about 10% of one core, steady, with no run, no session and no child process.
- `kernel.err.log`: 83,745,156 bytes, 475,094 lines. 471,984 of them were eight distinct "cockpit field dropped" warnings from Loomwright 18.17 and 18.18 (19.3.0 drops nothing). About 2,700 were "kernel event loop held up to".

## One pass of the main loop's steps, on the copy

Processor time per pass, 60 passes one second apart, main at `6465a0bc` and this change run one after the other, twice.

| Step | Before | After |
|---|---|---|
| Loomwright pages (`cockpitDueWork`) | 23.9 and 24.1 ms | 7.3 and 7.6 ms |
| Manager wakes (`wakeManagersDueWork`) | 13.8 and 13.8 ms | 4.5 and 4.8 ms |
| Every step together | 44.9 and 45.0 ms | 18.2 and 19.9 ms |

The averages include the first pass, which reads everything once (55 to 60 ms for the pages step, before and after).

Where it went: `settleLaneCards` asked for each of about 190 cards' last delivery with its own query over 235 deliveries (18 ms). `wakeStops` read the project's run folder, 771 run files, once for each stop that got that far (about 9 ms a pass).

## Not shown

- One pass a second at 45 ms explains about half of the 10%. The rest was not traced: the app was connected and its requests were not replayed.
- The Mac was doing other work, so single passes vary.
- The installed kernel has not run this change yet.
