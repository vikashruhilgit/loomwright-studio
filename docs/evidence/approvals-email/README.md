# The card that asks to send an email

The built app against the fixture kernel (D220), light and dark, at 1180 px (`wide`) and 900 px, the window's own minimum (`narrow`). Every name and address is invented; nothing reached Google. The drawing: [`email-connections.html`](../../design/mockups/email-connections.html).

| Picture | What it shows |
|---|---|
| `send` | The address it goes from first (D226), then the whole email and its two answers; no "Always" |
| `changed` | The draft was changed after the last card: asked again, with the new text |
| `gmail-asks` | Gmail's own question, on a second card, in the shape of the real one |
| `gmail-asks-always` | The same when Gmail offers its lasting answer (D257): the third button, what it does and where to undo it |
| `unknown` | Nobody can tell how the send ended; here because the connection dropped |
| `error-closed` | Gmail reported an error and the draft is still there (D240, D250): the plain sentence, and the info icon |
| `error-open` | The icon pressed: the step, the time, the code, what Gmail said and a copy button (the quote is invented) |
| `sending`, `sent` | After the yes; the title and the band name the address |
| `not-sent` | After the no |
| `yahoo-send`, `yahoo-sent` | The same card for a Yahoo mailbox (D320): its service is named, there is no button to Gmail, and the end says what Yahoo's yes means |

Regenerate (macOS): `cd app && npm run build && APPROVALS_EMAIL_EVIDENCE=1 npx playwright test e2e/approvals-email.spec.ts --workers=1`
