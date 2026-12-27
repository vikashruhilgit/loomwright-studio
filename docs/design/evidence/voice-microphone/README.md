# Turn on the microphone: what was checked

The part of [talking to Wright](../voice-mode/README.md) that asks for the microphone ([D216](../../../decisions/D216.md), [D221](../../../decisions/D221.md)), with Get more voices. **Studio still doesn't listen.** Once macOS says yes, the page says Allowed and that nothing uses it until talking is built.

| Checked, with a stand-in for macOS | How |
|---|---|
| macOS is asked only after Allow microphone and then Continue; Not now and Esc ask nothing | `app/e2e/settings-microphone.spec.ts`, `app/src/screens/settings/MicrophoneSection.test.tsx` |
| Each state has its own line, and a button only where one helps | same |
| macOS is asked once for two presses at once, and never when it has already been answered or there is no microphone | `app/electron/microphone.test.ts` |
| A refusal changed in System Settings asks for a restart, and is Allowed after it | same, and the e2e |
| The window is refused every web permission, sound and camera included, before and after the yes | `app/electron/main.test.ts` |
| Another sender is refused on every channel, and the window can't choose the page to open or what to ask for | same, and `app/electron/preload.test.ts` |

**Different from the mockup, because less is built:**

- The panel opens from the Talk page, since there is no Start talk button yet.
- It leaves out the start phrase, on hold and the cost, and says first that talking isn't ready.
- An older macOS and missing speech files get their line with the part that turns speech into words.

**Not checked:**

- The real question from macOS, and what it shows. No test asks it: the first press is the owner's.
- Whether macOS asks again after an update. Studio is signed ad hoc, so it may.
- Whether a restart is really needed after a refusal is changed. Electron's documentation says so, and Studio follows it.
- That the two buttons land on the exact pages. Their names were read from macOS 26.6's own files, not opened. The text on the page also says where to go.

| | Wide | Narrow |
|---|---|---|
| Not asked yet | [light](not-asked-wide-light.png), [dark](not-asked-wide-dark.png) | [light](not-asked-narrow-light.png), [dark](not-asked-narrow-dark.png) |
| First use | [light](first-use-wide-light.png), [dark](first-use-wide-dark.png) | [light](first-use-narrow-light.png), [dark](first-use-narrow-dark.png) |
| Refused | [light](refused-wide-light.png), [dark](refused-wide-dark.png) | [light](refused-narrow-light.png), [dark](refused-narrow-dark.png) |
| Changed in System Settings, restart needed | [light](restart-wide-light.png), [dark](restart-wide-dark.png) | [light](restart-narrow-light.png), [dark](restart-narrow-dark.png) |
| Allowed | [light](allowed-wide-light.png), [dark](allowed-wide-dark.png) | [light](allowed-narrow-light.png), [dark](allowed-narrow-dark.png) |
| Blocked by the Mac's settings | [light](blocked-wide-light.png), [dark](blocked-wide-dark.png) | [light](blocked-narrow-light.png), [dark](blocked-narrow-dark.png) |
| No microphone | [light](no-microphone-wide-light.png), [dark](no-microphone-wide-dark.png) | [light](no-microphone-narrow-light.png), [dark](no-microphone-narrow-dark.png) |

To take them again: `npm run build`, then `STUDIO_EVIDENCE=1 npx playwright test e2e/settings-microphone.spec.ts` in `app/`.
