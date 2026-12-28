# Gmail on the Integrations page

The built app against the fixture kernel, light and dark, at 1180 px (`wide`) and 900 px, the window's own minimum (`narrow`). Every mailbox, key and name is invented; no Google page was opened. The drawings: [`email-connections.html`](../../design/mockups/email-connections.html), and [`gmail-accounts.html`](../../design/mockups/gmail-accounts.html) for the setup (D226).

| Picture | What it shows |
|---|---|
| `start` | Not connected: what to know first |
| `step-1`, `step-2`, `step-3`, `waiting` | The four steps, one open at a time, with the account in view on each |
| `google-error` | What Google's `client_user_mismatch` means, and the two ways out |
| `unfinished` | Left at Google's page: the key is kept, for the account you typed. Continue, or remove it |
| `remove` | What "Remove this setup" does |
| `key-without-account` | A key saved before Studio asked for the account: it asks |
| `other-account` | Signed in as another account than the one typed: nothing connected |
| `secret-refused` | Google refused the secret: back at step 3, with the field marked |
| `permission-left-out` | A box on Google's page was unticked: nothing connected |
| `connected` | The mailbox, the ticks, and the warning for a member with a way out |
| `ended` | Google ended the sign-in: ticks kept, Reconnect |
| `other-mailbox` | Signed in as someone else: nothing changed |
| `disconnect` | What Disconnect removes |
| `send-not-asked`, `send-ask` | The "Send email" tick before Google was asked, and what the first tick says (D220) |
| `send-waiting`, `send-left-out` | Waiting for Google's page; sending was left unticked there, so nothing changed |
| `send-allowed` | Allowed: that member's tick is set |
| `send-sign-in-again` | A sign-in that has the earlier permission: one more is needed, and the ticks are kept (D251). Not in a drawing |
| `send-google-warning` | The same, opened: what to do if Google warns or refuses |
| `one-account`, `two-accounts` | One account keeps its own page, with "Add another account". Two are a list, one open at a time |
| `one-needs-you` | Google ended one sign-in: the row says so, and the page opens on it |
| `add-already-connected`, `add-waiting`, `add-unfinished` | Adding one: an address already here is refused, Google's page is open, and left there |
| `second-just-added` | The new account starts with nobody ticked |
| `disconnect-one` | Only this account goes, and the one that stays is named |
| `account-gone` | A link to an account that was disconnected |

Differences from the drawing, all asked for or needed: setup is numbered steps, and in a list of accounts the ticks fold for each member when the window is not wide enough for the table.

Regenerate (macOS): `cd app && npm run build && INTEGRATIONS_GMAIL_EVIDENCE=1 npx playwright test e2e/integrations-gmail.spec.ts --workers=1`
