# The redesigned Integrations page, steps 2 and 3 of its build plan

D205. Pictures of the built app against the fixture kernel, made by `app/e2e/integrations-ticks.spec.ts`. Every name and tool is invented; nothing here touched a real connection.

Each state is taken at 1180px (`wide`) and at the window's own minimum, 900px (`narrow`), light and dark: `<state>-<width>-<theme>.png`.

| State | Shows |
|---|---|
| `first` | Nothing connected and nothing chosen: the first-time page |
| `not-connected` | Slack's pane before connecting |
| `waiting` | Slack's page is open in the browser; the owner is told to allow "LW Studio" |
| `nobody` | Slack connected, nothing ticked |
| `some` | Two agents hold ticks, one just saved |
| `partly` | Mason holds one of the two tools of a group |
| `many` | Nine agents, listed by person because the columns do not fit |
| `off` | Slack signed Studio out: the ticks are kept and locked |
| `failed` | A tick that was not saved |
| `kernel` | The kernel does not answer: the last ticks, locked |
| `disconnect` | The Disconnect question |
| `github` | GitHub connected with its App: a level each, and each repo with who approves a merge |
| `github-rule` | One repo's rule open: what Studio suggests or the three choices, and nothing picked |
| `github-renew` | A token that ends in 8 days |
| `github-off` | The token has ended: the levels are kept and locked |
| `telegram-off` | Telegram before it is set up |
| `telegram-setup` | The three steps and the token field |
| `telegram-pair` | The one-time code for the owner's phone |
| `telegram` | Paired, with questions going to the phone |

Regenerate (macOS): `cd app && npm run build && INTEGRATIONS_TICKS_EVIDENCE=1 npx playwright test e2e/integrations-ticks.spec.ts --workers=1`
