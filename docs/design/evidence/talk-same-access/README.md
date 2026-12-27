# A talk with the owner's own access: what was checked

In a talk Wright has the access it has when typing, and Studio holds each change until the owner says yes to it ([D232](../../../decisions/D232.md)). Checked with stand-ins for the model, the microphone, the voice and every service.

| Checked | Where |
|---|---|
| A ticked mailbox and tracker can be read in a talk. Before this change they could not | `kernel/test/talk-access.test.ts` |
| A change is held, read back in the kernel's words, and runs once after a yes | same |
| A yes to other words, a late yes, one after a restart, one in a new talk, and one from an email run nothing | same |
| A write to a service and a request for access still wait on a card after a spoken yes | same |
| Typed chat is as it was | same |
| The app says an answer was heard only when the voice reached its last sentence | `app/src/shell/talk.test.ts`, `app/e2e/talk.spec.ts` |

## Not proven

A real model, microphone and mailbox. What to try: [open questions](../../../OPEN_QUESTIONS.md), D232.

## Pictures

| | Wide | Narrow |
|---|---|---|
| A change read back | [light](read-back-wide-light.png), [dark](read-back-wide-dark.png) | [light](read-back-narrow-light.png), [dark](read-back-narrow-dark.png) |
| First use | [light](first-use-wide-light.png), [dark](first-use-wide-dark.png) | [light](first-use-narrow-light.png), [dark](first-use-narrow-dark.png) |

To take them again: `npm run build`, then `STUDIO_EVIDENCE=1 npx playwright test e2e/talk.spec.ts` in `app/`.
