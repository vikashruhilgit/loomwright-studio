# Wright reads live work: what was checked

Part 2 of [talking to Wright](../voice-mode/README.md) ([D217](../../../decisions/D217.md)). No sound is in it. Made-up data only; the running Studio was not touched and no model was asked anything.

**What it does.** Ask Wright what is running. The first time, Wright asks once to see live work, on a card that says what it could and still couldn't do. After Allow, Wright can look at the runs, their lanes, the cards waiting on you and the pull requests Studio follows. The switch is in Settings, under Kernel.

| Checked | How |
|---|---|
| It can't change anything: every row of the store and every file of the project are the same before and after, and the only Loomwright command run is `lane-status` | `kernel/test/live-work.test.ts` |
| It says what the Lanes screen says, lane by lane, on the same made-up run | same, comparing with the screen's own routes |
| Nothing without the yes: refused before Allow, after it is taken back in an open session, and to any crew member | same, and `kernel/test/wright-access.test.ts` |
| Asked once: not while a card waits, never again after Not now, and no Always | `wright-access.test.ts`, through the real gate |
| Wright can't give itself the access: the switch is refused to a session | `wright-access.test.ts` |
| An older, unedited tool list gains only the ask, never the look | same, and `kernel/test/agents-settings-upgrade.test.ts` |
| Other people's words in the answer stay marked as data, and a long answer says what it left out | `live-work.test.ts` |
| The card and the switch in the built app, light and dark, wide and narrow | `app/e2e/wright-access.spec.ts` |

**Not checked:** whether Wright picks this look by itself and tells it well. That is the live check: ask "what is running?" while a run is going, and compare the answer with the Lanes screen.

| | Wide | Narrow |
|---|---|---|
| Card in Chat | [light](chat-wide-light.png), [dark](chat-wide-dark.png) | [light](chat-narrow-light.png), [dark](chat-narrow-dark.png) |
| Card in Approvals | [light](approvals-wide-light.png), [dark](approvals-wide-dark.png) | [light](approvals-narrow-light.png), [dark](approvals-narrow-dark.png) |
| Settings, on | [light](settings-on-wide-light.png), [dark](settings-on-wide-dark.png) | [light](settings-on-narrow-light.png), [dark](settings-on-narrow-dark.png) |
| Settings, taken back | [light](settings-off-wide-light.png), [dark](settings-off-wide-dark.png) | [light](settings-off-narrow-light.png), [dark](settings-off-narrow-dark.png) |

To take them again: `npm run build`, then `STUDIO_EVIDENCE=1 npx playwright test e2e/wright-access.spec.ts` in `app/`.
