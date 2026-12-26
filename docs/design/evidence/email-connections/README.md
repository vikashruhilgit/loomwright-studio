# Gmail connection: design notes

**Status: approved by the owner on 2026-12-25, with its three choices ([D212](../../../decisions/D212.md)). The sign-in is built first ([MCP connectors](../../../architecture/mcp-connectors.md#the-owners-own-client-and-which-account-signed-in-d212)); search, read and drafts second ([Email](../../../architecture/mcp-connectors.md#email-d214), [D214](../../../decisions/D214.md)); the row on the Integrations page third ([pictures](../../../evidence/integrations-gmail/README.md), [D218](../../../decisions/D218.md)). Sending is built last ([pictures](../../../evidence/approvals-email/README.md), [D220](../../../decisions/D220.md)). The owner's first test: [steps](first-test.md).** The design, its three choices, the build order and the vendor sources are in one page: open [`email-connections.html`](../../mockups/email-connections.html) in a browser. The owner first asked for Gmail and Outlook, then confirmed on 2026-12-25 "It's only Gmail.", so Outlook is left out. This file holds only what a builder needs beyond it.

## Findings a builder needs

1. **Google's MCP server is `https://gmailmcp.googleapis.com/mcp/v1`.** Its metadata (`/.well-known/oauth-protected-resource/mcp/v1`, read 2026-12-25) names `https://accounts.google.com/` as the authorization server, whose metadata has no `registration_endpoint`, so the connect needs the owner's own client. `client_secret_post` and `client_secret_basic` are offered, with PKCE `S256`.
2. **Permissions.** The per-tool pages accept `gmail.messages.readonly` for search and read, `gmail.drafts` for create, update and get draft, and `gmail.send` for `send_message` (which takes a `draftId`). `gmail.drafts` is not accepted by `send_message`. The general Gmail scopes page lists neither `gmail.messages.readonly` nor `gmail.drafts`. NEEDS VERIFICATION with a real account. Fallback: `gmail.readonly` and `gmail.compose`; `gmail.compose` can send.
3. **Installed apps can't add one permission to an existing sign-in at Google.** The first "Send email" tick runs a whole new sign-in asking for all the permissions.
4. **Sending and elicitation.** Google's guide says sensitive actions use MCP form elicitation where the host supports it, and offers `/mcp/v1self` (no `send_message`) for hosts that don't. `client.ts` declares `capabilities: {}`. What `/mcp/v1` does on a send without it is not documented. Built (D220): the send declares it and shows the question as a second card. NEEDS VERIFICATION on a real send.
5. **Renewal (`refreshOne` in `kernel/src/integrations/mcp/connector.ts`).** A failed renewal with `pastExpiry` true calls `expire`, whatever the failure. With one-hour tokens, one attempt without a network after sleep would mark the row `expired`. Reproduced by a test and fixed with the sign-in (D212).
6. **`mcp_connections` has no column for the mailbox address,** so the groundwork added `account_address` (migration 52).
7. **Session log.** `session_output` keeps the first 4,000 characters of each tool result. Results of the email tools need a placeholder there.
8. **Always held.** The send tool belongs in `ALWAYS_HELD_TOOLS`; `mcp_write` alone lets "Always" cover it. The Telegram gateway shows an approval's whole payload today (`kernel/src/gateway/cards.ts`). Built otherwise (D220): the ask files its own kernel-held card, and the phone's card has its own shape.
9. **Room for another service.** Name the kernel's tools and ticks for email, not Gmail, and keep Google's calls behind one adapter.

10. **The setup must read as steps, not choices.** The owner, on the approved drawing: it was not clear whether making a key at Google, typing the client ID and secret, and "Allow Studio" were three ways or three steps. Build the row's setup as numbered steps done once, in order, with one clear action at a time, and one line on why Studio needs its own key when other apps don't. Built so (D218).
11. **Reconnecting from a row that reads disconnected but keeps its mailbox** (the Keychain lost the sign-in) can answer `account_changed`. The row then needs its own way to switch: Disconnect works on such a row, and clears the ticks. Built (D218).

## Checked

In the desktop app's browser at 1280 and 390 px, light and dark: every situation draws and none scrolls sideways. No account was signed in to, and no cloud project was made.
