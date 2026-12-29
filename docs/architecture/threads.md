# Threads

Part of [Phase 5 features](../ARCHITECTURE.md#phase-5-features). Built and documented by **item 06** (a thread route interleaves an agent's messages with one-line event cards), in the console's `threads.ts` part (`kernel/src/console/threads.ts`): the item shapes, the event list and the paging.

**Routes:** `GET /threads/:agent`; phase 8 item 17 adds `POST /threads/:agent/:thread/summarize`, `GET /threads/:agent/:thread/summary`, `POST /threads/:agent/:thread/start-fresh` and `POST /threads/:agent/:thread/rename` ([below](#phase-8-item-17-continuity-figures-titles-and-the-write-routes)).

**Contract types it fills** (`app/src/api/contract.ts`): `ThreadsQuery`, `ThreadItem` and `ThreadResponse`; item 17's `ThreadMessageFields`, `ThreadFigures`, `ThreadSummarizeResponse`, `ThreadSummaryResponse`, `ThreadStartFreshBody` / `ThreadStartFreshResponse` and `ThreadRenameBody` / `ThreadRenameResponse`.

Chat (Wright's thread) and each Crew thread render exactly one agent's thread (D25, and change 5 in [DESIGN.md](../DESIGN.md#what-the-review-changed-and-why)): what was said to and by the agent, and one-line cards for what the kernel did about it, with the agent's pending approvals at the end. `GET /threads/:agent` is a mechanism (invariant 1) and read-only: it writes nothing. Item 17's thread data lives in migration 22's tables ([brain](brain.md#threads)).

## The route

`GET /threads/:agent[?before=<cursor>][&limit=N]` answers JSON:

| Answer | When |
|---|---|
| `200 {items, next_before, pending_approvals, thread_summarize_hint_tokens, threads}` | A page of the thread (see [Paging](#paging)); the last two are item 17's ([below](#phase-8-item-17-continuity-figures-titles-and-the-write-routes)). |
| `400 {error: "invalid_limit"}` | `limit` is not a whole number from 1 to 200 written in digits. |
| `400 {error: "invalid_before"}` | `before` is not a cursor this route wrote. |
| `404 {error: "no_such_agent"}` | `:agent` is neither `wright` nor a registered crew member (`active` or `off`: an `off` member's thread is still readable). |

The query is checked before the agent, as `POST /ask` checks its body first. `pending_approvals` is every `pending` approval whose `requesting_agent` is the agent, oldest first, each as `GET /approvals` shows one; it is the same on every page.

## Items

Every item is one of two shapes (the contract's `ThreadItem`):

- **A message:** `{type: "message", …row}`, one `brain_messages` row with all its fields, for every row whose `agent` or `from_agent` is the agent. A delegation from Wright to `mason` is the row `agent: "mason", from_agent: "wright"`, so it is in both threads; its `from_agent` marks it, in Wright's thread, as what Wright sent. `text`, `reply_text` and `detail` are untrusted data, passed on as stored.
- **An event card:** `{type: "event", id, at, kind, summary, ref}`, one `events` row. `summary` is one kernel-written line; `ref` names the row the event is about (`{session_id}`, `{playbook_id}`, `{approval_id}`, `{agent_id}` or `{trigger_id}`, `null` when the payload lacks it) and is never the payload itself.

### The event kinds

Only the kinds in the closed list `THREAD_EVENT_KINDS` are cards, each tied to an agent as follows. Any other kind (for example `session_output_appended`) is never a card, and neither is an event tied to another agent.

| Kind | Tied to the agent when | Summary (example) |
|---|---|---|
| `session_status` | its `session_id`'s session has `sessions.agent` = the agent, and its payload's `to` is `running` (a start) or a terminal status (`isTerminalStatus`: an end) | `Session 4 started`, `Session 4 ended: failed (result_error)` |
| `playbook_created`, `playbook_updated`, `playbook_enabled`, `playbook_disabled` | its payload's `playbook_id` names a playbook whose `owning_agent` is the agent | `Playbook triage created (version 1)` |
| `approval_requested`, `approval_decided` | its payload's `id` names an approval whose `requesting_agent` is the agent | `Approval 7 requested: open_pr`, `Approval 7 denied: open_pr` |
| `agent_created`, `agent_renamed`, `agent_settings_set`, `agent_status_changed` | its payload's `id` is the agent | `Agent mason renamed from Mason to Stone` |
| `trigger_registered`, `trigger_fired` | its payload's `trigger_id` names a trigger whose `owning_agent` is the agent | `Trigger 3 registered`, `Trigger 3 fired (notify)` |
| `draft_output_recorded` (tie `session`) | its `session_id`'s session has `sessions.agent` = the agent | one line naming the draft and its session (sentence in `threads.ts`) |
| `poll_item_skipped`, `poll_item_queued` (tie `playbook`) | its payload's `playbook_id` names a playbook whose `owning_agent` is the agent | one line naming the playbook and whether the item was skipped or queued (sentence in `threads.ts`) |
| `connector_status` (tie `owner`) | the agent is Wright (`ASK_AGENT`): a connector is the owner's, not an agent's, so it shows in Wright's thread only | one line naming the connector's new status (sentence in `threads.ts`) |
| `answer_new_conversation` (tie `session`, D268) | the agent's session took another agent's answer that no conversation could take | whose answer it is, and why it started a new conversation |
| `agent_chain_stopped` (tie `session`, D273) | the agent's session was refused one more request in a row between agents | the agent, how many, and whether the number is the owner's |

The four kinds before the last two were added by the phase 6 foundation, with their ties, before any code writes them, so the items that write them (03 `connector_status`, 04 and 05 the poll kinds, 07 `draft_output_recorded`) and the item that draws their cards (12) never edit `threads.ts`. `owner` is the one tie that names no stored row: it puts the event in Wright's thread. See [integrations](integrations.md) and [draft mode](draft-mode.md).

`memory_updated` is not in the list: the kernel now writes that kind, but only for the owner's own writes (`PUT /memory/file`, payload `{path, by: "owner", size, content_hash}`, tied to no session or task), and it has no thread tie yet, so it stays out of `THREAD_EVENT_KINDS` (the gap with the approved design is logged in [open questions](../OPEN_QUESTIONS.md#deferred-decisions)). A new kind becomes a card only by adding it to `THREAD_EVENT_KINDS` with its tie (and its sentence beside the others in `threads.ts`).

### Summaries are escaped

Payloads and stored names are untrusted data (invariant 3). A summary is built from the kind and typed stored fields only: a field that is absent or of the wrong type (or a payload that is not JSON) leaves it out, for a generic sentence such as `Trigger 3 fired`, never a throw. Every stored string inside a summary (a playbook's slug, an approval's action, an agent's id or names, a setting's field, a status, a reason) passes through `shown` (`kernel/src/approvals/cli.ts`), the escaping the CLI uses: control characters, a newline included, become `\xNN` (`\n` for a newline) and bidi controls `\uNNNN`. So a summary is always one line and can't reorder or recolour what the app shows.

## Paging

The two sources share one order, by `(at, type, id)`: a message's `created_at` and an event's `at` are both ISO-8601 UTC text with milliseconds, so comparing them as text is comparing time (a row whose time some writer stored in another spelling sorts by its text, and paging stays exact because the cursor compares the same text); at the same instant an `event` sorts before a `message`, and then the lower id first. Every item has a distinct key, so the order is total.

- A page is the newest `limit` items (default 50, at most 200) strictly before the cursor, or the newest of all with no `before`, returned oldest first.
- `next_before` is the cursor for the page before it: the key of the page's oldest item, encoded. It is `null` when no older item remains, so following `next_before` until it is `null` reads every item exactly once, even when items share a timestamp.
- The cursor is opaque: the app passes back the `next_before` it got and never builds one. Today it is the base64url of the JSON `[at, type, id]`; a `before` that is not one, in its canonical spelling, is `400 invalid_before`, never a silent first page.
- A new item arriving between two page reads is newer than every cursor already handed out, so paging backwards never sees it or skips anything because of it; the app reads the newest page again (or follows the [event feed](feed.md)) to see it.

Each page reads at most `limit + 1` rows from each source, both newest first under the same strict `(at, type, id) <` cursor test, merges them and cuts at `limit`: the extra row tells whether an older item remains. `events` has no index on `kind` and `brain_messages` none on `agent` or `from_agent`, so each read scans its table's candidate rows; adding an index needs a migration, which is out of this item's scope.

## Phase 8 item 17: continuity, figures, titles and the write routes

Thread continuity itself (replies, references, the replay) is the brain's ([brain](brain.md#threads)); this part reads it and adds the owner's thread routes. Everything is in tokens, never dollars (D24).

**Message fields.** Every message item adds, after its row's fields (the contract's `ThreadMessageFields`): `thread_id`, its thread's id (the thread's first row's; a row with no thread data is its own thread); `continuation`, how its session continued the thread (`resumed`, `replayed`, or `null` for a first message and before a session starts); and `session_title`, the title its session carries (`null` when the row had no session).

**Thread figures.** `threads` holds one `ThreadFigures` per thread a message item of the page is in, by thread id: `{id, agent, title, renamed, messages, latest_reply_tokens, summary_estimated_tokens}`. `messages` is how many rows the thread holds. `latest_reply_tokens` is the context size of the session of the thread's newest replied row: its newest `session_context` event (`latestSessionContext`, `kernel/src/sessions/context-size.ts`), deliberately not D26's counted tokens, `null` when that session has no reading. It was once read from `sessions.model_usage_json`, which is a cumulative billing total over every call of the SDK session, not the context (live session 311 read about 17.97M tokens, far past any window); see [the context reading](#the-context-reading-and-the-rollover). `summary_estimated_tokens` is the summary file's size (`memory/<agent>/threads/<thread>.md`, read at answer time) in characters divided by 4, rounded up: an ESTIMATE, as its name says, never a count; `null` when there is no summary file. `thread_summarize_hint_tokens` is the agent's owner setting of that name (an optional field of `config/agents/<id>.json`, which no session may write, D34), `null` when unset or the file is refused; the app highlights Summarize past it. The kernel never sets it.

**Titles.** `title` (and every `session_title`, and `GET /sessions`' and `GET /tasks/:kind/:id`'s `SessionSummary.title`) comes from one module, `kernel/src/brain/titles.ts`, derived at read time with no model call:

| Start kind | Title |
|---|---|
| Chat or Crew message | its first non-blank line, at most 80 characters (a longer one ends in `…`) |
| a reply (and a summary request) | its thread's title |
| a playbook run | the playbook's name (`sessions.playbook` → `playbooks.name`), never its id |
| a delegation | `From <agent>: <first line>` |
| a trigger's message | `Trigger #<id>: <first line>` |
| an approval's message | `Approval #<id>: <the approval's action>` |
| a fresh thread from a summary | the old thread's title marked ` (continued)` |
| a task's session | the task's title |
| any other session | `Session #<id>` |

The owner's rename wins over the derived title, for the thread and every session in it (a fresh thread started from it shows the rename marked continued). Every title is one line: control and bidi characters stripped, whitespace collapsed. No session start path writes a title, so playbook-run code is unchanged; the only stored title is the rename, `brain_threads.title`. A title is untrusted text shown to the owner, never put into a prompt, and no agent tool renames.

**The write routes** (`:thread` is a thread id; `400 invalid_thread` when it is not a positive integer, `404 no_such_thread` when it is not one of the agent's thread ids, `404 no_such_agent`):

| Route | Answers |
|---|---|
| `POST /threads/:agent/:thread/summarize` | `202 {message_id, queue_id, thread, file}`: queues one owner message continuing the thread's newest started row; its reply is written to `file`. It runs in the continued row's workspace, which must still be listed. `409` `kill_switch_engaged`, `agent_off`, `summary_exists {file}`, `summary_unreadable {file, problem}`, `nothing_to_summarize`, `workspace_not_listed`, and, only when the continued row has a workspace (the agent's settings are read to check it), `model_unset {file, field}`, `settings_invalid {file}`, `settings_missing {file}`. |
| `GET /threads/:agent/:thread/summary` | `200 {thread, file, text, truncated}`: the file as it is on disk now. `404 no_summary {file}`, `409 summary_unreadable {file, problem}`. |
| `POST /threads/:agent/:thread/start-fresh` body `{summary?, text?}` | `202 {message_id, queue_id, thread, from, file}`: writes the owner's `summary` to the file when given, then starts a new thread quoting the file as data and marks the old one summarized into it. The new thread runs in the old thread's workspace (its newest started row's, else its first row's), which must still be listed. `400 invalid_body`; `409` `kill_switch_engaged`, `agent_off`, `already_started_fresh {summarized_into}`, `workspace_not_listed`, `model_unset {file, field}`, `settings_invalid {file}`, `settings_missing {file}` (as summarize: only for a thread with a workspace), `no_summary {file}`, `summary_unreadable {file, problem}`, `history_too_large {thread, size, bound}`, `summary_unwritable {file, code}`. |
| `POST /threads/:agent/:thread/rename` body `{title}` | `200 {thread, title, renamed}`: stores the owner's title (one line, 1 to 80 characters after stripping), or clears it with `title: null`, and answers the thread's title now. Writes no event, queues nothing and starts no session. `400 invalid_body` (no `title`, not a string or null, blank, or over 80 characters, naming the size and the bound). |

An agent's session runs with its memory folder as its working directory, so it could plant a symbolic link there. The kernel never writes or reads a summary through one: a link at `memory/<agent>`, at `threads/` or at the file is refused (`symlink_refused`), and so are a file with more than one hard link (`hard_link_refused`), anything at the path that is not a regular file, such as a FIFO, which is opened without blocking and refused (`not_a_file`), and a folder component that is not a directory (`not_a_directory`); any other open error is named by its code. So the routes answer `summary_unreadable` / `summary_unwritable`, a summarize reply fails to save on its row, and a `summary` reference falls back to the thread's exchanges with the problem stated.

Summarize and start-fresh queue `message` events through `enqueueEvent`; the loop's handler starts the session (invariant 2). The rename is an owner metadata edit, so the kill switch and an `off` agent do not refuse it.

### The context reading and the rollover

**The context reading.** At each `result` the session manager records `session_context` `{tokens, window, model, source}` against the session:
- first `source: "last_call"`, at once: the newest main-loop assistant message's `input + cache-read + cache-write + output` tokens (a subagent's messages never count). Its input side is exact, but a streamed message's own `usage` under-reports its output, so after a long reply it is short by about that reply's length;
- then `source: "cli"`, when the CLI answers the SDK's `getContextUsage()` control request, asked at the result before the input closes: the CLI's own count (`totalTokens`, window `rawMaxTokens`). The newest reading wins, and a CLI count answered after a newer result of the same session is dropped, so it never replaces that newer reading. A CLI that has exited or refuses leaves the first reading standing.

Measured on the real CLI (SDK 0.3.284, Haiku 4.5, `probes/p19-context-size.mjs`, 2026-12-12): turns 1 and 3 of a session read within 6 tokens of `getContextUsage()`; after a 60-item list, turn 2's per-call reading was 1,702 tokens short (its message reported 3 output tokens); and a `getContextUsage()` sent at the result and followed at once by the input's close was still answered. A compaction the CLI does on its own is recorded as `session_compacted` `{trigger, pre_tokens, post_tokens}`.

**The rollover** (`kernel/src/brain/rollover.ts`, the owner's 2026-12-12 request). `thread_rollover_tokens` is an optional field of the agent's settings file, beside the hint and like it set only by the owner's edit (D34); unset, nothing rolls over (invariant 1). It is the owner's Summarize and Start fresh, run by the kernel at that size:
1. When the owner's chat message (`source: "ask"`) is replied by a session whose newest reading is at or past the size, the kernel queues the thread's summary request: the summarize route's own message (`summarizeText`, continuing the newest started row, in its workspace), whose reply is written to the summary file. Once per thread (`thread_rollover_summary_queued`), and never when the thread already has a summary file, a summary request running, or was started fresh.
2. At the owner's next message in that thread, before its continuation is planned, when the summary file exists: the message becomes the first message of a fresh thread with the old thread as its `summary` reference, with Start fresh's records (`summarized_into`, `continued_from`) in one transaction (`thread_rolled_over`). A message while the file is not there continues the thread as before; a summary that is unreadable or past the summary bound is never used, and the reason is recorded once (`thread_rollover_skipped`).
Manager wakes, delegations, triggers, approval decisions and summary requests never roll over. The check at step 1 reads the reading present when the reply is written; when the CLI's count arrives later, the per-call reading decides that step (short by at most the reply), and a later reply's check sees a newer reading.
