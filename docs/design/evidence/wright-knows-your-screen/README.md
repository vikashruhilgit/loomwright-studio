# Wright knows your screen: what was checked

Part 1 of [talking to Wright](../voice-mode/README.md) ([D216](../../../decisions/D216.md)). No sound is in it. Made-up data only; the running Studio was not touched and no model was asked anything.

**What it does.** Go from a card to Chat and type "explain this card". Chat shows "You had open: Approval #132" above the field, with a × to leave it out. The message carries the screen and the card's number, never the page's words. Under the sent message, Chat says what Wright was told.

| Checked | How |
|---|---|
| The right place and item are sent, and nothing else, for three cards in a row | `app/e2e/chat-place.spec.ts`, the built app against the fixture kernel, comparing the whole request |
| Removing it: not sent, stays removed, and the field keeps the focus | same, and `app/src/screens/chat/composer.test.tsx` |
| A crew member is never sent it, by the app or by the kernel | `composer.test.tsx`, `kernel/test/brain-place.test.ts` |
| Page text, an unknown screen, a sentence for an id or a second line in a file's name is refused, and nothing is queued | `brain-place.test.ts` |
| Wright's prompt names the screen, project, run and item as data, before the message, also in a resumed thread | `brain-place.test.ts`, with a stub session |
| Only the owner's own message has a place: one in a trigger's, an agent's or an approval's payload is ignored | `brain-place.test.ts` |

**Not checked:** whether Wright explains a real card well from its number. That is the live check: type "explain this card" on three real cards.

| | Before sending | Sent |
|---|---|---|
| Wide | [light](before-sending-wide-light.png), [dark](before-sending-wide-dark.png) | [light](sent-wide-light.png), [dark](sent-wide-dark.png) |
| Narrow | [light](before-sending-narrow-light.png), [dark](before-sending-narrow-dark.png) | [light](sent-narrow-light.png), [dark](sent-narrow-dark.png) |

To take them again: `npm run build`, then `STUDIO_EVIDENCE=1 npx playwright test e2e/chat-place.spec.ts` in `app/`.
