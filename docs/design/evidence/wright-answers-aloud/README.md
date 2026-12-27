# Wright answers aloud: what was checked

The part of [talking to Wright](../voice-mode/README.md) where Wright speaks ([D231](../../../decisions/D231.md)). Measured on the owner's Mac on 2026-12-27 with computer voices, in memory. The microphone was never opened and nothing was played.

## How soon

Median, in seconds. The answer is a stand-in that keeps the times of the owner's first real talk: 0.6 to start the session, 1.8 until the first sentence, and 1.6 to close after the last word. No model was called.

| | Before | After |
|---|---|---|
| End of speech to words sent | 0.85 | 0.85 |
| Words sent to the kernel starting on them | 0.57 (at most 0.97) | under 0.01 |
| From there to the first text on the strip | 4.2 to 4.9 | 2.4 |
| From the text to the first sound | no sound | 0.1 (Samantha 0.2) |
| **End of speech to first text** | **5.6 to 6.3** | **3.2** |
| **End of speech to first sound** | **never** | **3.3** |

The first row is the 0.7 s of quiet that shows the owner has finished, plus the finish check. The largest part left is the model: about 1.8 s until its first sentence. Then 0.6 s to start a session for each question. Two ways to get faster, neither built: keep one session open for the whole talk (saves about 0.6 s), or a faster model for talks (not measured, because it costs money).

## "Stop", and its own voice

| Checked | Result |
|---|---|
| "Stop" over a long answer: four voices, with none, 1% and 3% of the voice coming back | 12 of 12 silent, 0.01 to 0.15 s after the word ended and 0.46 to 0.52 s after it began; nothing but "Stop" passed on |
| Its own voice alone in the room, 0.3% to 60% of it coming back | 6 of 6: it says everything, and no word of it is a message or a "stop". It didn't check that the voice stays even, and real echo comes in bursts: [later evidence](../wright-even-voice/README.md) |
| Talking over it | silent 0.49 s after the first word, and one turn with only the new words |
| A cough, typing, a fan, "yeah" | the voice goes on |
| `hush`, from the end of a talk or a new question | silent within 0.06 s |
| The helper's load while it speaks and listens | 10% of one core, 121 MB at most |

In 4 of the 12 the reader didn't get the word "stop". The voice still ended and stayed quiet, because somebody had clearly spoken.

How: `npm run test:listener`, then `listener-tests <model>` with `stop1`, `stop2`, `cutin`, `alone1` and `alone2` ([app.md](../../../architecture/app.md)). The window's side, with a stand-in for the helper: `app/src/shell/talk.test.ts`, `spoken.test.ts`, `TalkView.test.tsx`, `app/electron/talk.test.ts` and `app/e2e/talk.spec.ts`.

## The pause rule stays at 4.7 s

- 64 complete made-up sentences: the finish check wrongly held 3, with scores of 0.06, 0.09 and 0.30.
- 64 cut out of longer sentences: it noticed 46, and 26 of them scored 0.1 or less. So a score can't tell a wrong hold from a real pause.
- Asking again after 1.5 s of quiet would notice only 9 of those 64, so it would cut the owner off.
- In the owner's trials it held 6 of 36, and one turn waited the full time.

## Not proven: only a real talk can show it

- How much of the voice comes back through a real microphone after echo removal, on speakers, headphones and Bluetooth.
- "Stop" in the owner's own voice over a loud answer, and the half second on the real sound device.
- Other people: somebody else's or a television's "stop" also ends the voice.
- If the owner says only words Wright is saying at that moment, Studio takes them for its own echo and doesn't send them. One unknown word alone over the voice counts as "stop".

## Pictures

| | Wide | Narrow |
|---|---|---|
| Speaking, the sentence being said is brighter | [light](speaking-wide-light.png), [dark](speaking-wide-dark.png) | [light](speaking-narrow-light.png), [dark](speaking-narrow-dark.png) |
| Talked over | [light](talked-over-wide-light.png), [dark](talked-over-wide-dark.png) | [light](talked-over-narrow-light.png), [dark](talked-over-narrow-dark.png) |
| Settings during a talk | [light](settings-in-a-talk-wide-light.png), [dark](settings-in-a-talk-wide-dark.png) | [light](settings-in-a-talk-narrow-light.png), [dark](settings-in-a-talk-narrow-dark.png) |
| First use | [light](first-use-wide-light.png), [dark](first-use-wide-dark.png) | [light](first-use-narrow-light.png), [dark](first-use-narrow-dark.png) |

To take them again: `npm run build`, then `STUDIO_EVIDENCE=1 npx playwright test e2e/talk.spec.ts` in `app/`.
