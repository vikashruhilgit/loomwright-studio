# Integrations redesign mockup: review, structure and build plan

Status: approved by the owner on 2026-12-25 with its three choices (D205). Build steps 1 (kernel) and 2 (the list, the first-time page, the Slack, ClickUp and Jira tick boxes, the "LW Studio" words) are done; step 3 (GitHub, Telegram) is not. Mockup: `docs/design/mockups/integrations-redesign.html` (one file; its token block is `app/src/styles/tokens.css`, its buttons and avatars are the app's own), private artifact https://claude.ai/artifact/DKmHZJSBEGtAV7LDyBZeiK. Situations open by hash: `#none`, `#some`, `#partly`, `#many`, `#off`, `#broken`, `#soon`, `#first`, `#failed`, `#kernel`.

## What the kernel did before the build (main at 175bb5b6)

1. **Saving a tick for Wright works; using it does not.** A probe test on 2026-12-25 sent `POST /agents/wright/set {connectors, "slack:slack_read_channel,slack_send_message"}`: 200, and `wright.json` held both tools. But `mcpProxyToolsFor` (`kernel/src/kernel.ts`) returns `[]` for Wright, so its session lists the tool and the policy refuses the call `tool_not_allowed`. The existing test "22f AC10" pins this; run again that day, it passes.
2. **The app cannot read which tools Wright holds.** `GET /agents/wright` is `409 reserved`, and the roster's `connectors` names only the kinds (`["slack"]`).
3. **GitHub has the same gap for Wright** (read in the code, not run): `PROPOSED_ALLOWED_TOOLS` (`kernel/src/brain/settings.ts`) names no `kernel_github_*` tool and `decideToolUse` refuses any tool not in the list. `github:write` is saved for Wright, but a write token is minted only for a live playbook's session.
4. **Disconnect does not clear the ticks, though its confirm says it does.** `disconnect` (`kernel/src/integrations/mcp/connector.ts`) deletes the sign-in and empties the row's tool list; no agent file changes. Connecting again brings every old grant back. (Read in the code.)

## Structure

- **List:** Connected, Not connected, and "Reaching you on your phone". Each row says one thing: who can use it, or what is wrong. It has room for the connectors D143 lists next.
- **Repo policy** moves into GitHub's pane, one line per repo, because it is a rule about GitHub's repos and not something to connect. The card's other choices (an unprotected repo, Re-detect) open from Change; the mockup draws only the three presets.
- **Telegram** stays on the page under its own heading: it is an outside connection, but it reaches the owner and no crew member uses it.
- **Ticks:** the kernel's groups as rows, one column per agent. When the columns do not fit, the same boxes are listed by person. Never sideways scrolling.
- **Partly given:** a dash and "2 of 10"; one click gives all, a second clears.
- **Other tools** (no group names them) are listed, folded, and cannot be given.
- **Reconnect keeps the ticks; Disconnect clears them.**

## What it amends

- `docs/DESIGN.md`, phase 6 and phase 8 commitments: "the grant is set in Team, never here"; Repo policy as a list row; the server address, Keychain item and tool table in view. This is the rule in the way, and no numbered decision states it.
- D38, D75, D76: the per-tool grant, its owner-only route, the kernel's groups and the held write all stand. Slack's group labels get shorter (the approval line becomes the row's second line, from `changes`). The build's record should say Wright holds an MCP grant like any other agent.
- D77: only Telegram's heading and words. D134: untouched.
- D176: the re-read of GitHub's repos runs when GitHub's pane opens, since the Repo policy pane is gone.
- Unchanged: D22 and invariant 1 (nothing ticked by default), invariant 3 (writes held), invariant 5 (all optional).

## Build plan (after PRs 599, 606, 600, 601, 602 and the System health CPU card)

1. **Kernel: ticks that work for Wright.** The roster answers each agent's granted tools and GitHub level, Wright's included (this also ends one detail read per member); `mcpProxyToolsFor` treats Wright as any agent, and the GitHub read tools follow the same rule; Disconnect clears that kind's grants, one event per agent; shorter Slack labels. Wright would then read outside text in the session that also drafts crew and playbooks: the text stays in the `<untrusted-data>` wrapper and every such draft is still held, and the PR needs an injection test for it. 22f AC10 changes on purpose. Found while building: Studio runs Loomwright commands and read-only checks in Wright's name, so the ticks apply in Wright's own chats, wakes and playbooks only.
2. **App: the list, first run, and the Slack, ClickUp and Jira panes** with ticks, using the same calls as Team. The decision record.
3. **App: GitHub's pane** (levels, repos and merge rules together) **and Telegram's words.**

### Small item: the Slack app's name (settled by the owner, 2026-12-25)

The Slack app is called **"LW Studio"** instead of "Wright" (the owner's choice; "Loomwright Studio" was proposed), because every crew member uses the connection. Two halves, done together:

- **The owner, once, on Slack's side:** rename the existing app on its settings page (api.slack.com/apps), where the icon is uploaded too. Changing the code does not rename it: the manifest is only used to create the app. The app and its client ID should stay the same, so no rebuild or reconnect is expected; not tested, so read a channel once afterwards.
- **The code, in PR 2:** the name and description in `slackAppManifest()` and two comments (`kernel/src/integrations/mcp/slack.ts`); the disconnect advice, "Remove the “Wright” app" (`app/src/screens/integrations/model.ts`); "The manifest" in `docs/architecture/mcp-connectors.md`; the owner to-do for D134 in `docs/OPEN_QUESTIONS.md`.

What depends on the old name:

- **Nothing that runs.** The connection goes by client ID, the Keychain item is `loomwright-studio-mcp-slack`, and the grants go by `slack`. No test pins the name; add one that does.
- **One screen is wrong today:** while connecting, Studio says to approve “Loomwright Studio” (`McpConnect.tsx`), but Slack's page shows the app's own name, "Wright". The rename alone does not fix it: PR 2 makes that line name each service's own app, "LW Studio" for Slack. ClickUp and Jira register as "Loomwright Studio" and keep that name.
- **D75** does not depend on it. **D76** calls it the owner's "Wright" app: the new decision record amends that name only, and D76's text and dated evidence stay as history.
- **D77** is a separate Slack app for messages to the owner, not built yet. It needs a name the owner can tell apart from this one; choose it when it is built.

## Checked

In the desktop app's browser: 1280, 760 and 390 px wide, light and dark. No sideways scrolling in any pane of any situation at 1280 px, or in the ones looked at when narrow. Ticking, the partly-given box, connect, reconnect and disconnect were clicked through by script.

## Limits

The service icons are stand-ins. Loading, a refused sign-in, GitHub's "accept new permissions" and Telegram's pairing steps are not drawn; they keep today's behaviour in the new layout. Repo, bot and extra crew names are invented.
