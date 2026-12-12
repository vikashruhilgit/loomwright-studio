# Phase 9: Slack live case (D75, D76)

Run on 2026-12-12 against the owner's work workspace, read-only. This file records shapes only: no token, message text, name or channel name.

## How it ran

- A scratch kernel built from this branch with `STUDIO_SLACK_CLIENT_ID` set (the build wrote `build-config.json`); never the live kernel, its store or the real Keychain.
- The kernel's own connector ran into a throwaway store and an in-memory Keychain. It opened Slack's authorize page; the owner clicked Allow once. The credential was deleted after the read.

## What it showed

| Check | Result |
|---|---|
| Admin approval at install | None asked: Slack showed Allow directly. Saving the new manifest showed Slack's usual "reinstall your app" notice; the connect's Allow was that install. |
| Authorize URL | `https://slack.com/oauth/v2_user/authorize`, `code_challenge_method=S256`, 29 user scopes, the build's client ID |
| Fixed redirect `http://localhost:47253/callback` | Accepted; the browser showed the kernel's "Done" page |
| Token to a PKCE client with no secret | Issued: a user token (rotating, `xoxe.` prefix) with a refresh token; no client secret stored |
| Token lifetime | 12 hours (expiry stored on the connection) |
| `token_type`, `team` in the token answer | Not captured: the Agent SDK parses the answer and keeps only token fields. Recording the workspace is staged (D76) |
| `tools/list` | 29 tools: 15 reads, 14 writes. Every write is in the pinned list and planned `kernel_mcp_w_slack_…`; every read carried `readOnlyHint` and is planned `kernel_mcp_r_slack_…`. `slack_create_conversation` is pinned but not listed by this server |
| Missing scopes | None reported |
| One read call | `slack_list_user_channels` with `limit: 1` through the kernel's proxy tool: answered (624 characters), wrapped in `<untrusted-data source="mcp:slack:kernel_mcp_r_slack_slack_list_user_channels">`. Content not kept |
| Writes | None made |

## Tools listed

Reads: `slack_get_reactions`, `slack_list_channel_members`, `slack_list_user_channels`, `slack_read_canvas`, `slack_read_channel`, `slack_read_file`, `slack_read_list`, `slack_read_list_comments`, `slack_read_thread`, `slack_read_user_profile`, `slack_search_channels`, `slack_search_emojis`, `slack_search_public`, `slack_search_public_and_private`, `slack_search_users`.

Writes: `slack_add_list_comment`, `slack_add_list_record`, `slack_add_reaction`, `slack_complete_file_upload`, `slack_create_canvas`, `slack_create_list`, `slack_get_file_upload_url`, `slack_schedule_message`, `slack_send_message`, `slack_send_message_draft`, `slack_update_canvas`, `slack_update_list`, `slack_update_list_comment`, `slack_update_list_record`.
