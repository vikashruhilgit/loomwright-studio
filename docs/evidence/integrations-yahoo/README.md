# Yahoo Mail on the Integrations page

The built page against the fixture kernel, light and dark, at 1180 px (`wide`) and 900 px, the window's own minimum (`narrow`). Every mailbox and password is invented; no address of Yahoo's was reached. Drawn on 2026-12-31 in a headless browser with a stand-in for the app's window; the same spec runs in the real window on GitHub.

| Picture | What it shows |
|---|---|
| `choose` | Adding an account: Gmail or Yahoo Mail |
| `step-1`, `step-2`, `step-3` | Yahoo's three steps, one open at a time |
| `none-offered` | Yahoo offers this account no app password: what may help |
| `password-refused` | Yahoo refused the password: nothing saved |
| `just-connected` | Connected, with nobody ticked |
| `both`, `details` | Both services in one list; what Details say for Yahoo |
| `stopped`, `new-password` | Yahoo stopped accepting the password; a new one for the same account |
| `disconnect`, `one-thing-left` | The question, then the reminder to delete the password at Yahoo |

The approval card for a Yahoo mailbox is `yahoo-send` and `yahoo-sent` in [approvals-email](../approvals-email/README.md).

Regenerate (macOS): `cd app && npm run build && INTEGRATIONS_YAHOO_EVIDENCE=1 npx playwright test e2e/integrations-yahoo.spec.ts --workers=1`
