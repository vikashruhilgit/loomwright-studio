# Email connections (Gmail and Outlook): design notes

**Status: waiting for the owner's approval (2026-12-25). Nothing is built, and no decision or migration number is taken.** The design, its four choices, the build order and the vendor sources are in one page: open [`email-connections.html`](../../mockups/email-connections.html) in a browser. This file holds only what a builder needs beyond it.

## Findings a builder needs

1. **Google's MCP server is `https://gmailmcp.googleapis.com/mcp/v1`.** Its metadata (`/.well-known/oauth-protected-resource/mcp/v1`, read 2026-12-25) names `https://accounts.google.com/` as the authorization server, whose metadata has no `registration_endpoint`, so the connect needs the owner's own client. `client_secret_post` and `client_secret_basic` are offered, with PKCE `S256`.
2. **Permissions.** The per-tool pages accept `gmail.messages.readonly` for search and read, `gmail.drafts` for create, update and get draft, and `gmail.send` for `send_message` (which takes a `draftId`). `gmail.drafts` is not accepted by `send_message`. The general Gmail scopes page lists neither `gmail.messages.readonly` nor `gmail.drafts`. NEEDS VERIFICATION with a real account. Fallback: `gmail.readonly` and `gmail.compose`; `gmail.compose` can send.
3. **Installed apps can't add one permission to an existing sign-in at Google.** The first "Send email" tick runs a whole new sign-in asking for all the permissions.
4. **Sending and elicitation.** Google's guide says sensitive actions use MCP form elicitation where the host supports it, and offers `/mcp/v1self` (no `send_message`) for hosts that don't. `client.ts` declares `capabilities: {}`. What `/mcp/v1` does on a send without it is not documented. NEEDS VERIFICATION.
5. **Renewal (`refreshOne` in `kernel/src/integrations/mcp/connector.ts`).** A failed renewal with `pastExpiry` true calls `expire`, whatever the failure. With one-hour tokens, one attempt without a network after sleep would mark the row `expired`. Read in the code, not reproduced: write the failing test first.
6. **`mcp_connections` has no column for the mailbox address,** so the groundwork needs a migration.
7. **Session log.** `session_output` keeps the first 4,000 characters of each tool result. Results of the email tools need a placeholder there.
8. **Always held.** The send tool belongs in `ALWAYS_HELD_TOOLS`; `mcp_write` alone lets "Always" cover it. The Telegram gateway shows an approval's whole payload today (`kernel/src/gateway/cards.ts`).
9. **Outlook.** Microsoft Graph `/me/messages`, draft, `/me/messages/{id}/send`. `Mail.ReadWrite` for read and draft, `Mail.Send` for the send, `User.Read` for the address, `offline_access` to renew. Authority `consumers`. Public client, PKCE, `http://localhost` (the port is ignored when matched).

## Checked

In the desktop app's browser at 1280 and 390 px, light and dark: every situation draws and none scrolls sideways. No account was signed in to, and no cloud project was made.
