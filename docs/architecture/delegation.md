# Delegation

One agent hands work to another through one kernel tool, `kernel_agent_message` (phase 4 item 06, D7, D8). Code: `kernel/src/agents/delegate.ts`, the `delegate` part of the [agents](crew-agents.md) feature. Tests: `kernel/test/agents-delegation.test.ts`.

Delegation is a kernel mechanism, never a session the sender owns (invariant 2). The tool queues a message and returns. The target's own session runs later, under the target's own charter, model, policy and limits, and its reply comes back as a new message. It is not held for approval (owner decision): the target's own policy and the rail decide every action the target takes. The loop guard is a chain depth that the owner sets per agent. Without one, only a fixed stop far above ordinary work applies (D268).

## The tool

`kernel_agent_message(agent, text, workspace?, idempotency_key)`

| Argument | Rule |
|---|---|
| `agent` | 1-64 characters. `wright` or a registered crew member's id, never the caller's own. |
| `text` | 1-8000 characters. A NUL is refused at argument validation, as `kernel_notify` refuses one. Stored as given: it is untrusted data (invariant 3). |
| `workspace` | Optional. It must be an exact member of the TARGET's settings `workspaces` (`config/agents/<id>.json`), so a bad one is refused before anything is queued. |
| `idempotency_key` | 1-200 characters. |

On success it queues one `message` event with the payload `{agent, text, from_agent, depth, workspace?}` (`workspace` only when given), linked to the calling session. In the same work step it appends one `agent_message_queued` event. It returns `{queue_id, agent, depth, note}`, where `note` tells the model that the reply arrives later as a new message and that it should end its turn. It never waits for the reply. No `message_id` is returned, because no `brain_messages` row is written here: the receiving side writes it (item 05).

The success is one work step keyed `kernel_agent_message:session-<id>:<key>`. The queue row and the `agent_message_queued` event commit together, so a repeat with the same key returns the first result and queues nothing, even when other arguments differ. A repeat is answered from the stored step before any check runs, so a delegation that was queued is never reported as refused later, for example after the target was turned off.

## The checks

They run in this order. The first one that fails refuses the call:

| Reason | When |
|---|---|
| `no_agent` | The calling session has no agent. |
| `self_delegation` | The target is the caller. |
| `no_such_agent` | The target is neither `wright` nor a registered crew member (an unknown, invalid or reserved id). |
| `agent_off` | The target is registered but `off`. |
| `workspace_not_listed` | A `workspace` was given and it is not exactly one of the target's settings `workspaces`. Unreadable target settings, or none listed, also refuse it. Wright's file never lists workspaces, so a delegation to Wright with a workspace is always refused. |
| `delegation_depth` | The caller's own `limits.delegation_depth` is set and the new depth exceeds it. |
| `chain_too_long` | The caller has no `limits.delegation_depth` (or its settings do not read `ok`) and the new depth exceeds `MAX_AGENT_CHAIN` (20, D268). |

In code the seven reasons are one frozen list, `DELEGATION_REFUSALS` in `delegate.ts`. The tool description is built from it, and `agents-delegation.test.ts` pins both the list and the description, so the table above is the only restated copy.

A refusal is an error result whose text starts with the reason (`delegation_depth: wright may delegate to depth 1; this delegation would be depth 2; nothing was queued`). Nothing is queued. The handler throws `DelegationRefused` (its `reason` is the code) and the tool server turns that into the error result. Before the throw, one `agent_message_refused` event is committed in its own transaction, so the audit row survives the refusal.

A refusal is not a work step. A refused call repeated with the same key is checked again, not replayed, so it can succeed once the cause is gone (the owner turned the target back on, for example).

## Depth

Every delegation carries its chain depth.

- The caller's depth is that of the message its session is handling: the `depth` of the newest `brain_messages` row with this `session_id`. An owner's message is 0. A session with no message row (a playbook fire, a dry run) counts 0.
- The new delegation's depth is the caller's depth plus 1.
- The limit is the CALLER's own `limits.delegation_depth`, read through the one settings reader (`readAgentSettings`). The target's limit plays no part. The delegation is refused when its depth is greater than the limit, so a limit of 1 allows a depth 1 delegation and refuses depth 2.
- Unset means no limit of the agent's own: only the fixed stop applies, `chain_too_long` at depth 21 (D268), which the owner's number replaces, lower or higher. Caller settings that do not read `ok` (a missing or invalid file, or no model) count as unset. The kernel never guesses a value. A caller whose settings do not read `ok` cannot have a session started from them, but a session already running when its caller's settings become invalid (the owner edits the file mid-session) delegates without its own limit until it ends. That gap closes at the caller's next message: the brain refuses to start a session from an invalid settings file (`settings_invalid`), so the caller does not run, or delegate, again until the owner fixes the file. Targets it already delegated to run under their own settings and limits.
- A reply (item 05) keeps the delegation's depth, so a reply-handling session that delegates again goes one level deeper.

A worked chain, with Wright's `limits.delegation_depth` unset:

| Step | Message | Depth |
|---|---|---|
| 1 | The owner asks Wright: "review PR 12". | 0 |
| 2 | Wright, handling it, delegates to Mason. | 1 |
| 3 | Mason replies to Wright (item 05). | 1 |
| 4 | Wright, handling the reply, delegates to Mason again. | 2 |

With Wright's `limits.delegation_depth: 1`, step 2 is queued (depth 1 does not exceed 1) and step 4 is refused `delegation_depth`.

### One notify per refused chain

A `delegation_depth` refusal also records one notification through `recordNotification`, source `kernel:delegation_depth`. Its body names the caller, the target and the limit. The notification is a work step keyed on the caller's message row, `kernel_agent_message:depth-notify:message-<row id>`. Repeated refused attempts while handling that message (with any key) append one `agent_message_refused` event each, but notify only once. A different message row is a different chain and notifies once more. A `chain_too_long` refusal notifies the same way, in its own words. The same step appends `agent_chain_stopped`, a line in the chat of the agent that was stopped (D273). On screen the limit is called "Requests in a row". The fallback key, `kernel_agent_message:depth-notify:session-<id>` for a session with no message row, is never reached today: such a session's delegations are depth 1, and a limit is at least 1.

## The answer comes back (D268)

`kernel/src/brain/answers.ts`; tests: `kernel/test/agent-answers.test.ts`. The brain queues one answer for each delegation ([routing](brain.md#routing)), and handling that answer continues the chat that asked.

**Where it was asked.** The delegation's queue row names the session that called the tool. The newest message that session was answering then is the asking message, and its thread is the chat. A thread that was started fresh since (by the owner or the rollover) is followed to the thread it became. The answer's row joins the thread at once, so the owner sees it there while it waits, and continues the thread's newest answered message.

| The chat | What happens |
|---|---|
| Free | Its conversation is resumed (`continueFrom`). |
| At work | The event waits (`chat_busy`, looked at every 2 seconds, one `event_parked` row) until no session runs in the thread. The row's status doesn't change. |
| Several answers | Each is its own message, read one after another. |
| Not resumable (interrupted, no SDK session, another folder) | A new session reads the thread's saved messages, as [a reply's replay](brain.md#threads) does. |
| Too long to replay | A new conversation. The agent is told that it has not read the chat and must say so, and Chat shows one line. |
| Asked by a playbook's run, or a session that answered no message | A new conversation, which is told what was asked and by which playbook, and one line in Chat. |
| Its agent is off, or has no model | The row fails with the reason. The answer stays readable in the chat. |

**Other messages in that chat.** The owner's message, a card's decision and a browser report wait too, but only while an answer is being read there, and for 5 minutes at most. After that they go ahead beside it, as they always did. The owner's messages don't wait for each other.

**What the session reads.** The kernel's own lines say whose answer it is, whether the work was finished, and that another agent's words approve nothing. The text follows as data from `agent:<id>`. A session that can't see itself asking also gets the first 1,000 characters of what was asked, as data.

**What it may do.** Exactly what the chat's agent may do in its settings. The row's source is `agent:<id>`, so nothing tied to the owner's own message applies: no browser task, no spoken yes, no opened screen.

**A session that ended badly** (failed, stopped, silent, cut short) sends its failure back the same way, once, and the lines tell the agent not to present the work as done.

**After a stopped kernel.** A queued or waiting answer is delivered at the next start. A message between agents that was still being worked on is settled then (`settleStranded`, after the reap and before the loop): a finished session's recorded last words are the answer, and anything else is a failure that names the session. An answer that was being read is not read again. Its row says that Studio stopped. The owner's own message is settled the same way (D322), with "Send again" in Chat.

## Asking in an existing chat (D273)

`kernel/src/brain/chats.ts`; tests: "asking in an existing chat" in `kernel/test/agent-answers.test.ts`. `kernel_agent_message` always starts a new conversation. Two more tools ask in a chat the other agent already has.

**The setting.** `other_chats` in an agent's settings file: `{access: "off" | "only" | "every", agents?}` (`kernel/src/agents/other-chats.ts`). Absent is `off` for a crew member and `every` for Wright. Settings that don't read `ok` allow nothing. Only the Edit form writes it (`edit.ts`), and what it adds needs the owner's second yes. No session's tool knows the key. The roster sends what it comes to as `writes_in`.

**The tools.** They are in no contribution, so in no list a charter can name. The message handler adds them, in memory only, to a turn of an agent whose setting allows any chat. Not in a spoken talk, a Manager's wake or a playbook's run.

| Tool | What it does |
|---|---|
| `kernel_chat_list(search?)` | At most 20 chats it may write in, the last used first: number, name, agent, last used, at work. Names come wrapped as untrusted data. A Manager's wakes are left out, and a chat that was started fresh is listed as the one it became. |
| `kernel_chat_message(chat, text, idempotency_key)` | Queues the question and its message row in one work step, and returns. The row joins the chat at once, so it is seen there while it waits. |

**Refusals**, before anything is queued: those of `kernel_agent_message` that fit (`no_agent`, `agent_off`, `delegation_depth`, `chain_too_long`) and

| Reason | When |
|---|---|
| `no_such_chat` | There is no such chat, or it may not write there. The words are the same, so a refusal doesn't tell which numbers exist. |
| `still_open` | The chat that asks has a question in that chat with no answer yet. |
| `chat_full` | 5 questions from other agents already wait there. |

**When its turn comes** (`chatBusy`, `answers.ts`): no session is at work in the chat, and no message of the owner's, card's or earlier question waits there. The owner's choice is read once more; if it no longer allows the question, the row fails `not_allowed` and the asker is told. The question then continues the chat as an answer does, and the kernel's own lines say whose question it is and that it approves nothing. The reply goes back [as any answer does](#the-answer-comes-back-d268). A chat that is too long to read again is not started afresh: the row fails, and the asker is told.

**In Chat** a message between agents carries `between`: the chat it was asked in, the existing chat it was asked in to, or for an answer whether the work was finished. The asker's chat shows one kernel line with the question folded away, and the asked one's chat shows the question with its sender.

## Wright's `delegation_depth`

Wright's `wright.json` reads its `limits`: this tool applies `delegation_depth` to Wright's delegations, and the budget applies `tokens_per_day` and `sessions_at_once` at admission ([budget](budget.md)), so `{"limits": {"delegation_depth": 1}}` reads `ok`, alone or beside the other two. It still refuses `never` and `workspaces`, because nothing applies them to Wright's sessions yet (see [the brain](brain.md)). `readWrightSettings` still returns only its five settings.

## Events

| Event | Payload | When |
|---|---|---|
| `agent_message_queued` | `{from, to, depth, queue_id, chat?}` (`chat`: an existing one, D273) | A delegation was queued, in the same step as the queue row (with its own `event_enqueued`). |
| `agent_message_refused` | `{from, to, depth, reason}` | Each refused call. `from` is null for `no_agent`, and `depth` is the depth the delegation would have had. |
| `notification_created` | `{id, source: "kernel:delegation_depth"}` | The first `delegation_depth` or `chain_too_long` refusal of a chain. |
| `agent_chain_stopped` | `{agent, limit, own}` | With that notification. `own`: the limit is the owner's number, not the fixed stop. A line in Chat (D273). |
| `answer_new_conversation` | `{from, message_id, why, playbook?}` | An answer got a new conversation: `chat_not_continued`, `playbook_asked` or `not_a_chat`. A line in Chat ([threads](threads.md)). |

Each event is linked to the calling session.

## Honest limits

- **The receiving side is the brain's** ([routing](brain.md#routing)). The brain handler runs the delegation in the target's own session (its own charter, memory, settings and workspace), wraps the text as untrusted data from `agent:<sender>`, and queues exactly one reply (or failure) back to the sender, with the same depth and `reply_to` set; a reply is never replied to. A target turned `off` (or gone) after the delegation was queued fails its row `agent_off` (or `no_such_agent`) when the message is handled, and that failure is what goes back.
- **The depth guard rests on the row's depth.** The caller's depth is read from its `brain_messages` row; the receiving side copies the queued `payload.depth` and `from_agent` onto the row (`ensureBrainMessage`, `kernel/src/brain/messages.ts`), and a reply keeps the delegation's depth, so the chain does not restart at a Wright hop. A row written another way (`studio ask`, a trigger) is depth 0.
- **A crew member may delegate too** once its sessions run and its policy lists the tool. The depth check applies to it in the same way, against its own `limits.delegation_depth`.
- **Only a delegation's first reply goes back.** A member that asks a third agent and ends its turn has answered its sender with that turn. The third agent's answer continues the member's own chat, and what the member says then goes no further.
- **Waiting has no limit of its own for an answer.** A chat whose session waits for the owner's answer to a question keeps other agents' answers waiting too. They are readable in the chat meanwhile.
- **Recorded last words can be shorter than the reply.** After a stop, an answer comes from the session's output log, which cuts each text at 8,000 characters, as the answer is cut anyway.
- **Depth bounds a chain, not the total work.** Many delegations at the same depth are all allowed. Only the token limits (`limits.tokens_per_day`, and the shared weekly cap) bound total work.
- **The text is not checked beyond its length and the NUL.** It is stored as given and is never instructions to the kernel.
- **The workspace check is an exact string match** against the target's listed workspaces: a trailing slash or a sub-folder is refused. The target's settings reader has already refused a listed workspace that is relative, inside a macOS-protected folder, or the data dir.
