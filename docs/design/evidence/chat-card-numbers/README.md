# Card numbers in Chat: what was checked

Every card in Chat that waits on the owner names its number in Approvals, next to what it asks: "Card 394 · Send this email?", with "Waiting on you" at the end of the header. Checked in the built app with the fixture kernel; every name is made up.

| Checked | Where |
|---|---|
| An ordinary, an email and a question card show the number in the header and in the accessible name; an id that is no number shows none | `app/src/components/EventCard/EventCard.test.tsx`, `app/src/screens/chat/questionCard.test.tsx` |
| The charter card, and the older versions it replaced | `app/src/screens/chat/CharterCard.test.tsx` |
| The line an answered card leaves in Chat | `kernel/test/console-threads.test.ts` |
| Approvals' list and open card use the same form | `app/src/screens/approvals/ApprovalsScreen.test.tsx` |
| Each header fits its card, and the number stays on one line, at 1180 px, at 900 px, and at 900 px with a wide font | `app/e2e/card-numbers.spec.ts` |

A message sent to the owner's phone still leaves the number out: `kernel/test/gateway.test.ts` holds that rule.

## Pictures

Before on the left, after on the right; light above dark.

![An ordinary card](ordinary.png)
![An email card](email.png)
![A question card](question.png)
![Approvals](approvals.png)

At 900 px with a wide font: [light](narrow-wide-font-light.png), [dark](narrow-wide-font-dark.png).
