# Only somebody speaking counts: what was checked

The owner talked to Wright with a 4-month-old baby near the Mac. Studio took the baby's sounds for words, and Wright waited for them ([D234](../../../decisions/D234.md)). Measured on the owner's Mac on 2026-12-27, in memory: no microphone, nothing played, nobody recorded.

**The sounds.** No real baby was tested: the owner chose not to download recordings of any. The baby is made up by the test: crying, "ba ba ba", cooing. macOS's classifier scores its cry 0.9 as a baby's. The people are the Mac's own voices. Each sound is as loud as the person beside it, but the fan, which is 10 dB quieter.

## Every kind of background sound

There is no list of sounds to ignore. The rule is that only somebody speaking counts, so a sound nobody thought of is ignored too.

- **Answer:** Wright has something to say 2.5 s into the sound. How long until it begins; "never" is not within 3 s.
- **Question:** somebody asks "Which one is more important?" beside the sound, which goes on. How long after the last word it is sent. The test ends the sound after 10 s.
- Bold: something went wrong.

| Sound | Made up or real | Answer, before | Answer, after | Question, before | Question, after |
|---|---|---|---|---|---|
| Baby crying | made up | **never** | 0.1 s | **not sent** | sent |
| Baby babble | made up | **never** | 0.1 s | **not sent** | sent |
| Baby cooing | made up | **never** | 0.1 s | **not sent** | sent |
| Sneezing | made up | **1.3 s, and "oh, oh, oh" as words** | 0.1 s | **only once it ended** | 1.4 s |
| A cough | real | **never** | 0.1 s | **only once it ended** | 1.2 s |
| Laughter | made up | **never, and "oh, oh, oh" sent** | **never**, nothing sent | 3.1 s | **1.2 s, or 9.1 s with "ha ha" in it** |
| Chewing | made up | **never** | 0.1 s | **only once it ended** | 3.1 s |
| Music, also with singing | real | **never** | 0.1 s | not measured | 1.1 s |
| A fan or air conditioning | made up | **never** | 0.1 s | **only once it ended** | 1.3 s |
| Kitchen: plates and a tap | made up | **never** | 0.1 s | **only once it ended** | 1.3 s |
| Typing | made up | **never** | 0.1 s | **only once it ended** | 1.3 s |
| Knocking | made up | **never** | 0.2 s | **6.9 s** | 1.4 s |
| A doorbell | Apple's ringtone | 1.0 s | 0.1 s | 3.9 s | 1.4 s |
| A phone | Apple's ringtone | **3.0 s** | 0.1 s | 1.9 s | 1.3 s; 4.8 s in another run |
| A dog | Apple's ringtone | **never** | 0.1 s | **only once it ended** | 1.3 s |
| Traffic: a motorcycle | Apple's ringtone | **never, and "Yeah" as words** | 0.1 s | **lost** | 1.3 s |
| Traffic: a car horn | Apple's ringtone | **never, and "Yeah" sent** | 0.1 s | **sent with the words twice** | 1.4 s |
| **Speech from a TV or somebody else** | the Mac's voices | sent | **sent** | | |

Over Wright's own voice, all of them but laughter leave it even, as before. Laughter ends it, as before.

A look at 575 more sounds that Apple puts on this Mac (ringtones, alerts, instruments, singing, nature), each scaled to a person's loudness: the classifier took 1 for somebody speaking, a singer's "ta, ta, ta".

## Speech from other people: all of it is left

| How loud, against somebody at the Mac | Somebody in the room | A TV with music |
|---|---|---|
| The same, −10, −16, −22 and −28 dB | sent, 5 of 5 | sent, 5 of 5 |

**Loudness doesn't help.** A quiet "stop" from the owner has to work at −22 dB, and does. A limit that lets it through lets the far TV through as well. Apple's echo removal also evens out the loudness of what it hears unless told not to, so a far voice arrives louder than it is; how much was not measured. Only knowing the owner's voice, or Wright judging the words, can help here.

## Before and after

| Checked | Before | After |
|---|---|---|
| **A baby, chewing, a cough or music while Wright has something to say: its answer begins** | **0 of 7** | **7 of 7, within 0.16 s** |
| Words shown or sent for those sounds | 2 of 7 ("Black, black, black, black, black, black.") | 0 of 7 |
| **A question beside a baby that goes on: it is sent** | **0 of 6** | **6 of 6** (one word misheard, one extra "oh") |
| "Yes." and "Stop." beside a baby: sent | 0 of 6 | 5 of 6; "Yes." beside babble was lost |
| The same sounds over Wright's voice: it goes on evenly | 7 of 7 | 7 of 7 |
| "Stop", cutting in and "yes" when the baby began before Wright's answer | can't happen: the answer never began | 9 of 9: silent 0.36 to 0.53 s after the owner began, and "yes" arrived |

"Before", the owner's question was not lost for good. It would have gone, with the baby's words in it, once the room was quiet.

## What had to stay as it was

| Checked | After |
|---|---|
| "Stop" over a long answer, four voices, none to 3% of the voice coming back | 12 of 12 silent within 0.15 s of the word |
| "Stop" among bursts of Wright's own voice, and at 30%, 15% and 8% of the usual loudness | 6 of 6, within 0.13 s |
| Talking over it, a cough, typing, a fan, "yeah" | 6 of 6 as before |
| Wright alone in the room, 0.3% to 60% of its voice coming back, and in bursts | all of it said evenly, 12 of 12 |
| A pause in the middle, noise, sound that stops | 4 of 4 |
| **From the last sound to the words being sent, in a quiet room** | **0.83 to 0.88 s (before: 0.84 to 0.88)** |

Four things went wrong while this was built, and were fixed before these runs:

- Long bursts of Wright's own voice ended its answer, because the classifier took them for a person. Now the helper compares the sound with what Wright just played once more before it silences the voice.
- About one run in six missed or was late for a "stop" that began a second after a burst. The burst had passed for speech, and "nobody has spoken for 1.2 s" was true before the classifier had heard the new sound. Now a sound that has only begun gets 0.6 s first. After that, 48 of 48 were in time, and the same case came up in 7 of them.
- In a quiet the speech reader makes up words, now and then the last "stop" again. Left over, it ended Wright's next answer in 3 of about 200 tries. Now words from before Wright's voice are forgotten as it begins. After that, 96 of 96 were right, though the made-up "stop" itself didn't come up again in them.
- A sentence said again in a quiet room lost its last word, because the reader gave that word a late end and it was left out as not the owner's. Now a word counts from its start, and nothing is left out when there was no other sound. After that, 24 of 24 were whole.

## What it costs

| The helper, share of one core | Before | After |
|---|---|---|
| Quiet room | 3% | 14% |
| Somebody talking | 5% | 15% |
| Memory at most | 112 MB | 148 MB |

## Why the classifier can be trusted this far

- 187 voice samples that come with macOS, in many languages: speech was found in every one. Inside a sentence it was unsure for 0.7 s at most, so 1.2 s without speech is the end of it.
- 42 made-up clips, "Stop." to whole sentences by six voices: all found, also at a fifth of the loudness.
- The same 42 with a baby as loud as the voice: all found beside crying and babble, 41 beside cooing. With the baby twice as loud: 40 beside crying, 42 beside babble, 36 beside cooing.
- The made-up baby alone and music: at most 0.27 on the scale where 0.4 counts as somebody.

## Not proven

- **A real baby.** Real babble may sound more like speech than the made-up one. After a real talk, the log says how many sounds were taken for nobody: `log show --last 1h --predicate 'subsystem == "wright-listener"'`. The owner said no to downloading recordings of babies.
- **The microphone,** and what echo removal does to a baby's sounds.
- **Real laughter, doors, kitchens and traffic.** Those here are made up, or ringtones.

## What it doesn't do

- **A question in a quiet room can still wait 4.7 s,** when the check isn't sure that the sentence is finished. That was so before: 1 of 30 then.
- **It doesn't know who speaks.** Other people and a TV count as before.
- **Laughter can still pass for speech.** The classifier scores the made-up laughter up to 0.76 as speech, and no rule was found that drops it and keeps the owner's words beside it. So Wright waits for it or falls silent, but "ha ha" alone is never sent.
- **A steady fan as loud as the owner hides the question.** At the same loudness no word was read; 10 dB quieter it was sent, with one word misheard.
- **Beside a baby Wright often answers later.** The check for a finished sentence hears the baby too, and 4 of the 11 turns that arrived waited the full 4.7 s, in other runs up to half. The rule stays ([D231](../../../decisions/D231.md)): a shorter wait would cut the owner off.
- **A "yes" beside babble may have to be said again.** If there is a yes in the words, everything that was heard goes on, and "yes, blah blah" is no plain yes to the kernel.
- **Beside a loud sound a word can be misheard,** also one that matters: beside sneezing "more important" was once read as "not important". A change is read back before it runs (D232).
- **The same sound isn't always heard the same.** "Tell me about the one that failed last night" beside babble arrived whole in the first runs. In 8 later runs it was "sailed", and in 7 of them "Blah, blah" came with it. The version of the test from before those runs did the same, and the sounds were identical to the last bit, so the difference is in macOS's speech reader. Why it changed was not found.
- **A single word beside a loud baby can be misheard or lost.** The speech reader wrote no word at all for "Yes." beside babble. Wright then gets nothing.

## How

`npm run test:listener`, then `listener-tests <model>` with `others1` to `others5` and `beside1` to `beside4`, and the parts from before ([app.md](../../../architecture/app.md)). The rules are also in the part that needs no speech files, so CI runs them.
