# Wright's voice: what was checked

The Talk page in Settings, the first part of [talking to Wright](../voice-mode/README.md) after [D221](../../../decisions/D221.md). Studio still doesn't listen, and talking isn't ready: the page says both.

**What it does.** Settings, Talk: pick one of this Mac's English voices, set the speed, and press Play sample. It starts with Rishi at 200 words a minute.

| Checked | How |
|---|---|
| English voices only, once each, without macOS's joke voices; Rishi first, then another Indian English voice | `app/electron/voice.test.ts` |
| A voice macOS doesn't list, a speed off the scale and any other key change nothing; the window can't send words to speak | same, and `app/electron/preload.test.ts` |
| The choice lasts past a restart; a chosen voice that has gone is named and the default is used | same, and `app/e2e/settings-talk.spec.ts` |
| One sample at a time; Stop, a change, leaving the page and closing the window end it | same |
| The page says when nothing plays or nothing is saved | `app/src/screens/settings/TalkSection.test.tsx` |

**Speeds, measured on this Mac.** The same sentence made into a sound file, in seconds. Below 150, Rishi, Samantha and older voices don't slow down, and steps of 10 often change nothing, so the slider goes from 150 to 300 in steps of 25.

| Voice | 150 | 175 | 200 | 225 | 250 | 275 | 300 |
|---|---|---|---|---|---|---|---|
| Rishi | 7.96 | 7.24 | 6.45 | 5.86 | 5.34 | 5.08 | 4.55 |
| Aman | 7.32 | 6.95 | 5.87 | 5.57 | 5.09 | 4.67 | 4.33 |
| Samantha | 7.27 | 6.61 | 5.89 | 5.36 | 4.87 | 4.63 | 4.16 |

**Found on the way:** the Mac's `say` command speaks in another voice, and reports success, when it is given a name it doesn't have. So the name is checked against its list before every sample.

**Not checked:** the sound itself. Tests make no sound, so the first real listen is the owner's: press Play sample, then Stop halfway.

| | Wide | Narrow |
|---|---|---|
| Talk | [light](talk-wide-light.png), [dark](talk-wide-dark.png) | [light](talk-narrow-light.png), [dark](talk-narrow-dark.png) |

To take them again: `npm run build`, then `STUDIO_EVIDENCE=1 npx playwright test e2e/settings-talk.spec.ts` in `app/`.
