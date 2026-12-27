# Probe 26: the Agent SDK's partial messages (D216, "Answers as they're written")

**Question.** What does `includePartialMessages` send while a model writes, and does it change what the model is asked?

**Run.** 2026-12-26, SDK 0.3.284 (the pinned one, with its bundled CLI), [`probes/p26-partial-messages.mjs`](../../probes/p26-partial-messages.mjs), under `env -i`. The CLI talked to a stub Messages API on 127.0.0.1 with a fake key and an empty config folder: no model, no account, no cost. The stub answered one turn with a tool call in the middle, a word every 40 ms.

| | Off | On |
|---|---|---|
| Calls to the model | 2 | 2, with the same model, limits, tool count, message count and thinking setting |
| Whole messages | text, tool call, text | the same three |
| Pieces | none | one `stream_event` for each word, as it was sent |
| Result | `There are three lanes open now.` | the same |

**What Studio builds on.**

- A piece of text is a `content_block_delta` with a `text_delta`. A tool's input comes as `input_json_delta`.
- Each block of text opens with a `content_block_start`. The words before the tool call and the answer after it are separate blocks, and the result is the last one, so a new block replaces what was shown.
- `parent_tool_use_id` is `null` on the session's own pieces. The SDK's types give a subagent's pieces their parent's id; no subagent ran here.

**Not measured:** how soon the first words of a real answer show. That needs real answers, which cost tokens.
