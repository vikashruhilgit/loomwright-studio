# Phase 9: the Slack connector on the Integrations screen (D75, D76)

The screenshots below come from `app/e2e/integrations-slack.spec.ts`, run against the fixture kernel. Each state has a light and a dark shot. The spec checks behaviour, not pixels. The Slack workspace address and the tool names are fixtures. No real Slack data appears here.

| State | Light | Dark | What it shows |
|---|---|---|---|
| `slack-none` | integrations-slack-none-light.png | integrations-slack-none-dark.png | Slack is not connected. One Connect button and nothing to fill in: the build carries the Slack app (D76). |
| `slack-connecting` | integrations-slack-connecting-light.png | integrations-slack-connecting-dark.png | Studio waits while the owner allows the app in Slack. Slack's consent page opened in the browser. |
| `slack-connected` | integrations-slack-connected-light.png | integrations-slack-connected-dark.png | Slack is connected. The pane shows the workspace address, the tools the kernel kept, and the team grid. |
| `slack-expired` | integrations-slack-expired-light.png | integrations-slack-expired-dark.png | Slack no longer accepts the token. Reconnect is the same one click. |
| `slack-unavailable` | integrations-slack-unavailable-light.png | integrations-slack-unavailable-dark.png | A build made without a Slack app: the connect is refused `client_unavailable`, and nothing opens. |

Regenerate on macOS:

```bash
cd app && npm run build && PHASE9_SLACK_EVIDENCE=1 npx playwright test e2e/integrations-slack.spec.ts --workers=1
```
