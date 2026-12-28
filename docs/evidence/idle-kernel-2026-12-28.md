# What the kernel does with nothing running (2026-12-28)

For D241. Read-only on the installed kernel; all timing on a private copy of its database and state, in a sandbox with no network and no write outside the copy. The copies were deleted afterwards.

**Corrected the same day.** The first measurement below timed only the loop's steps, and its saving was hardly seen on the installed kernel: 5.26 s of processor time per 60 s before, 5.04 s after. The [second measurement](#the-whole-kernel-measured-again) found the larger cost.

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

## The whole kernel, measured again

The installed kernel with that change, read with `ps`, the app open and no run or session: 5.04 s per 60 s, later 3.59 s in 45 s, 5.55 s and 5.44 s per 60 s. That is 80 to 92 ms a second. More than half of it was on four helper threads, which a profile of the steps doesn't show.

This time the whole kernel ran on the private copy: every step and timer, the saved projects' real checkouts (read only), and the app's two live feeds and repeated reads replayed. The sandbox refused the network, the Keychain, signals and any write outside the copy. Chat, mail and notification text was replaced by filler of the same length. Processor time a second, means of 15 s windows after a minute's warm-up, main at `df069c89` and this change run in turn, twice:

| | Before | After |
|---|---|---|
| With the app's Loomwright page open | 69 and 68 ms | 19 and 19 ms |
| The kernel alone | 55 ms | 13 ms |

**The cause: a full clean-up of the kernel's memory every second.** `readBounded` reserved the largest size it allows, 2 MiB, for each file it read, however small. The unattended Loomwright update check reads two such files every second, about 3.7 MB reserved for a few KiB. V8 counts memory outside its heap, and that much new memory each second made it start marking the whole heap (47 MB) each second, on the helper threads. `--trace-gc` showed 43 full collections in 45 s with the heap at 48 MB and its limit at 89 MB. With that step-by-step marking switched off, the unchanged kernel fell from 55 to 27 ms.

Reserving only the file's own size took the copy from about 73 to about 34 ms with several app pages replayed. The rest came from reads that asked the database the same question every second, or for every request: the source of each project's last run (62 ms each time, over 16,000 queued rows), decided cleanup, kill and email cards, held notices, stopped runs and lane questions. They now keep their answer until a row is written (`sinceWrite`).

**New work is noticed as fast.** Six rows written by another program waited 41 to 924 ms before the change and 164 to 837 ms after. The loop still looks every second.

## The installed kernel, after both changes

At `192c06b7`, read with `ps` 60 s apart, the app open, no run, two minutes after start: 5.02 s of processor time a minute before, 1.28 s after. That is about 84 and 21 ms a second.

## Not shown

- Before the second change the copy showed 69 ms a second and the installed kernel 80 to 92. The gap was not traced. A longer-running kernel holds more memory, so each full collection costs more, but that is a guess.
- The Mac was doing other work, so single passes vary.
- The installed kernel was measured soon after its start, not after days of running.
- An update of Loomwright that is waiting for a safe point reads every past run's files each second while it waits. The copy showed it only because the sandbox stops the update. Not changed here.
