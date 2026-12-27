# Hold: what was checked

A talk goes on hold with the microphone off, and carries on where it was ([D239](../../../decisions/D239.md), [D221](../../../decisions/D221.md)). Checked with stand-ins for the model, the microphone, the voice and macOS.

| Checked | Where |
|---|---|
| “Hold on”, a click, a minute of quiet, a lock, a dark screen and sleep each hold it. “Hold on to that idea” doesn't | `app/src/shell/talk.test.ts` |
| On hold nothing is heard, said or sent, and nothing carries it on by itself | same, `app/e2e/talk.spec.ts` |
| A cut-off answer starts again from its sentence, in the same conversation | same |
| A yes after a hold doesn't reach a change read out before it | `app/src/shell/talk.test.ts` |
| It ends after 30 minutes on hold, time asleep included | same |
| The longest talk leaves out time on hold and gives a minute's notice | `app/electron/talk.test.ts` |
| The three choices are kept, a wrong value changes nothing, and Never works | `app/electron/talk-limits.test.ts`, `app/src/screens/settings/TalkLimitsSection.test.tsx` |
| With 30 seconds chosen in Settings, a quiet talk goes on hold and the microphone closes | `app/e2e/talk.spec.ts` |

## Not proven

A real microphone, lock, sleep and dark screen. What to try: [open questions](../../../OPEN_QUESTIONS.md), D239.

## Pictures

| | Wide | Narrow |
|---|---|---|
| On hold | [light](on-hold-wide-light.png), [dark](on-hold-wide-dark.png) | [light](on-hold-narrow-light.png), [dark](on-hold-narrow-dark.png) |
| Ten seconds before | [light](on-hold-soon-wide-light.png), [dark](on-hold-soon-wide-dark.png) | [light](on-hold-soon-narrow-light.png), [dark](on-hold-soon-narrow-dark.png) |
| Settings, Talk | [light](settings-wide-light.png), [dark](settings-wide-dark.png) | [light](settings-narrow-light.png), [dark](settings-narrow-dark.png) |

To take them again: `npm run build`, then `STUDIO_EVIDENCE=1 npx playwright test e2e/talk.spec.ts -g "hold on|choices"` in `app/`.
