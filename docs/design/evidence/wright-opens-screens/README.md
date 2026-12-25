# Wright opens screens: what was checked

Part 3 of [talking to Wright](../voice-mode/README.md) ([D219](../../../decisions/D219.md)). No sound is in it. Made-up data only; the running Studio was not touched and no model was asked anything.

**What it does.** Ask Wright to show you something. The first time, Wright asks once, on a card that says what it could and still couldn't do. After Allow, the window opens that screen, and Back returns you. The switch is in Settings, under Kernel.

| Checked | How |
|---|---|
| Opening writes one event and changes no other row; a made-up lane, run, project, approval, session or crew member is refused | `kernel/test/open-screen.test.ts` |
| Only Wright, only while the yes stands (also when it is taken back halfway), only in answer to the owner, one screen per message, and it says so when no window is open | same |
| Its card and switch are its own: Not now to live work never answers this one | `kernel/test/wright-access.test.ts` |
| The window moves only on a fresh ask: never on an old one, one from before it opened, or one that names no place | `app/src/shell/WrightOpens.test.tsx` |
| While the owner is typing, or a dialog is open, it stays and offers the place in one line; the words in the box are still there after | same, and `app/e2e/wright-opens-screens.spec.ts` |
| Letters already on their way when Approvals opens allow nothing; the same key works after a pause | same, in the built app |
| Showing a lane sends nothing but reads, the lane's name is in view, and Back returns to Chat | `app/e2e/wright-opens-screens.spec.ts` |

**Found on the way:** a link to a lane scrolled the lane's name under the pinned tab bar. It now stops below the bar.

**Not checked:** whether Wright picks the right screen by itself. That is the live check: ask "show me lane 34" while a run is going, then press Back.

| | Wide | Narrow |
|---|---|---|
| Card in Chat | [light](card-wide-light.png), [dark](card-wide-dark.png) | [light](card-narrow-light.png), [dark](card-narrow-dark.png) |
| The lane, opened | [light](lane-wide-light.png), [dark](lane-wide-dark.png) | [light](lane-narrow-light.png), [dark](lane-narrow-dark.png) |
| Offered while typing | [light](offer-wide-light.png), [dark](offer-wide-dark.png) | [light](offer-narrow-light.png), [dark](offer-narrow-dark.png) |
| Settings | [light](settings-wide-light.png), [dark](settings-wide-dark.png) | [light](settings-narrow-light.png), [dark](settings-narrow-dark.png) |

To take them again: `npm run build`, then `STUDIO_EVIDENCE=1 npx playwright test e2e/wright-opens-screens.spec.ts` in `app/`.
