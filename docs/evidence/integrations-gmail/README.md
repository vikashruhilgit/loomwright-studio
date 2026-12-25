# Gmail on the Integrations page

The built app against the fixture kernel, light and dark, at 1180 px (`wide`) and 900 px, the window's own minimum (`narrow`). Every mailbox, key and name is invented; no Google page was opened. The drawing: [`email-connections.html`](../../design/mockups/email-connections.html).

| Picture | What it shows |
|---|---|
| `start` | Not connected: what to know first |
| `step-1`, `step-2`, `waiting` | The three steps, one open at a time |
| `secret-refused` | Google refused the secret: back at step 2, with the field marked |
| `permission-left-out` | A box on Google's page was unticked: nothing connected |
| `connected` | The mailbox, the ticks, and the warning for a member with a way out |
| `ended` | Google ended the sign-in: ticks kept, Reconnect |
| `other-mailbox` | Signed in as someone else: nothing changed |
| `disconnect` | What Disconnect removes |

Differences from the drawing, all asked for or needed: setup is numbered steps; there is no "Send email" tick until sending is built.

Regenerate (macOS): `cd app && npm run build && INTEGRATIONS_GMAIL_EVIDENCE=1 npx playwright test e2e/integrations-gmail.spec.ts --workers=1`
