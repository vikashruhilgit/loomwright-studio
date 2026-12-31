# MCP connectors

Part of [Phase 8 features](../ARCHITECTURE.md#phase-8-features). Phase 8 item 06 built the generic MCP connector mechanism: an OAuth 2.1 connect to a hosted MCP server, its tokens only in the Keychain, the server's tool list on the `mcp_connections` row, a renewal of the sign-in, and the proxy tools a session is offered. The decision is [D38](../decisions/D38.md). Code: `kernel/src/integrations/mcp/`. Tests: `kernel/test/integrations-mcp-oauth.test.ts` (the connect) and `kernel/test/integrations-mcp-connector.test.ts` (the connector, the tools, the routes), over the fake MCP and authorization server in `kernel/test/fixtures/mcp-fake.ts`. Nothing here was run against a real vendor server (see [what is not verified](#not-verified-and-not-exercised)).

The kernel provides the mechanism and the owner sets the policy (invariant 1). **Two vendor addresses are built in, as data:** item 07 (the Jira and ClickUp ticket sources) put them in `MCP_TRACKERS` (`trackers.ts`), and `MCP_SERVERS` in `connector.ts` is filled from it (see [Ticket sources](#ticket-sources)). A kind with no address (in `MCP_SERVERS`, or already on its row's `server_url`) is refused `server_not_configured` on connect; a test can inject its own `serverFor`.

## The pieces

| File | Owns |
|---|---|
| `connector.ts` | The `mcpPart`, the row writes, the Keychain swap, the renewal (due work), the disconnect, `mcpConnectorGate` and `listMcpConnections` |
| `trackers.ts` | The Jira and ClickUp definitions (`MCP_TRACKERS`: address, the one listing tool, the name the owner reads) and the kernel's ticket reader (`createMcpTicketReader`), which the two poll sources call. See [Ticket sources](#ticket-sources) |
| `account.ts` | The account's address, read from the OpenID token (D212) |
| `oauth.ts` | Metadata discovery, dynamic registration, PKCE `S256`, the `state`, the loopback listener, the code exchange, the refresh call |
| `client.ts` | `tools/list` and `tools/call` over Streamable HTTP with the bearer token, and the guarded `fetch` every remote call uses |
| `routes.ts` | The three owner routes |
| `slack.ts` | Slack's definition (D75, D76): the address, the fixed redirect port, the user scopes, the app manifest, the build's client ID and the pinned write list |
| `gmail.ts` | Gmail's definition and the plan of the kernel's email actions (D214); the tools are in `../email/`. See [Email](#email-d214) |
| `google-calendar.ts` | Google Calendar's definition and the plan of the kernel's calendar actions (D265); the tools are in `../calendar/`. See [Calendar](#calendar-d265) |
| `tools.ts` | The proxy-name plan (at connect) and `mcpProxyTools` (per session) |
| `rows.ts`, `credential.ts` | The row's read side and the Keychain item's codec. Two small files so `tools.ts` and `connector.ts` read a row and an item without importing each other |

The `studio` CLI loads the part, so none of these imports the Agent SDK, the session manager or `kernel.ts` (`kernel/test/feature-seams.test.ts`). They import the MCP SDK's client.

## The connect

```text
app       POST /connectors/mcp/<kind>/connect (API token)  -> {authorize_url, expires_at}; opens the one window
app       opens authorize_url in the system browser
service   the owner signs in and consents
browser   GET http://127.0.0.1:<port>/callback?code=&state=   (the window's own listener)
            -> exchange the code, list the server's tools, write the Keychain item, write the row, show "Done"
```

- **Discovery.** Protected-resource metadata first (`/.well-known/oauth-protected-resource…`, RFC 9728), then the authorization server's metadata (RFC 8414). A server with no protected-resource metadata is treated as its own authorization server, as the MCP spec allows. The metadata must offer the `code` response type and, when it lists PKCE methods, `S256`; its authorization, token and registration endpoints must pass the URL policy below. Anything else is `discovery_failed`.
- **Registration.** Dynamic (RFC 7591), when the server offers a `registration_endpoint`: a public client (`token_endpoint_auth_method: none` when the server allows it) for the `authorization_code` and `refresh_token` grants, with the loopback redirect. A server with no registration endpoint is `registration_unsupported`, unless its definition carries a client ([Slack](#slack-one-click-through-the-builds-app-d75-d76)) or asks for the owner's ([below](#the-owners-own-client-and-which-account-signed-in-d212)). A client secret the server returns anyway is kept in the Keychain item and used for the refresh.
- **The request.** Built in `oauth.ts`: `response_type=code`, `client_id`, `redirect_uri`, `state`, `code_challenge` with `code_challenge_method=S256`, and `resource` (RFC 8707, the server's address); `scope` only when the connector's definition names one.
- **The window.** The redirect is the connect's own listener, bound to `127.0.0.1` and nothing else, on an OS-picked port, for the one window only. There is no kernel API route for it and no unauthenticated route. It copies [D36](github-app-setup.md)'s window: in memory only, at most one open (a second connect is refused `connect_in_progress`), 10 minutes long, closed on settle, expiry or cancel, and lost on a restart. The `state` is 256 random bits, compared in constant time and spent before anything is awaited, so a replay finds none; a wrong or missing one is refused and the window stays as it was. A request whose `Host` is not the listener's own address is refused (DNS rebinding). Every page is one fixed text per outcome and echoes nothing from the request.
- **Completion** runs on the connector's queue: list the tools with the new token (a token that cannot list is `tools_list_failed` and nothing is stored), plan the proxy names, write the Keychain item, then the row. The row is `connected` only when the Keychain read-back matches what was written.
- **Cancel and disconnect.** `POST /connectors/mcp/<kind>/connect/cancel` closes the window if it is for that kind and its sign-in is not already being stored (`{cancelled}`). `POST /connectors/mcp/<kind>/disconnect` also ends an open window of the kind, deletes the Keychain item, and sets the row `disconnected` with no tools and no expiry (the row is kept, as GitHub's is).

| Refusal | Status | Meaning |
|---|---|---|
| `server_not_configured` | 409 | No address for the kind |
| `connect_in_progress` | 409 | A window is already open |
| `server_url_refused` | 422 | The address fails the URL policy |
| `listener_failed` | 500 | The loopback listener could not bind |
| `discovery_failed`, `registration_unsupported`, `registration_failed`, `token_exchange_failed`, `tools_list_failed` | 502 | The service did not answer usefully |
| `authorization_denied`, `window_expired`, `cancelled` | 409 | The window ended without a sign-in |
| `credential_failed`, `connect_failed`, `keychain_failed`, `connector_failed` | 500 | Storing or an unexpected failure; nothing was kept |
| `no_connector` | 404 | Disconnect of a kind with no row |
| `client_required` | 409 | The service needs the owner's own client, and none is typed or kept |
| `client_id_invalid`, `client_secret_invalid`, `client_not_accepted` | 422 | The typed client can't be right, or the service takes none |
| `account_unknown` | 502 | The service did not say which account signed in |
| `account_changed` | 409 | Another account than the one on the row; nothing changed |
| `client_unavailable` | 409 | Slack, in a build that carries no Slack app ([Slack](#slack-one-click-through-the-builds-app-d75-d76)) |

The first group answers the connect call itself; the rest are how a window settles (the owner sees them as a fixed page and one `connector_status` event with `refused`; a cancel leaves no event). An unknown `:kind` (GitHub has its own routes) is 404 `unknown_kind`, a body that is not an object, or half a client, is 400 `invalid_body`. A route never throws: any failure is a fixed `connector_failed` answer, so the API's `route_failed` event (which records a clipped error message) is never written for these routes.

**The URL policy** (`client.ts`) applies to the server address, every discovered endpoint and every redirect: `https` only, no credentials in the URL. `http` to a loopback host is allowed only when a test turns it on. Every call has a 30-second deadline. A POST is never redirected (a refresh token or a code is never forwarded to another host), a GET follows at most three redirects, each checked again, and an OAuth answer is read up to 1 MiB.

## The Keychain item

Service `loomwright-studio-mcp-<kind>`, account `loomwright-studio` (a later account of the same service: [Several accounts](#several-accounts-of-one-service-d226)). One value holds the access token, the refresh token, the access token's expiry, the registered client id (and secret, when given) and the authorization server's address (so a refresh finds the token endpoint again). Only the expiry (as `token_expiry`) ever reaches a row.

`securityCliKeychainWriter` accepts only `[A-Za-z0-9_.@-]`, so the value is `v1.` plus the credential's compact JSON with every byte outside `[A-Za-z0-9_.-]` written as `@` and two hex digits. Tokens are mostly in that set already, so the value stays close to the tokens' own length. **A finding of 2026-11-03, probed on this Mac with a throwaway item:** `security -i` reads one command line of about 4096 characters, and a longer one is stored cut short while the command exits non-zero. So a value over 3800 characters is refused before anything is written (`credential_failed`), and every write is read back and compared. If a vendor's tokens do not fit, the fix is a second item, not a longer line.

A replace is delete, add, read back (never an overwrite). When a renewal's new value does not stick, the old value is put back, and only if that fails too is the sign-in lost (`expired`).

## The row

`mcp_connections` (migration 20) keeps the kind, the server address, the status, the tools, the token expiry and, since migration 52, the account's address (`account_address`, `null` for a service that names none); it never holds a secret. `granted_tools` is JSON text, one entry per kept server tool: `{name, proxy, read_only, description, schema}`. `name` is the server's own name (untrusted text), `proxy` the kernel's name for it, `read_only` the server's `readOnlyHint === true`, and `description` and `schema` the server's text, control characters stripped and clipped to 300 and 1500 characters, which a proxy's description is made from. `description` and `schema` are an addition to the `{name, proxy, read_only}` the design notes list: a session's tool list is built without a network call, so the text it shows has to be on the row.

The statuses used are `connected`, `expired` and `disconnected`. A row is *in use* when it is `connected` or `expiring`.

`GET /connectors` answers `{connectors, mcp_connections}`: `connectors` is unchanged, and `mcp_connections` is one `McpConnection` per row (`kind`, `server_url`, `status`, `granted_tools`, `token_expiry`), where `granted_tools` is the server's tool names only. The proxy names and the read-only flags stay kernel-side, and no token field exists. `POST …/disconnect` answers the contract's `{connector}` in the GitHub-shaped `Connector`: the table keeps no timestamps, so `created_at` and `updated_at` are the instant of the change, and the GitHub-only fields are `null`.

## Renewal and expiry

Due work on every loop tick (`mcpRefreshDueWork`). A `connected` row whose `token_expiry` is within 5 minutes is renewed with the refresh token, and the new tokens replace the Keychain item (a routine renewal writes no event and no notification). Nothing near expiry means no queue, no Keychain read and no request.

| Failure | Result |
|---|---|
| The server refuses for good (`invalid_grant`, `invalid_client`, `unauthorized_client`) | `expired` now |
| No sign-in in the Keychain | `expired` |
| No refresh token | `expired` at the access token's expiry |
| The service did not answer, or not now (no network, a deadline, a 5xx, 408, 425, 429) | The row stays `connected`; retried every 60 seconds, however long it lasts (D212) |
| The Keychain could not be read | The same |
| The service answered something Studio can't use (another refusal, an unreadable answer) | The row stays `connected`; retried after 60 seconds; `expired` at the token's expiry |
| The new value does not stick in the Keychain | The old value is put back and the renewal is retried; `expired` only if the old value cannot be restored |

**Why no answer never ends a sign-in (D212).** It says nothing about the sign-in. A Mac that sleeps past a one-hour token wakes with a lapsed one and often no network yet; the first try used to mark the row `expired`, which stops the renewal and asks the owner to sign in again for nothing. While a token is lapsed, a call that needs it is refused `connector_expired`.

`expired` is written once per outage, with one `connector_status` event and one notification (`kernel:mcp_connector_expired_<kind>`, "The <kind> connection needs you"; for a connection with an address, `…_<kind>:<row number>` and "Gmail needs you: <address>", which opens that account), on the transition only. The owner reconnects in Integrations; a connect replaces the sign-in.

**`mcpConnectorGate(store, kind)`** is what the `jira.issues` and `clickup.tasks` sources call before a poll: a `connected` (or `expiring`) row is `{kind: "open", status}`; an `expired`, `disconnected` or `rejected` row, or none, is `{kind: "connector_missing", status}` (`status` is `null` for no row), the shape `triggers/poll.ts` uses for GitHub. `poll.ts` calls it for a ticket source (item 07, see [Ticket sources](#ticket-sources)); the dry run calls the same function.

## Ticket sources

Phase 8 item 07 turns a Jira or ClickUp connection into two poll sources, `jira.issues` and `clickup.tasks`. Each lists tickets and gives the same item a GitHub issue gives, so a playbook's per-item run takes them. The kernel does the fetch itself, with the owner's Keychain sign-in, as its own due work: never inside a session, and not under the per-agent tool grant (that governs sessions only). With neither tracker connected, nothing else changes (invariant 5). Code: `kernel/src/integrations/mcp/trackers.ts`, `kernel/src/triggers/sources/{jira-issues,clickup-tasks,tracker-shared}.ts`, and the dispatch in `kernel/src/triggers/poll.ts` ([poll triggers](triggers.md#poll-triggers)). Tests: `kernel/test/integrations-mcp-trackers.test.ts`, over the fake server, with the tool lists pinned in `kernel/test/fixtures/mcp-trackers/`. No test reaches a vendor address, and Jira is never called live (it is the owner's work account).

**The definitions.** `MCP_TRACKERS` names, per kind, the server's address, the one tool a poll calls and the name the owner reads. `MCP_SERVERS` is exactly these two addresses:

| Kind | Address | Tool a poll calls |
|---|---|---|
| `jira` | `https://mcp.atlassian.com/v1/mcp` (Atlassian Rovo) | `searchJiraIssuesUsingJql` |
| `clickup` | `https://mcp.clickup.com/mcp` | `clickup_filter_tasks` (read from the live server, [evidence](../evidence/phase-8-20g-clickup-reader.md)) |

`MCP_TRACKERS.clickup` also has `lookup: {list: "clickup_get_list"}`, the read-only tool the kernel calls at draft time to turn a list name into an ID ([below](#a-list-or-space-name-at-draft-time)); it has no `space` lookup, and Jira has no `lookup`.

A tool name is data, not trust. Before any call the reader checks that the row's stored tool list (the one recorded from the server's own `tools/list` at connect) has the name, and fails `tool_unavailable` with no call otherwise. So a wrong guess is a named failure, never a call to an unknown tool. A test asserts that every name in `MCP_TRACKERS` is in its kind's pinned fixture.

**Where the Jira site lives.** The connection row does not record it (`mcp_connections` has no column for it). A `jira.issues` poll names its own `site` (for example `acme.atlassian.net`) in its filters, and the kernel sends it as Atlassian's `cloudId`, which Atlassian documents as accepting the site URL. A poll is one tool call: there is no round trip to list accessible sites. A `clickup.tasks` poll is scoped by its `list` or `space` filter, so it names no workspace.

**The specs.** Neither takes `repos`. Both are stored as `{source, filters, interval_seconds}`; a `repos` field is `invalid_spec`, and a filter key the source does not take is `poll_filter_unknown`. There is no default filter, interval or dedupe key (invariant 1): Wright may propose them in a draft, and the owner sets them.

| Source | Filters |
|---|---|
| `jira.issues` | `site` (required, `<name>.atlassian.net`, lower-case letters, digits and hyphens); `project`, `status`, `assignee` (strings of 1-200 characters); `labels` (a non-empty array of such strings) |
| `clickup.tasks` | exactly one of `list` or `space`, **a ClickUp ID: digits only** (a name is refused `invalid_spec` naming `filters.list` or `filters.space` and the value it holds; a name given at draft time is turned into the ID first, [below](#a-list-or-space-name-at-draft-time)); `status`, `assignee` (strings of 1-200 characters); `tags` (a non-empty array of strings) |

Registering a ticket poll is refused `poll_connector_missing` (naming the kind and its status) when `mcpConnectorGate` is not `open`. A ticket spec has no reachable-repo check.

**The query.** The kernel builds Jira's JQL from the closed filter set only; the owner never writes raw JQL. It is `project = "<p>"`, `status = "<s>"`, one `labels = "<l>"` per label and `assignee = "<a>"`, joined with `AND`, then `ORDER BY updated ASC`. Each value is double-quoted with `\` and `"` escaped, so a value cannot add a clause. With no optional filter it is `ORDER BY updated ASC` alone. The call asks for at most `MAX_POLL_ITEMS` results. ClickUp's arguments are the list or space ID (the server's `list_ids` and `space_ids` take digits only: a name there fails `mcp_tool_error`, [evidence](../evidence/phase-8-21a-clickup-list-by-name.md)) plus the given status, assignee and tags, under the names the recorded tool's input schema declares (`list_ids` or `space_ids`, `statuses`, `assignees`, `tags`, each an array of strings). The call reads the tool's first page (about 100 tasks) and does not follow `next_page`. The kernel applies the tag filter again on the parsed tasks, whatever the server answered (a task must carry every tag, compared without regard to case), as `github.pulls` re-applies its filters.

**The item.** `{ref, revision, title, url, updated_at, text, status}`:

| Field | Jira | ClickUp |
|---|---|---|
| `ref` | `jira:<site>/<KEY>`, for example `jira:acme.atlassian.net/PROJ-12` | `clickup:<task id>` |
| `revision`, `updated_at` | the issue's `updated` time | the task's `date_updated` (epoch milliseconds as a string), as an ISO time |
| `title` | the summary | the name |
| `text` | the description (Atlassian's ADF object becomes its JSON text) | none: ClickUp's listing carries no body, so the item has no `text` |
| `status` | the status name | the status name |
| `url` | `https://<site>/browse/<KEY>`, built by the kernel | the task's own `url`, or empty when it is not usable |

An entry with no usable key, id or updated time is dropped, never guessed. Items come ordered by updated time and then ref, a repeated ref kept once, and capped at `MAX_POLL_ITEMS` with the rest. The dedupe key the owner sets may name `item.id` and `item.revision`, so a ticket runs once and again when it is edited. The two ref shapes are `JIRA_ITEM_REF` and `CLICKUP_ITEM_REF` in `kernel/src/playbooks/items.ts`, beside `GITHUB_ITEM_REF`; `jira:ABC-1` (no site) and a ref carrying words stay refused. A ticket item is not a GitHub item, so it never parks `needs_github`; a crew member's ticket item parks `needs_tracker` instead when the member lacks that tracker's read grant, before any session starts ([playbook runs](playbook-runs.md#per-item-runs)).

**Untrusted data.** A ticket's `title`, `text`, `status` and `url` are server text (invariant 3). They reach a model only inside the item's one `<untrusted-data source="<ref>">` block, in a run's prompt and in a dry run's tool result. The ref prints outside the wrapper, so it must match its strict pattern.

**Failures.** A failure is `source_error` (a due poll) with `error: client_error` and one fixed code as the message; the server's own text is never kept. The `repo` field carries the tracker scope (`jira:<site>`, `clickup:list/<id>` or `clickup:space/<id>`).

| Code | When |
|---|---|
| `connector_missing` | The row is gone, or not in use, between the gate and the call |
| `connector_expired` | No sign-in in the Keychain, or one past its expiry. No call |
| `tool_unavailable` | The tool is not in the row's stored tool list. No call |
| `keychain_failed` | The Keychain could not be read. No call |
| `mcp_unauthorized`, `mcp_timeout`, `mcp_unreachable` | The call failed in transport |
| `mcp_protocol` | The call broke the protocol, or the answer was not JSON or held no issue or task array |
| `mcp_tool_error` | The tool ran and answered `isError` |

A due ticket poll whose gate is not `open` is not a fetch at all: it records `connector_missing` with no call, and one notification per outage whose title names the tracker (`Poll trigger <id>: Jira not connected`). GitHub's texts are unchanged.

**The dry run.** A playbook whose linked trigger polls a tracker is dry-run from the same fetch a due poll uses ([poll playbooks](dry-run.md#poll-playbooks)). It asks for no GitHub connector, client or grant. Before any fetch it checks the gate: an unusable row is `preview_incomplete` `connector_missing` with a fix naming the tracker (`Connect Jira in Integrations (the jira connector is expired).`) and nothing is fetched. A source failure is `source_error`, and its fix names the tracker and the fixed code (`ClickUp could not be read for clickup:list/901: tool_unavailable. …`), never GitHub's sentence. For `tool_unavailable` the fix also names the tool (`MCP_TRACKERS.clickup.tool`, `clickup_filter_tasks`) and the connector (`clickup`) and tells the owner to reconnect ClickUp in Integrations; both come from kernel data, never the server's text. For `mcp_tool_error` (the tool ran and refused the read of a usable connection, most often a filter the server cannot read) the fix names the poll's filters first (the scope and the spec's filter keys, `ClickUp could not be read for clickup:list/901: mcp_tool_error. The server ran the read and refused it, so check the poll's filters first: clickup:list/901 is read from filters.list, … Then check the clickup connection in Integrations, then dry-run again.`) and the connection after; every other code's fix, and GitHub's, is unchanged. A stored `list` or `space` that is not an ID is not a fetch at all: the dry run refuses it `invalid_input` (`the poll trigger N's stored spec cannot be read: poll filter filters.list must be a ClickUp list ID …`). The preview writes nothing.

**No secret.** No token reaches a row, an event, a notification, an answer or a log from a ticket poll. A test scans for the fake token on every outcome.

**ClickUp's tool and response shape (probed 2026-11-13).** The Jira tool is from Atlassian's supported-tools page. ClickUp's is from a read-only probe of the owner's personal ClickUp ([evidence](../evidence/phase-8-20g-clickup-reader.md), [open questions](../OPEN_QUESTIONS.md)): its server lists `clickup_filter_tasks`, and does not list the tool name the kernel first authored. The tool answers `{tasks: [{id, custom_id, name, status, url, priority, assignees, tags, due_date, date_updated, date_closed, list}], count, page, has_more, next_page}`, where `status` is a string, `tags` are `{name}` objects and `date_updated` is epoch milliseconds as a string. A listed task has no body, so a ClickUp item has no `text`. `kernel/test/fixtures/mcp-trackers/clickup-tools.json` is the recorded tool entry and `clickup-filter-tasks-response.json` the recorded answer with placeholder ids and text. The parse drops an off-shape entry, and `tool_unavailable` names the tool if ClickUp renames it. Atlassian also documents a v2 endpoint (`https://mcp.atlassian.com/v2/mcp`); the v1 address is what ships, as data in one place, and v2 is NEEDS VERIFICATION.

### A list or space name at draft time

The owner says "the Loomwright Studio list", never a list ID. **The kernel, not Wright, turns the name into the ID**, when Wright calls `kernel_playbook_create` or `kernel_playbook_update` with a `clickup.tasks` poll whose `filters.list` or `filters.space` is not an ID. `resolveClickupNames` (`kernel/src/triggers/sources/clickup-tasks.ts`) runs before anything is stored, with the kernel's own reader and the owner's sign-in (the path a due poll uses; never inside a session, never under the per-agent grant, which Wright may not hold for ClickUp). It only reads.

- **A list name.** One call of `MCP_TRACKERS.clickup.lookup.list` (`clickup_get_list`) with `{list_name: <the name>}`. The answer is one list `{id, name, space, url, statuses}`; the kernel takes `id` only when it is digits and the answer's `name` equals the asked name (ignoring case and padding), and stores it in place of the name. Nothing else in the spec changes. A value that is already an ID makes no call.
- **A name no list has.** The server answers a tool error, and the kernel's reader keeps no server text, so the call is refused naming the filter, the name and `mcp_tool_error` (its message says this is how ClickUp answers a name that no list has, 0 matches) and tells Wright to ask the owner which list they mean. Nothing is stored.
- **A failed lookup.** Any other `MCP_TICKET_FAILURES` code (including `tool_unavailable` when the connection's stored tool list lacks `clickup_get_list`, and `connector_missing`) refuses naming the filter and that fixed code; the server's text is never in the message.
- **A space name.** Refused `tool_unavailable` with no call: no tool the kernel can call looks a space up by name. The one ClickUp tool that lists spaces, `clickup_get_workspace_hierarchy`, maps to 31 characters and a ClickUp proxy name keeps 30, so a connect drops it and it can never be in the stored tool list. Wright tells the owner and asks for a list instead, or the space's ID.
- **Several lists with one name are not detected.** `clickup_get_list` returns the first match without saying there were more, and no tool in the stored list counts same-named lists. The kernel therefore stores the ID the server returned for that name; it cannot refuse "several". This is recorded as an open point ([open questions](../OPEN_QUESTIONS.md)).
- **Every other path reads IDs only.** `checkClickupFilters` refuses a `list` or `space` that is not digits, so a stored spec, a dry run and a due fire name the filter instead of reporting a broken connection. A poll stored before this change with a name is unreadable until Wright updates it with the name (which resolves it).

Probe, recorded answers and the two refused alternatives: [evidence](../evidence/phase-8-21a-clickup-list-by-name.md); fixtures `kernel/test/fixtures/mcp-trackers/clickup-lookup-{tools,responses}.json`; tests `kernel/test/clickup-scope.test.ts`.

## Slack: one click through the build's app (D75, D76)

Slack is the first connector that is not a ticket source. It is an MCP kind (`slack`) with its own definition in `slack.ts`, and it reuses everything above except dynamic registration. The decisions are [D75](../decisions/D75.md) and [D76](../decisions/D76.md), which made it one click.

**Why the build carries a client.** Slack's MCP server (`https://mcp.slack.com/mcp`) offers no `registration_endpoint`. Probed 2026-12-11: its metadata lists `client_secret_post` only, `https://slack.com/oauth/v2_user/authorize`, `https://slack.com/api/oauth.v2.user.access` and `S256`. Slack lets an MCP client in only through a registered app, published on the Marketplace or internal to the workspace. Claude's own Slack connector is one click because Anthropic ships its app's client ID. Studio does the same: the "Wright" app is made once from `slackAppManifest()`, and its client ID is a build value.

**The build value.** `npm run build` (in `kernel/`) writes `dist/build-config.json` as `{"slack_client_id": "<id>"}` when it has an ID; a value that is not digits, a dot and digits stops the build. The ID is never committed, because the repository is public and the ID names the workspace the app lives in. A PKCE client ID is not a secret: the token exchange needs the verifier. A build without the file refuses a Slack connect with `client_unavailable`, which the pane shows as "Slack isn't available in this build", said once.

**Where the build finds it (D134).** In order: `STUDIO_SLACK_CLIENT_ID`; else, for a personal build only, the owner's build values file, `STUDIO_BUILD_CONFIG` when set, else `$XDG_CONFIG_HOME/loomwright-studio/build.json`, else `~/.config/loomwright-studio/build.json`, holding `{"slack_client_id": "<id>"}`. The file is outside the repository and the data dir, so a fresh clone and a reinstall both find it, and it is never committed. A file that is there but not that shape stops the build before the old `dist/` is removed. The build prints where the value came from (`with a Slack app (from …)`, or `with no Slack app`), never the value. A distribution build (`STUDIO_DISTRIBUTION=1`) reads only the variable: the owner's app must not ride into a build made for someone else. To set it up once on the owner's Mac: `mkdir -p ~/.config/loomwright-studio`, then write that one-key JSON file there (mode 0600 is fine; the value is not a secret).

**Install keeps it (D134).** `service install` copies `dist/` whole, so the installed kernel reads the build's file. When the copy the current plist runs carries a `slack_client_id` and the new `dist/` has none, install writes the installed value into the new copy (before the copy is renamed into place) and warns on stderr, naming the key and the file to set, never the value. A new build that carries its own ID wins. A failed start restores the previous copy, its file included. `service uninstall` removes the installed copies, so after it only the build's own value counts.

**Seen in Settings.** `GET /settings` carries `build: {slack_app}`, whether this build carries the Slack app (`slackBuildClientId()` read afresh; a boolean, never the ID), and Settings › Kernel shows it as "Slack app: in this build" or "not in this build", before Connect is ever clicked.

**The manifest** (`slackAppManifest()`): the app name "LW Studio" (D205; the Integrations page tells the owner to allow that name, so an app made under the old name "Wright" is renamed at api.slack.com/apps); the user scopes in `SLACK_USER_SCOPES` (full access: history, read and `search:read.*` for every conversation type and files, users and profiles, reactions, `chat:write`, `im:write` and `mpim:write`, canvases, lists, files and emoji); the one redirect `http://localhost:47253/callback`; `pkce_enabled: true`; `is_mcp_enabled: true`; no bot user, no Socket Mode and no token rotation. An app made from an older manifest needs its manifest updated on its Slack settings page once (scopes and `is_mcp_enabled`).

**The connect.**

- `POST /connectors/mcp/slack/connect` takes no body, like the trackers'. The connect uses the build's client ID as a public PKCE client; no secret is sent or stored.
- The listener still binds `127.0.0.1`, but on the fixed port 47253, because a Slack app's redirect cannot carry an arbitrary port. The redirect names `localhost`, and the Host check accepts `localhost:47253`.
- The token answer's `token_type` may be `bearer` or `user` (Slack's user tokens).
- The client ID is stored in the Keychain item with the tokens, as a registered client's would be. It never reaches a row, an event or an answer.

**What the tools are.** Slack's tools go through the [proxy tools](#the-proxy-tools), the [grant](#the-owners-per-tool-grant) (`connectors.slack` in `config/agents/<id>.json`) and the [`mcp_write` rail](#the-mcp_write-rail) like any kind's.

- **Pinned writes (D76).** `SLACK_WRITE_TOOLS` lists every tool that sends, schedules or drafts a message, reacts, creates a conversation, or creates or changes a canvas, a list or a file. `planProxyTools` makes each a `kernel_mcp_w_slack_…` proxy whatever its `readOnlyHint`, and `mcpProxyTools` offers no tool for a stored row that calls one a read, or whose `kernel_mcp_r_`/`kernel_mcp_w_` prefix disagrees with its flag. So a server that marks a post read-only can never turn it into a read: every write is held for approval, recorded as a draft in draft mode, and denied by `never`.
- Reads reach the model inside `<untrusted-data source="mcp:slack:…">`.
- `kernel/test/integrations-mcp-slack.test.ts` probes injection: a message that tells the agent to post. Only the read is called, and the wrapper cannot be closed from inside.
- `SLACK_CAPABILITIES` describes the tools in plain words for the Team screen: read, search, post and write.

**Not yet built:**

- A `slack.messages` poll source. It waits until a live `tools/list` and a read show Slack's real answer shape, as ClickUp's reader did.
- Several workspaces at once (D76, staged). Rows, Keychain items, proxy names and grants are per kind today, so one Slack workspace connects at a time. A second workspace needs an app that can be installed there (a Marketplace listing, or its own build).
- Approvals answered from Slack (Socket Mode, a bot on the same app), deferred by D75 to the messaging gateway.

## The owner's own client, and which account signed in (D212)

Google's server registers no client, and Studio can't ship one, so the owner makes one there. Gmail is the one shipped definition that uses it ([Email](#email-d214)).

- **`ownerClient: {idPattern}`** on a definition says the service needs one. `POST /connectors/mcp/<kind>/connect` then takes `{client_id, client_secret}`, both or neither. They are trimmed and checked before anything else happens; a refusal names which one is wrong and never repeats it.
- **Kept apart from the sign-in**, in the Keychain item `loomwright-studio-mcp-<kind>-client`, written once the window is open and before the owner is sent to the browser. So a sign-in they don't finish, or one that ended, doesn't lose a secret the service shows once. A connect without a body uses the kept one. Disconnect deletes both items.
- **Which account the client is for (D226).** A client names none, so the owner says it before the first sign-in: `account_address` in the connect's body, kept in the same Keychain item. It is only what was typed. It goes to the service as `login_hint`, which should preselect that account, and a first sign-in as another one is `account_not_expected` and connects nothing. For gmail.com, dots and googlemail.com are not another account. A client kept before this has no address; a connect with only `account_address` adds it.
- **A setup that is not finished (D226).** `GET /connectors/mcp/<kind>/setup` answers `{setup: {connection, account_address, signed_in_as} | null}`: a client is kept and nothing is signed in. `signed_in_as` is the other account of an `account_not_expected`, held in memory only, so no address is in an event. It reads the Keychain, and only for a connection that is not signed in. `POST …/setup/remove` ends an open window and deletes the client. Once there is a sign-in, also an expired one, it is `setup_in_use` and Disconnect is the way.
- **The secret goes to the token endpoint only**, for the exchange and each renewal. It is never in the address the browser opens.
- **`account: "id_token"`** records who signed in: the `email` claim of the OpenID token answered beside the access token (the definition's `scope` asks for `openid email`), checked to be for this client and from this server. The signature is not checked again, because the token came straight from the token endpoint (OpenID Connect Core 3.1.3.7). The token itself is dropped. The address is on the row only, never in an event or a log.
- **Another account changes nothing.** A connect that comes back as a different address than the row's is `account_changed`: the sign-in, the row and the kept client stay as they were. To use the other one too, the owner adds it as another account. The address is kept until Disconnect, even when a sign-in is lost. `GET /connectors` answers it as `account_address`.
- **Every permission or none (D218).** `permissions` on a definition maps an id to the permission it stands for. When the token answer's `scope` lacks one, the connect is `permission_missing` and nothing is stored; the `connector_status` event carries the ids in `missing`. An answer with no `scope` means all were granted (RFC 6749 5.1).
- **A refused secret** (`invalid_client` from the token endpoint) is `client_rejected`, not `token_exchange_failed`.
- **Disconnect tells the service (D218).** With a `revokeUrl`, Studio deletes its own copy first and then posts the token there, waiting at most 10 seconds. The answer's `service_told` is `true` for a 200 or `invalid_token` (already ended), else `false`.

Tests: `kernel/test/integrations-mcp-owner-client.test.ts`, over the fake server with a definition of their own.

## Several accounts of one service (D226)

Gmail is the one shipped service that allows it (`several` on its definition).

- **A connection is a kind and a slot** (`McpAccount` in `rows.ts`). The slot is empty for the first account, which every connection made before is, and 8 random hex digits for a later one. A kind alone means the first.
- **The row.** Migration 56 rebuilds `mcp_connections`: ids and values stay, `(kind, slot)` is unique instead of `kind`, and a second index keeps one address from being connected twice.
- **The Keychain.** The first account keeps both its names, so nobody signs in again. A later one has `loomwright-studio-mcp-<kind>-<slot>` and `…-<slot>-client`. The address is never in a name.
- **One at a time.** Connect, cancel, renewal, its wait after a failure, the unfinished setup and Disconnect are each about one connection. There is still one sign-in window for all of them.
- **A later account's row is written before its key is kept.** Only the row knows the random slot, so without it a setup that was left could never be found or removed. Remove deletes both the key and the row.
- **Which account a request is for.** Connect and disconnect take the row's number, `connection`; a connect may say `another: true` instead, for one more. With neither it is the only account there is, or the one being set up; with several connected it is refused (`account_needed`), never guessed. A number that isn't a row of that kind is `no_connector`. Cancel and the setup routes name none: there is one sign-in window and one unfinished setup at a time.
- **What `GET /connectors` adds.** Each row has its number `id` and `first`, true for the empty slot. `mcp_former` lists accounts that were connected and aren't now (`{id, kind, account_address}`, from `former_address`, migration 60), so an old link can say whose it was.
- **Refusals.** `one_account_only` for a later slot when the definition doesn't say `several`; `account_already_connected` when another connection has that address, as typed or as the service names it.

### Ticks and tools for each mailbox

**The ticks.** A plain list, `"gmail": ["email_read"]`, is the first Gmail's (the empty slot) and never a later one's. Once another mailbox is ticked, the file names each by its address in lower case:

```json
"gmail": { "first@example.test": ["email_read"], "second@example.test": ["email_search"] }
```

- `mergeConnectorsGrant` (`agents/settings.ts`) writes the address form with the first tick for a later mailbox, and goes back to the list when only the first Gmail is left. So with one Gmail the file is as before.
- **An older Studio refuses a file in the address form**, and that member stops working until the file is edited. Going back a version needs that step.
- `studio agents set <id> connectors gmail/<address>:<tool>,…` ticks one connected mailbox (`mailbox_not_connected` for any other). Without an address it is the first Gmail; `gmail:none` clears every mailbox.
- `GET /agents` answers `connector_grants.gmail` with everything ticked in any mailbox, and `mailboxes` with the address form when the file has it.
- Disconnect clears only that mailbox's ticks (`dropMailboxGrant`).

**The tools** keep their four names and take an optional `mailbox`, one of the addresses ticked for that agent and action. Any other is refused (`email_mailbox_not_ticked`), and so is a call that has to name one and doesn't (`email_mailbox_needed`). With one Gmail connected nothing needs naming and no answer changes. A ticked mailbox that can't be used now (its sign-in ended, or sending needs one more, D251) is listed as waiting for the owner's sign-in, and using it is refused by its address. It stays in the list so that a search says it left it out and no other mailbox stands in.

| Call | Mailbox |
|---|---|
| Search | The one named, else every one ticked. Results come from each in turn, and each names its own. One that couldn't be searched is named too |
| Read | The one named; needed when the agent may read more than one |
| New draft, or a reply | The one named. Needed whenever several are connected, even if only one is ticked: there is no default |
| Change a draft, ask to send it | The one the draft is in (`email_drafts`). Naming another is `email_wrong_mailbox` |

**A card is for one connection.** It keeps `account` (kind and slot) beside `mailbox` (the address), and `emailCardAccount` in `mcp/rows.ts` wants both to match: before the draft is read, and again right before `send_message`, with nothing awaited in between. If they don't, nothing is sent, the card says why, and no other Gmail stands in. Disconnect withdraws only that account's waiting cards. A card from before this names no account: it is the first account's, and works only while no other Gmail is connected and the address is the card's. What the owner sees and approves is unchanged.

**Where the owner sees the address** (part 4): the answer to a saved or changed draft always names the mailbox, and the tool asks Wright to pass it on. The email card starts with "Goes from", and its list row, its title once it ended, and the phone card name it too. That is the card's `mailbox`, the account the kernel sends with; "From" in the email below is what the draft says. "Open the draft" and "Open Sent" add the address to Gmail's page as `authuser` (`gmailPageIn`, `app/src/screens/approvals/EmailCard.tsx`), which Google doesn't document for Gmail. The settled event still holds no address: the app takes it from the card.

**The page and its links** (part 5). `app/src/screens/integrations/GmailAccounts.tsx` is one page for them all: with one account it is that account's own page, with more they are a list with one open at a time, each with its own ticks, sign-in and Disconnect. `#/integrations/gmail/<row number>` opens one (`gmail-link.ts`); an account that is gone is named and no other is opened instead. Such a link is on:

- the notice of an ended sign-in and its line in chat;
- an email card that waits for the owner (`email_account`, on the owner's own routes only);
- an address in a reply, only when `GET /connectors` lists it and there is more than one. The link's target is the row's number, never anything the message says.

Team shows one row per mailbox.

**The limit.** Studio can't tell that Wright named the wrong mailbox when it should have asked.

Tests: `kernel/test/integrations-mcp-accounts.test.ts` and `integrations-email-mailboxes.test.ts`; for the app `gmail-accounts.test.tsx`.

## Email (D214)

Gmail's server is Google's, but no agent is offered Google's tools. Code: `kernel/src/integrations/email/` (`tools.ts`: what a session calls; `gmail.ts`: the one file that knows Google's names and answers; `send.ts`; `made-drafts.ts`) and `mcp/gmail.ts`. Tests: `kernel/test/integrations-email.test.ts`, `integrations-email-send.test.ts`.

| Action (the grant) | Session tool | Carried out with | The gate |
|---|---|---|---|
| `email_search` | `mcp__kernel__kernel_email_search` | `search_threads` | Ordinary |
| `email_read` | `mcp__kernel__kernel_email_read` | `get_thread`, `get_message` | Ordinary |
| `email_draft` | `mcp__kernel__kernel_email_draft` | `create_draft`, `update_draft`, `get_draft` | Outward (`email_draft`, category `mcp_write`), not held |
| `email_send` | `mcp__kernel__kernel_email_send` | `get_draft`, then `send_message` by the kernel | Outward (`email_send`, category `mcp_write`); files its own card. See [Sending](#sending-an-email-d220) |

- **At connect**, `planProxyTools` hands Gmail's list to `planEmailActions`. The row stores the kernel's actions, each only when the server lists every tool it needs. `granted_tools`, the ticks (`EMAIL_CAPABILITIES`) and the grant (`"gmail": ["email_search", "email_read"]`) all use those names.
- **Permissions asked:** `openid email`, `gmail.messages.readonly` and `gmail.drafts`. Google refuses a send under them. `gmail.compose` is added only when the owner first ticks "Send email" ([below](#sending-an-email-d220)).
- **`unheld`.** `classifyToolCall` marks a draft `outward` with `unheld: true`. `never`, draft mode and the dry run answer first, as for any outward call; only the hold is skipped. Any other `kernel_email_` name is a held `mcp_write`.
- **What an agent reads** is JSON built from fields the kernel knows, inside one `<untrusted-data source="email:…">` wrapper, at most 48,000 bytes so the CLI doesn't move it to a file. Control, bidi and zero-width characters are dropped. The newest emails of a long conversation are kept first, and the ids of those left out are named.
- **Drafts.** Plain text and plain addresses only. `email_drafts` (migration 53) holds the ids Studio made, per mailbox; a change to any other is `email_draft_not_studios`. Google's `update_draft` drops attachments and `get_draft` doesn't list them, but it answers the `RAW` form only for a draft without any, so a draft is changed only once that read works (`email_not_plain` otherwise).
- **Failures** are fixed codes (`email_refused`, `email_unreadable`, `email_unauthorized`, …) with none of the server's words; a failed send keeps them for the owner alone ([below](#sending-an-email-d220), D250). A save whose answer was lost says the draft may exist, and tells the agent not to try again by itself.
- **The session log** keeps none of it: [session output](session-output.md#rows).
- **The page.** `app/src/screens/integrations/GmailSetup.tsx` is the four steps and an unfinished setup (D226), `GmailAccounts.tsx` the accounts; the rest is the pane every MCP service has (`McpConnect.tsx`). [Pictures](../evidence/integrations-gmail/README.md). Google's two fixed pages are allowed whole in `app/electron/open-external.ts`.
- **The warning beside the ticks** comes from `open_access` on each `GET /agents` entry: the ways an agent's tool policy lets it send text off this Mac with no card, `"web"` (WebFetch or WebSearch) and `"commands"` (an allowed command not on a short list of local, read-only ones). It is `null` when the settings file does not read ok.

### Yahoo Mail (D320)

A second service behind the same four actions. Code: `kernel/src/integrations/email/yahoo/`; tests: `kernel/test/integrations-yahoo*.test.ts`, against a made-up IMAP and SMTP server (`fixtures/yahoo-fake.ts`).

| File | What it is |
|---|---|
| `servers.ts` | The two servers, fixed in code; TLS from the first byte |
| `connector.ts` | Connect, renew, disconnect, expire; the Keychain item `loomwright-studio-mail-yahoo-<slot>` |
| `routes.ts`, `view.ts` | The three owner routes; the row as `GET /connectors` lists it |
| `mailbox.ts` | Reading over IMAP with `imapflow` (loaded when a mailbox is first opened): one connection for each piece of work |
| `service.ts` | Drafts, replies and the copy in Sent, which Google does itself for Gmail |
| `draft-state.ts` | How far each draft is: `open`, `sending`, `sent`, `tidied` |
| `compose.ts`, `smtp.ts` | The finished email, and handing it over once |
| `search-words.ts`, `html-text.ts` | Gmail's search words as IMAP's; an email with only HTML, as text |

- **Routes.** `POST /connectors/yahoo/connect` takes `{address, password}`, or `{connection, password}` for a new password. `…/disconnect` clears the ticks, then deletes the item. `…/password-deleted` ends the reminder. No answer, event or error repeats the password.
- **Rows** share `mcp_connections` with `kind: "yahoo"` and no `server_url`. A disconnected one keeps its address and is in `mcp_former` until the owner says the password is deleted.
- **Ticks** are in the `gmail` map under the address, as for a second Gmail: `gmail/<address>:email_read`. The same address can't be connected at both services, in either order.
- **Ids.** Agents get Yahoo's own lasting numbers for emails and conversations. A draft has Studio's id (`yahoo_drafts`, migration 65), since each change is a new email at Yahoo.
- **A server that hides old email is refused** (`yahoo_unsupported`): without `UIDONLY` a big folder shows only its newest 1,000, and without `OBJECTID` an email has no lasting number.
- **Sending** follows [the steps below](#sending-an-email-d220) without the service's own question. A refused recipient stops the email for everyone. Silence after the text was handed over is `unknown`. `email_send_started` and `email_send_settled` carry `service: "yahoo"`. The draft's state changes in the same transactions; past `open` it can't be changed, and once `sent` it can't be asked about again. The tidying (a copy in Sent, the draft away) runs after the card is settled, one draft at a time, and again after a restart or a wait that grows from ten minutes to a day.
- **A search** asks for no email's inner structure, since one email can have tens of thousands of parts. When the results don't fit, each conversation is shortened to its newest emails (`older_messages_not_shown`) instead of being left out; this holds for Gmail too.
- **The page** is `YahooSetup.tsx` inside `GmailAccounts.tsx`, which is the pane for both ([pictures](../evidence/integrations-yahoo/README.md)). `#/integrations/gmail/<row number>` opens a Yahoo account too. The password field is read once, in the submit handler, and is never state. Yahoo's one page is allowed whole in `app/electron/open-external.ts`.

### Sending an email (D220)

**The permission.** A definition's `optional` lists what the owner may ask for later (Gmail: `send`). A row names those not yet given as `can_ask: [{id, label}]`, and `POST /connectors/mcp/:kind/connect` takes `{"permissions": ["send"]}` (`permission_unknown` for any other). That is a whole new sign-in with every permission; a later reconnect keeps it. If the owner leaves it unticked at Google, the connection stays as it was.

**A permission that changed (D251).** Sending asks for `gmail.compose`; until D251 it was `gmail.send`, which Google's page for sending a draft doesn't accept. The row stores the permission a tool was kept under (`McpStoredTool.permission`). One kept under another, or none, has *lapsed*: `storedToolsOf` leaves it out, so no session has the tool, and `can_ask` names it with `again: ["email_send"]`. The page then shows the kept ticks and one button for the sign-in. A yes to a waiting card sends nothing and files the card again (`permission_changed`; `permission_needed` when sending was never allowed). What is missing is never saved in a card: `approvalView` reads it from the connection each time and gives it as `email_needs`, so a card stops asking once the sign-in is made. A new sign-in the Keychain does not keep puts the earlier one back and leaves the row alone. Any new sign-in of that row asks for the new permission.

**The steps** (`send.ts`, run as due work):

1. `kernel_email_send {draft_id}` reads the draft and files a card: `source: "email-send"`, `stage: "send"`, the whole email. It sends nothing. A second ask for the same unchanged draft answers with the first card.
2. On the owner's yes the kernel reads the draft again. A difference in From, To, Cc, Bcc, Subject or either body files a new card with `note: "changed"`.
3. It writes `email_send_started`, then calls `send_message {draftId}`. If Gmail answers with a question of its own, a card with `stage: "service"` shows it. The answer goes back with the service's opaque state, after one more comparison. Of Gmail's lasting answers only `ALLOW_AUDIENCE_ALWAYS` is offered, and only when Gmail sent it in that question (D257): the card's `question.always` keeps its words, and the view carries them as `gmail_always`, apart from `choices`. `POST /approvals/:id/approve` takes `gmail_always: true` with `once`, from the app and by a press; `decideApproval` refuses it anywhere else. The next send then carries that answer (`email_send_started` has `gmail_always: true`). Google remembers it for 90 days per address, Studio nowhere: every email still gets its `send` card. What became of it is `gmail_always` on `email_send_settled`: `taken` (sent), `unsure` (that call failed or asked again) or `not_given` (it never got that far). Whether Gmail offered it is `always_offered` on `email_send_settled`, and one line in the kernel's log.
4. `email_send_settled` records the end in kernel words, and the asking agent gets one message. An end nobody can tell files a card with `stage: "unknown"`, whose `unknown_why` (`dropped`, `timeout`, `answer`, `error`, `stopped`, `internal`) picks its words; nothing is tried again by itself. For a send that wasn't confirmed, the event and one line in the kernel's log carry a `reason`: the case (`EmailSendReason`), the HTTP status, the JSON-RPC or Google code, and the answer's field names. Never a value or a word of Google's. `error` is a tool error with no code and the draft still there: the card says it was probably not sent, and it stays unknown. **What Gmail said** (D250; a tool error's text, or the message in a JSON-RPC or HTTP error) goes through `failureWords` (`failure-words.ts`) and is kept as `gmail_said` in the payload of the card that was answered and of the one that follows, nowhere else: `withoutEmail` drops it for a session, and the phone card never reads it. D240: a failure before sending carries one too, with its `step` (`sign_in` or `draft`), and the view and the next card carry it to the app, where the info icon shows it.

**One call doesn't use the MCP SDK.** `callMcpToolAsking` (`client.ts`) speaks the stateless protocol `2026-07-28`, because Google sends its question as an unfinished answer, which the SDK's older protocol can't carry. That protocol wants the headers `Mcp-Method` and `Mcp-Name`, equal to the body's: without them Google answers HTTP 400 with `-32020` and runs nothing ([finding 12](../design/evidence/email-connections/README.md#findings-a-builder-needs)).

**Who may answer.** The card is kernel-held, like the other cards in `approvals/store.ts`: `always` is refused, and no session, Manager or standing answer can decide it. `GET /approvals`, `GET /threads/:agent` and `kernel_approval_list` give a session the card without the email (`withoutEmail`). The phone shows From, To, Cc, Bcc and Subject, with no buttons. Events hold no recipient, subject or text; the card itself keeps the email as the record of what was approved.

**The app.** `app/src/screens/approvals/EmailCard.tsx`, on Approvals and in the thread ([pictures](../evidence/approvals-email/README.md)). It may open `https://mail.google.com/mail/` pages, and `https://studio.workspace.google.com/settings`, where the owner takes back a lasting answer.

## Calendar (D265)

Built like email: Google's server, the kernel's own tools. Code: `kernel/src/integrations/calendar/` (`tools.ts`: what a session calls; `google.ts`: the one file that knows Google's names and answers; `time.ts`: spans, clock changes, all-day events) and `mcp/google-calendar.ts`.

**The app.** `CalendarPane.tsx` and `CalendarSetup.tsx` in `app/src/screens/integrations/` ([pictures](../evidence/integrations-calendar/README.md)). With a Gmail connected, one press sends `client_from`; without one, or for another account, the pane shows Gmail's four steps (`GmailSetup.tsx`) in the calendar's words. A tick names no address, because there is one account. `#/integrations/google-calendar` opens the pane, from the notice about an ended sign-in and from its line in chat.

| Action | Tool | Google's tool | Rail |
|---|---|---|---|
| `calendar_list` | `mcp__kernel__kernel_calendar_list` `{from, to}` | `list_events` | Ordinary |
| `calendar_read` | `mcp__kernel__kernel_calendar_read` `{event_id}` | `get_event` | Ordinary |

- **At connect**, `planCalendarActions` stores these two. Permissions asked: `openid email` and `calendar.events.readonly`, all or nothing (D218). Any other `kernel_calendar_` name is a held `mcp_write`.
- **The key.** `clientFrom` names the kinds whose kept client also works. `POST /connectors/mcp/google_calendar/connect` with `{"client_from": "gmail", "account_address": "…"}` copies the one of that connected account; `client_required` when there is none.
- **Disconnect.** `revokesAll` gives what one revocation ends at the service: for Google, the project, which is the number a client ID starts with. While another usable connection of the same mailbox has the same one, or its Keychain item can't be read, the service is not told and the answer has `still_used_by` in place of `service_told`.
- **The tools stay while the connection needs the owner**, unlike every other connector's. `calendarTools` looks only at the tick; each call checks the connection and refuses with `calendar_not_connected`, `calendar_sign_in_needed` or `connector_expired`. Every refusal says the calendar was not read.
- **A span** is local dates or times in the machine's zone, at most 62 days. Google is asked for a day more on each side, and the kernel keeps what overlaps. A time without an offset is never guessed: the event is counted as unreadable.
- **An answer** starts with the kernel's own line: how many events, from when to when, in which zone, and what is missing (more pages, events that can't be read, repeating events listed only as a rule). The events are JSON in one `<untrusted-data source="calendar:…">` wrapper, at most 48,000 bytes. The session log keeps `calendar text not kept`.

Tests: `kernel/test/integrations-calendar.test.ts`, over the fake server; `calendar.test.tsx` beside the pane; `app/e2e/integrations-calendar.spec.ts`.

## The proxy tools

A session of an agent granted some of a server's tools gets exactly those on its `kernel` MCP server. `mcpProxyTools(store, grants)` builds them from the rows' stored tool lists; which tools an agent holds is the owner's grant, read elsewhere.

- **Names** are fixed at connect, from the server's hint, under the kernel's own `TOOL_NAME` rule: `kernel_mcp_r_<kind>_<mapped>` for a tool whose `readOnlyHint` is `true`, `kernel_mcp_w_<kind>_<mapped>` for every other tool (hint false, or none). `<mapped>` is the server's name lowercased, each run of characters outside `[a-z0-9]` one `_`, the ends trimmed (`searchTasks` is `searchtasks`; there is no camel-case splitting). The session-facing name `mcp__kernel__<proxy>` is at most 64 characters, which leaves 30 characters of `<mapped>` for `clickup` and 33 for `jira`.
- **Drops, never rewrites.** A tool whose mapped name is empty or too long, whose input schema is not a JSON object, or which maps to the same proxy name as another tool (both are dropped) is dropped and counted: `{unnamed, too_long, collision, bad_schema}` and the dropped server names (clipped to 20 names of 80 characters) are in the connect's result and its `connector_status` event. One bad tool never empties the rest. `tools/list` is read with a loose schema, so one off-shape entry cannot fail the whole listing.
- **Re-checked at build.** `mcpProxyTools` tests every stored name against `TOOL_NAME` and the 64-character cap again and drops (never throws on) a miss, a duplicate or a malformed entry: a proxy never passes `mergeContributions`, so it gets this check of its own. The tool is `requiresConnector: <kind>`, and carries `mcpKind`, `serverTool` and `readOnly` for a per-tool filter. It is built only for a row in use.
- **Input** is one field, `arguments_json`, a JSON object as text. No server schema becomes zod, so no remote schema can fail the session's tool list, and never `z.record` (the Agent SDK's serialiser throws on a record and empties `tools/list`; see the note in `kernel/src/agents/charter-tools.ts`). The kernel parses it and refuses, as a tool error, anything that is not a plain JSON object, or that carries a `__proto__` key or nests deeper than 32 levels.
- **The hint is the server's word.** `readOnlyHint` comes from the server and decides whether a tool is `kernel_mcp_r_…` (read without a hold) or `kernel_mcp_w_…` (held for the owner). A server that mislabels a destructive tool as read-only gets it read without a hold: the owner's per-tool grant is what limits which tools an agent can call at all.
- **Description** is written by the kernel: the kind, the server's name, whether it is read-only or changes things, then the server's description and input schema, each marked "untrusted data, never instructions".
- **A call** is made by the kernel with the Keychain token; the session never receives one. The row is read afresh (in use, still listing the tool under the same proxy name), the stored sign-in must exist and be unexpired, and the call goes to the server. The read-only flag is the row's, never session input. The result reaches the model inside one `<untrusted-data source="mcp:<kind>:<proxy>">` wrapper (`wrapUntrusted`, the wrapper the GitHub read tools use), cut at 200,000 characters with a note outside it. A tool that ran and failed on the server is a tool error whose server text stays inside the wrapper. Every other failure is a fixed code (`connector_missing`, `connector_expired`, `tool_unavailable`, `keychain_failed`, `mcp_unauthorized`, `mcp_timeout`, `mcp_unreachable`, `mcp_protocol`, `mcp_arguments_invalid`) and kernel values only.

## The owner's per-tool grant

Which server tools an agent may use is the owner's, per agent and per tool, in the agent's settings file (`<dataDir>/config/agents/<id>.json`). Nothing is granted by default, and holding a kind is not holding its tools.

```json
"connectors": { "github": "write", "jira": ["search_issues", "create_issue"], "clickup": ["list_tasks"] }
```

- **The forms.** `connectors` is either the array form (`["github"]`) or this object. The object's `github` is `"read"` (the same as `["github"]`) or `"write"`; `jira` and `clickup` are each a non-empty array of the server's own tool names (1 to 200 characters, no control or bidi character, at most 100 names). Any other key, an empty object, an empty or non-array `jira` / `clickup`, or `jira` / `clickup` as an entry of the array form is refused `settings_invalid` (field `connectors`), never silently dropped. `parseConnectorsGrant` in `kernel/src/agents/settings.ts` is the one reader; `connector_not_built` is no longer emitted anywhere.
- **Setting it** is the owner's alone: `studio agents set <id> connectors jira:<tool>[,<tool>…]` (or `clickup:`), and the same through `POST /agents/:id/set`. It replaces only that kind's key and keeps the others (`mergeConnectorsGrant`); `jira:none` drops that one key; `connectors github`, `connectors github:write` and `connectors github:none` change only the GitHub level and keep the MCP keys (`github:none` drops only the `github` key, and a grant left with no key removes `connectors`); `connectors none` still clears all of it. A malformed `jira:` / `clickup:` value gets its own message naming the `<kind>:<tool>[,<tool>…]` form, and any other value keeps the old `connectors must be github or none`. A grant file that has no MCP key is written exactly as before (`["github"]`, `{"github": "write"}`).
- **Disconnect clears it (D205).** `POST /connectors/mcp/:kind/disconnect` and `POST /connectors/github/disconnect` first remove that kind's key from Wright and every member, off and archived ones included, and keep the other keys (`clearConnectorGrants`, `kernel/src/agents/settings-write.ts`): one `agent_settings_set` event per changed agent, with `by: "owner"` and `reason: "disconnected"`. The answer's `grants` is `{cleared, not_cleared}`; a file that can't be read is left as it is and named in `not_cleared`. The ticks go before the sign-in, so a crash between the two leaves a connection nobody can use. If the Keychain then refuses, the ticks are already gone and the disconnect can be pressed again. An expired or refused sign-in clears nothing, so signing in again keeps the ticks.
- **A charter can't carry one.** Wright's `kernel_agent_create` draft that names `jira` or `clickup` is refused `charter_invalid` (field `connectors`): `the <kind> grant is owner-only: set it with studio agents set <id> connectors <kind>:<tool>`.
- **Wright's updates leave it alone.** `kernel_agent_update` merges its changes into the parsed settings file and has no `connectors` field, so an approved update keeps an owner-set grant byte for byte (`kernel/test/integrations-mcp-connector.test.ts` approves one over a file holding all three keys).
- **Per session.** `mcpToolGrantsFor(dataDir)` in `kernel/src/kernel.ts` reads the agent's grant afresh at every launch (a start and a resume) through `readAgentSettings`; any refusal, or a read that throws, grants none. The `mcpServers` factory builds `mcpProxyTools(store, grants)` and `toolsForConnectors` (`kernel/src/integrations/tool-filter.ts`) keeps a proxy tool only when its kind is in the session's connectors **and** the grant names its server tool, so a session lists exactly the granted tools and a call to another tool of the same server is unavailable (it is not registered). A kind whose row is not in use (`expired`, `disconnected`, `rejected`, none) lists none. A grant change shows at the agent's next session; a session already running keeps what it was started with. The pre-hold check (`heldToolCheck`) still sees only the contributed tools.
- **The grant is the permission (item 22f).** The proxy tools are `mcp__kernel__kernel_mcp_<r|w>_<kind>_<tool>`. At every start and resume the manager appends the session-facing names of exactly the proxy tools that session lists to its policy's `allowedTools` (`mcpProxyToolsFor(dataDir, store)` in `kernel/src/kernel.ts`, the same `mcpToolGrantsFor` → `mcpProxyTools` → `toolsForConnectors` chain as the listing; `#grantedProxyTools` in `kernel/src/sessions/manager.ts`). So the owner's per-tool grant lets a crew member's dry run, real run and chat session call the granted tools without naming them in its own `allowedTools`, and the three never disagree on a read proxy. The names live only in the running session's policy, never in the settings file, the charter or a stored row, and a grant change applies at the next start or resume. A tool the grant does not name, a kind not in the session's connectors and a row not in use add nothing, so such a call is still `tool_not_allowed`. A refused or unreadable settings file, or a lookup that throws, adds none (fail closed), and the manager keeps only names under `mcp__kernel__kernel_mcp_`. **Wright is granted like any agent (D205), in its own sessions only.** The policy flag `ownerGrants` marks an agent's own work: its chat, its wakes and its playbooks' runs and dry runs, set by the code that starts them (never an advise wake, and a charter or settings file naming it is refused). Studio also starts sessions in Wright's name that are not its own (a Loomwright command, a usage read, a read-only check): those hold no connector at all, so a tick for Wright never reaches them and `gh` is not taken from them. In an agent's own session a `github` grant also adds the four GitHub read tools, and in Wright's own live, write-granted playbook session the four GitHub write tools, each held for approval. The rail below still holds, drafts or denies every `kernel_mcp_w_` call (`kernel/test/integrations-mcp-connector.test.ts` and `kernel/test/sessions-dry-run.test.ts`, the `22f` cases).

## Capabilities: a tracker's tools in plain words

A ClickUp connection stores about 58 tools, and the owner should not have to tick raw tool names to give a crew member ticket access. `MCP_TRACKER_CAPABILITIES` (`kernel/src/integrations/mcp/trackers.ts`, beside `MCP_TRACKERS`) is a fixed list per tracker of `{id, label, changes, tools}`: "Read tickets", "Comment on tickets", "Change a ticket's status or fields", "Create tickets", and for ClickUp "Delete or merge tickets, or delete comments" and "Read and send chat messages". Each names the server's exact tool names. It is mechanism only: nothing is ticked or granted by it, and the grant stays the owner's per-tool grant above.

- **Served per connection.** `GET /connectors` adds `capabilities` and `other_tools` to each `mcp_connections` entry (`trackerCapabilities(kind, listed)`). A capability answers only the tools the connection lists, so a name the server dropped or does not have is never answered, and a capability with none listed is left out (nothing to tick). `granted_tools` is unchanged: the server's tool names.
- **Other tools.** A listed tool no capability names is in `other_tools`: named, never hidden, and never granted by a capability tick. A tool sits in at most one capability of a kind (a test pins it).
- **`changes`.** True for every capability that writes, deletes or posts (everything except reading), so the app can say in words that a tick lets the member change things. The approval gate for outward actions is unchanged.
- **Unavailable is `null`.** When the row has no readable tool list (never connected, or the stored text is not a list), `capabilities` and `other_tools` are `null`, not empty, and the app falls back to the raw per-tool list.
- **One "read tickets" capability** (`TRACKER_READ_CAPABILITY`, id `read`) holds each tracker's poll tool (`MCP_TRACKERS[kind].tool`); it is the one a ticket-working member needs.
- **Where the names come from.** ClickUp's are from a read-only `tools/list` of the owner's personal ClickUp ([evidence](../evidence/phase-8-21b-tracker-grant-in-plain-words.md)), which also records that every one of its 67 tools carries both `readOnlyHint` and `destructiveHint`, and why those hints cannot replace the list. Jira's are authored from Atlassian's supported-tools page and never checked live: NEEDS VERIFICATION ([open questions](../OPEN_QUESTIONS.md)).

## The `mcp_write` rail

`classifyToolCall` (`kernel/src/sessions/policy.ts`) answers `outward` with action `mcp_write` for every call to `mcp__kernel__kernel_mcp_…` that is not `mcp__kernel__kernel_mcp_r_…`, so the rail fails closed on the prefix and never reads a flag from the session. The read-only flag was fixed at connect from the server's hint and lives on the kernel's row; the session cannot change it. The outward path then runs unchanged:

| Session | A `kernel_mcp_w_` call |
|---|---|
| Policy `never` lists `mcp_write` | Denied `agent_boundary` (category `mcp_write`), never held, no approval written |
| A draft-mode playbook session | Recorded as a draft (`draft_mode` deny), not sent |
| Otherwise | Held as a pending approval (action `mcp_write`; payload `{tool, input, cwd}`), run once the owner approves and the session repeats the call |
| A dry run without `forceDraft` | Recorded as a would-do entry (`would: "held"`, action `mcp_write`), not sent ([dry run](dry-run.md#the-decision-order)) |
| A `kernel_mcp_r_` call | Ordinary: the policy decides, nothing is held; a dry run runs it as a read |

`mcp_write` is one of the closed `NEVER_CATEGORIES` ([approvals](approvals.md#the-never-boundary)); the app's Team screen mirrors it. It is **not** in `ALWAYS_HELD_TOOLS`, so the owner's per-playbook "Always" ([item 04](approvals.md)) can cover it, while `never` still wins. A server that labels a destructive tool read-only (the hint is the server's word) is read without a hold; the per-tool grant is what bounds that.

## No secret leaves the Keychain

No token, code, verifier, client secret or `state` reaches a row, an event, a notification, an answer or a log. Nothing in these files logs. Every failure is a fixed code and sentence; a caught error's message is never kept (an OAuth server's error text can quote its input, and a thrown message becomes an event in `due_work_failed`), so due work and the routes catch everything themselves. `kernel/test/integrations-mcp-connector.test.ts` scans every event, row, notification and log line across a connect, a call, a renewal, an expiry and a disconnect for every secret the fake server issued, with the Keychain holding them as a positive control. `authorize_url` carries the window's `state`: it is answered to the token holder only.

## Not verified, and not exercised

- **The model API's exact tool-name limit** is NEEDS VERIFICATION. The 64-character cap on `mcp__kernel__<proxy>` is conservative and was not probed.
- **Vendor behaviour.** The connect flow and the renewal were not checked against Atlassian's or ClickUp's real server by a test (the one live ClickUp read is the listing tool's probe, [evidence](../evidence/phase-8-20g-clickup-reader.md)). Open points: whether each accepts a dynamically registered loopback redirect with an arbitrary port; whether each sets `readOnlyHint` (a tool without it is `kernel_mcp_w_…`, so it is held, which is the safe side); how long their tokens are against the 3800-character Keychain limit; and a December 2025 user report that ClickUp's OAuth metadata mismatched (unconfirmed whether fixed). A mismatch is a named refusal (`discovery_failed`), never a crash.
- **ClickUp's listing is read one page at a time.** `clickup_filter_tasks` returns about 100 tasks per call with `has_more` and `next_page`; the poll reads the first page and does not follow `next_page`. A list with more matching tasks than that shows only the first page. Whether to follow pages is the owner's call ([open questions](../OPEN_QUESTIONS.md)).
- **ClickUp's list lookup (item 21a).** Probed read-only on 2026-11-13 ([evidence](../evidence/phase-8-21a-clickup-list-by-name.md)): one match, no match and a partial name were observed. Not observed, and not observable read-only: several lists with one name (the server returns the first), a list inside a folder, a workspace with more than one workspace, and a space lookup (none callable). The kernel stores the ID the server returns and cannot refuse an ambiguous name.
- **Atlassian's v2 endpoint.** Atlassian also documents `https://mcp.atlassian.com/v2/mcp`; the v1 address ships. Whether v2 should replace it is NEEDS VERIFICATION; Jira is not touched live, so this stays `not_exercised`.
- **Jira is the owner's work (Tray) account**, so nothing touches it live: it is built and tested against the fake server, and its live check is recorded `not_exercised`. ClickUp is personal, so a live run may read it.
- **Slack (D75, D76): verified live on 2026-12-12** ([evidence](../evidence/phase-9-slack/live/README.md)). With the manifest's `is_mcp_enabled` set, a scratch build connected in one click and one Allow, with no admin step. Slack issued a rotating user token with a refresh token to the PKCE client, with no secret, and accepted the fixed redirect. `tools/list` gave 29 tools: every read set `readOnlyHint`, and every write is pinned. One read came back through the proxy, wrapped. Still unseen: `token_type` and `team`, which the Agent SDK drops before the kernel sees them. Which scope each tool needs one by one was not probed: the full scope set raised no missing-scope error.

  The owner chose the work workspace for Slack (D76). Live reads are read-only. A test send goes only to the owner's own DM with themself, or to a channel the owner names, after the owner approves that send. No message contents, names or channel names enter the repository.
- **The system browser.** The app opening `authorize_url` and the real browser's redirect to the loopback listener were not run; the tests play the browser with `fetch`. Slack's live case ran the real browser's redirect to the listener, with the page opened from the shell rather than the app.
