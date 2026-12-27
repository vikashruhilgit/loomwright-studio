# Wright hears you: what was checked

The part of [talking to Wright](../voice-mode/README.md) where Studio listens ([D216](../../../decisions/D216.md), [D221](../../../decisions/D221.md), [D229](../../../decisions/D229.md)). Start talk, or ⌘J, opens the microphone; what the owner says goes to Wright as a message; Wright answers in writing. End talk closes the microphone. Since then Wright [answers aloud](../wright-answers-aloud/README.md).

| Checked, with stand-ins for the microphone, macOS and the kernel | How |
|---|---|
| Start, End, ⌘J and Wright in the sidebar; each state of the strip; the talk goes on through other screens | `app/src/shell/TalkView.test.tsx`, `app/e2e/talk.spec.ts` |
| "Stop" ends the answer as it is heard, drops what was waiting and is never sent; Studio then waits for the owner to speak | `app/src/shell/talk.test.ts`, and the e2e |
| What is said while Wright works waits, and goes as one message | `app/src/shell/talk.test.ts` |
| Words that couldn't be sent are tried three times, then wait in the message box | same |
| Everything that closes the microphone | `app/electron/talk.test.ts`, `app/electron/main.test.ts`, and the e2e |
| A spoken message has the access typing has, and each change waits for a yes ([D232](../../../decisions/D232.md); before it, a talk could only look) | `kernel/test/talk-access.test.ts`, `kernel/test/brain-spoken.test.ts` |
| The listener itself, with a computer voice played from memory | `npm run test:listener`, and `listener-tests <model> talk` and `edges` ([how](../../../architecture/app.md)) |

**Measured on this Mac with that computer voice:** a turn ends 0.84 to 0.90 s after the last sound, and "stop" is seen 0.43 to 0.46 s after it. The helper uses 2 to 3% of one core in quiet and 5 to 6% while someone talks, with 113 MB at most. Apple's speech service adds about 3% of one core. Echo removal isn't in these numbers, because it needs the microphone.

**Different from the mockup, because less is built:**

- No hold. After 2 quiet minutes a talk ends instead, and a locked screen or sleep ends it too. "Hold on" and "end the talk" go to Wright as words.
- The strip shows Wright's written answer. Say "stop" to stop it.
- Studio doesn't offer to download Apple's speech files.
- The cost isn't on the first-use panel: it was an estimate for a spoken answer.

**Good to know:**

- "Not meant for Wright" is Wright's own judgement, so those words did reach Claude, and it will sometimes be wrong.
- "Stop the lane…" first sounds like "stop", so it ends the current answer. The whole sentence is still sent.
- A talk's words are kept in Chat, marked Spoken, like typed ones. Sound is never kept.

**Not checked:** a real voice, a real microphone, echo removal, other people in the room, and whether macOS gives the listener Studio's own permission. The first real press is the owner's.

| | Wide | Narrow |
|---|---|---|
| No talk | [light](no-talk-wide-light.png), [dark](no-talk-wide-dark.png) | [light](no-talk-narrow-light.png), [dark](no-talk-narrow-dark.png) |
| First use | [light](first-use-wide-light.png), [dark](first-use-wide-dark.png) | [light](first-use-narrow-light.png), [dark](first-use-narrow-dark.png) |
| Listening, a pause in the middle | [light](listening-wide-light.png), [dark](listening-wide-dark.png) | [light](listening-narrow-light.png), [dark](listening-narrow-dark.png) |
| Working | [light](working-wide-light.png), [dark](working-wide-dark.png) | [light](working-narrow-light.png), [dark](working-narrow-dark.png) |
| Answered in Chat | [light](answered-wide-light.png), [dark](answered-wide-dark.png) | [light](answered-narrow-light.png), [dark](answered-narrow-dark.png) |
| After "stop" | [light](stopped-wide-light.png), [dark](stopped-wide-dark.png) | [light](stopped-narrow-light.png), [dark](stopped-narrow-dark.png) |
| Not meant for Wright | [light](not-for-wright-wide-light.png), [dark](not-for-wright-wide-dark.png) | [light](not-for-wright-narrow-light.png), [dark](not-for-wright-narrow-dark.png) |
| Microphone refused | [light](refused-wide-light.png), [dark](refused-wide-dark.png) | [light](refused-narrow-light.png), [dark](refused-narrow-dark.png) |
| No speech files | [light](no-speech-files-wide-light.png), [dark](no-speech-files-wide-dark.png) | [light](no-speech-files-narrow-light.png), [dark](no-speech-files-narrow-dark.png) |

To take them again: `npm run build`, then `STUDIO_EVIDENCE=1 npx playwright test e2e/talk.spec.ts` in `app/`.
