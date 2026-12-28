# Wright and the fold button in the bottom bar: what was checked

The sidebar's foot is empty, and the bottom bar starts with the fold button and Wright ([D258](../../../decisions/D258.md)). Checked in the built app with the fixture kernel, and stand-ins for the microphone and macOS.

| Checked | Where |
|---|---|
| A press starts a talk, holds it and carries it on; the name and hover text say which; a second press while it starts does nothing | `app/src/shell/TalkView.test.tsx` |
| Where Studio can't talk there is no Wright, and one divider after the fold button | `app/src/shell/frame.test.tsx` |
| Nothing in the bar moves when a talk starts, is held or ends | `app/e2e/bottom-bar.spec.ts` |
| Everything fits, and nothing overlaps, at the smallest window (900 by 560) during a talk, open and folded | same |
| Focus goes fold button, Wright, System health; folding by keyboard keeps the focus on the button | same |
| The hover text opens inside the window | same |
| The lit icon is at least 4.5:1 in both themes | `app/src/shell/frame.test.tsx` |

Reduced motion changes nothing here: neither icon moves. Not checked: a real talk with a real microphone.

## Pictures

| | Before | After |
|---|---|---|
| Sidebar open | [light](before-open-light.png), [dark](before-open-dark.png) | [light](after-open-light.png), [dark](after-open-dark.png) |
| Sidebar folded | [light](before-folded-light.png), [dark](before-folded-dark.png) | [light](after-folded-light.png), [dark](after-folded-dark.png) |
| During a talk | [light](before-talk-light.png), [dark](before-talk-dark.png) | [light](after-talk-light.png), [dark](after-talk-dark.png) |
| Smallest window, during a talk | | [light](after-smallest-light.png), [dark](after-smallest-dark.png) |

The bar, enlarged:

| | Light | Dark |
|---|---|---|
| Whale | ![](bar-whale-light.png) | ![](bar-whale-dark.png) |
| Spool | ![](bar-spool-light.png) | ![](bar-spool-dark.png) |
| Jellyfish | ![](bar-jellyfish-light.png) | ![](bar-jellyfish-dark.png) |
| Hover | ![](bar-hover-light.png) | ![](bar-hover-dark.png) |
| During a talk | ![](bar-talk-light.png) | ![](bar-talk-dark.png) |

The hidden test window has no see-through sidebar, so its dark sidebar is grey here.

To take the "after" pictures again: `npm run build`, then `STUDIO_EVIDENCE=1 npx playwright test e2e/bottom-bar.spec.ts` in `app/`.
