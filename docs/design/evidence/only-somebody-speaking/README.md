# Only somebody speaking counts: what was checked

The owner talked to Wright with a 4-month-old baby near the Mac. Studio took the baby's sounds for words, and Wright waited for them ([D234](../../../decisions/D234.md)). Measured on the owner's Mac on 2026-12-27, in memory: no microphone, nothing played, nobody recorded.

**The sounds.** The baby is made up by the test: crying, "ba ba ba", cooing. macOS's classifier scores its cry 0.9 as a baby's. Chewing is made up too. The cough and the two pieces of music are real recordings that came with Apple's music apps. The people are the Mac's own voices. The baby is as loud as the person beside it.

## Before and after

| Checked | Before | After |
|---|---|---|
| **A baby, chewing, a cough or music while Wright has something to say: its answer begins** | **0 of 7** | **7 of 7, within @BEGIN@ s** |
| Words shown or sent for those sounds | 2 of 7 ("Black, black, black, black, black, black.") | 0 of 7 |
| **A question beside a baby that goes on: it is sent** | **0 of 6** | **@Q@** |
| "Yes." and "Stop." beside a baby: sent | 0 of 6 | @SHORT@ |
| The same sounds over Wright's voice: it goes on evenly | 7 of 7 | @OVER@ |
| "Stop", cutting in and "yes" when the baby began before Wright's answer | can't happen: the answer never began | @LATE@ |

"Before", the owner's question was not lost for good. It would have gone, with the baby's words in it, once the room was quiet.

## What had to stay as it was

| Checked | After |
|---|---|
| "Stop" over a long answer, four voices, none to 3% of the voice coming back | @STOP@ |
| "Stop" among bursts of Wright's own voice, and at 30%, 15% and 8% of the usual loudness | @SOFT@ |
| Talking over it, a cough, typing, a fan, "yeah" | @CUTIN@ |
| Wright alone in the room, 0.3% to 60% of its voice coming back, and in bursts | @ALONE@ |
| A pause in the middle, noise, sound that stops | @EDGES@ |
| **From the last sound to the words being sent, in a quiet room** | **@TALK@ s (before: 0.83 to 0.87)** |

Two things went wrong while this was built, and were fixed before these runs:

- Long bursts of Wright's own voice ended its answer, because the classifier took them for a person. Now the helper compares the sound with what Wright just played once more before it silences the voice.
- About one run in six missed or was late for a "stop" that began a second after a burst. The burst had passed for speech, and "nobody has spoken for 1.2 s" was true before the classifier had heard the new sound. Now a sound that has only begun gets 0.6 s first. After that, 48 of 48 were in time, and the same case came up in 7 of them.

## What it costs

| The helper, share of one core | Before | After |
|---|---|---|
| Quiet room | 2.1% | @CALM@ |
| Somebody talking | 5.2% | @BUSY@ |
| Memory at most | 114 MB | @MEM@ |

## Why the classifier can be trusted this far

- 187 voice samples that come with macOS, in many languages: speech was found in every one. Inside a sentence it was unsure for 0.7 s at most, so 1.2 s without speech is the end of it.
- 42 made-up clips, "Stop." to whole sentences by six voices: all found, also at a fifth of the loudness.
- The same 42 with a baby as loud as the voice: all found beside crying and babble, 41 beside cooing. With the baby twice as loud: 40 beside crying, 42 beside babble, 36 beside cooing.
- The made-up baby alone and music: at most 0.27 on the scale where 0.4 counts as somebody.

## Not proven

- **A real baby.** Real babble may sound more like speech than the made-up one. After a real talk, the log says how many sounds were taken for nobody: `log show --last 1h --predicate 'subsystem == "wright-listener"'`. Recordings that could be used: the 40 clips of crying in [ESC-10](https://github.com/karolpiczak/ESC-50) (CC BY, 18 MB). They need the owner's yes, and hold no babble.
- **The microphone,** and what echo removal does to a baby's sounds.
- **Laughing words.** A voice that laughs while it says "please stop" is still somebody speaking.

## What it doesn't do

- **It doesn't know who speaks.** Other people and a TV count as before.
- **Beside a baby Wright often answers later.** The check for a finished sentence hears the baby too, and @WAIT@ waited the full 4.7 s. The rule stays ([D231](../../../decisions/D231.md)): a shorter wait would cut the owner off.
- **A "yes" beside babble may have to be said again.** If there is a yes in the words, everything that was heard goes on, and "yes, blah blah" is no plain yes to the kernel.
- **A single word beside a loud baby can be misheard or lost.** The speech reader wrote no word at all for "Yes." beside babble. Wright then gets nothing.

## How

`npm run test:listener`, then `listener-tests <model>` with `others1`, `others2`, `beside1`, `beside2` and `beside3`, and the parts from before ([app.md](../../../architecture/app.md)). The rules are also in the part that needs no speech files, so CI runs them.
