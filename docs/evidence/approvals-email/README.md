# The card that asks to send an email

The built app against the fixture kernel (D220), light and dark, at 1180 px (`wide`) and 900 px, the window's own minimum (`narrow`). Every name and address is invented; nothing reached Google. The drawing: [`email-connections.html`](../../design/mockups/email-connections.html).

| Picture | What it shows |
|---|---|
| `send` | The whole email and its two answers; no "Always" |
| `changed` | The draft was changed after the last card: asked again, with the new text |
| `gmail-asks` | Gmail's own question, on a second card |
| `unknown` | Nobody can tell how the send ended; here because the connection dropped |
| `error-closed` | The same card when Studio recorded why (D240): the plain sentence, and the info icon |
| `error-open` | The icon pressed: the step, the time, the code and a copy button |
| `sending`, `sent` | After the yes |
| `not-sent` | After the no |

Regenerate (macOS): `cd app && npm run build && APPROVALS_EMAIL_EVIDENCE=1 npx playwright test e2e/approvals-email.spec.ts --workers=1`
