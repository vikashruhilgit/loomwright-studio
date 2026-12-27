# Wright's voice without the choppiness: what was checked

Why the voice sounded choppy in the owner's first talk with it, and what changed ([D233](../../../decisions/D233.md)). Measured on the owner's Mac on 2026-12-27. Only the owner's own listening test used the microphone or a speaker. The rest is computer voices in memory.

## The sound: what the owner heard

A blind test, four ways of playing the same answer, each twice, with the real microphone. "Came back" is the voice in the microphone after echo removal, in dB against how loud it was played: half of the time below the first number, at most the second.

| Way | The owner | Came back |
|---|---|---|
| Through echo removal (as it was) | worse | -58 to -61, at most -24 |
| The same, and the listener can't touch the voice | worse, the same as the one above | -45 to -59, at most -14 |
| **Beside echo removal (now)** | **better** | **-76, at most -27** |
| No echo removal | better, the same as the one above | -17, at most -12 |

In all eight nothing lowered, paused or ended the voice, and no sound was late. So what the owner heard there is what macOS does to a phone call's sound. Its log shows it: a cut to 24 kHz, equalisers and 4 dB more.

**The real talk was worse than this test.** Whether the listener also touched the voice there is not known. The next real talk will show it: `log show --last 1h --predicate 'subsystem == "wright-listener"'`.

## The listener: its own echo ended the answer

Echo removal lets short bursts through. The old tests used an echo that never changes, and one of them passed while the voice was lowered, silent for 0.8 s and began its sentence again. So "6 of 6" for its own voice in [the earlier evidence](../wright-answers-aloud/README.md) said less than it seemed.

| Checked | Before | After |
|---|---|---|
| Alone, 3% and 9% of the voice in bursts of 0.1 to 0.2 s | the answer at 9% ended by itself | even |
| Alone, 6% and 13% | both ended by themselves | even |
| Alone, 9% and 13% in bursts of 0.3 to 0.5 s, more than was measured | not run | even |
| Alone, a steady 0.3% to 60% | evenness was not checked | 6 of 6 even |
| "Stop", four voices, none to 3% coming back | 12 of 12 | 12 of 12, at most 0.16 s after the word |
| "Stop" among bursts | 3 of 3 | 3 of 3 |
| "Stop" at 30%, 15% and 8% of the usual loudness | 3 of 3 | 3 of 3 |
| Talking over it, a cough, typing, a fan, "yeah" | as in D231 | the same |

"Even" means never lowered, paused, begun again or ended.

How much a sound is a copy of what was played, from 0 to 1 (over 0.5 is echo), offline in made-up rooms: its own voice 0.8 to 0.98 near the speaker, 0.5 to 0.7 in a room as loud as the direct sound, and 0.4 to 0.5 far away. Somebody else's is over 0.5 in 0.3% of 3,640 pieces, and then counts up to 0.2 s later.

## The rest of the room sound

The owner still heard a little of a room in the test. It isn't added by Studio: the voice is the same, sample for sample, as the `say` command's file, it dies away within 0.05 s of the last sound, and the test's higher loudness only made it louder, without clipping. What is left is what macOS does for the Mac's own speakers, the speakers, and the room. These can't be told apart without listening. Wired headphones would: if it is gone there, it is the speakers or the room.

## Not proven

- How the fix sounds in a real talk.
- Real echo against made-up echo: if a room blurs it too much to be known, the rules from before still hold.
- Headphones, Bluetooth, and a device that changes in the middle of an answer. Both engines start again together, but this was only read and built, not tried.

## How

`npm run test:listener`, then `listener-tests <model>` with `burst1` to `burst4`, `soft`, `alone1`, `alone2`, `stop1`, `stop2` and `cutin` ([app.md](../../../architecture/app.md)). The rules for bursts are also in the part that needs no speech files, so CI runs them.
