# Evidence: what a session's tool descriptions weigh, and loading them on demand (D248)

Measured on the owner's Mac on 2026-12-28, `@anthropic-ai/claude-agent-sdk` 0.3.284 (CLI 2.1.284). Sections 1 to 3 called no model and spent nothing; section 4 is the real-model test. The installed Studio and its database were only read: the runs used a private copy of the database and of the agents' settings, a stand-in for the model on this Mac, a made-up key, and a fixed made-up answer for every connection tool, so no connection was called.

## 1. How it was measured

A throwaway script (not committed) started each kind of session through the real `SessionManager`, the kernel's own MCP server and the real CLI, with the owner's settings and grants, and read the request the CLI sent. Sizes are characters of each tool's name, description and input schema as JSON.

**Checked against real sessions.** For a talk the script gives 91,772 characters. The transcripts of the real talks 1286 and 1290 record the same 91,772. Outside a talk the stand-in lists fewer CLI built-ins than a real session (49,688 characters against 67,048 in the real Manager wake 1283), so the "before" figures for typed, crew and Manager are on the low side.

**Characters to tokens.** Talks 1285 and 1286 ran the same day on the same model, before and after D232 gave talks their tools. The second carried 76,920 more characters of tools, 2,270 more of prompt, and 31,852 more tokens: about 2.5 characters a token on `claude-opus-5-5`.

## 2. Before and after, first call

| Session | | Built-in | Studio's own | Connections and email | All tools | Messages, with skill and helper lists |
|---|---|---|---|---|---|---|
| Typed | before | 49,688 (22) | 55,957 (41) | 55,878 (33) | 161,523 | 14,687 |
| | after | 6,983 (4) | 45,603 (33) | 4,059 (4) | 56,645 | 3,276 |
| Talk | before | 5,543 (3) | 30,351 (24) | 55,878 (33) | 91,772 | 1,433 |
| | after | 6,983 (4) | 30,351 (24) | 4,059 (4) | 41,393 | 3,276 |
| Crew `p8-22` | before | 49,688 (22) | 62,035 (46) | 19,964 (12) | 131,687 | 13,898 |
| | after | 8,412 (4) | 6,078 (5) | 19,964 (12) | 34,454 | 1,283 |
| Manager wake | before | 49,688 (22) | 55,957 (41) | 0 | 105,645 | 14,693 |
| | after | 5,543 (3) | 10,580 (10) | 0 | 16,123 | 1,437 |

Slack's 29 tools are 51,819 characters and the four email tools 4,059. The GitHub reads a real Manager wake also gets were not in this run, on either side.

**Real first calls today**, from the transcripts: talks 47,496 to 47,713 tokens; Manager wakes on `claude-sonnet-5-5` 66,562 to 69,155; typed messages to Wright about 66,400 on 2026-12-18 and 19, before Slack and email were ticked.

**The estimate left in D248.** Manager: probe p24 measured 50,189 tokens for the CLI's default list and 3,412 for a narrowed one on the same model, which is 46,800 of the 67,300, and the kernel tools that go are about 11,000 more. (The first estimates for a talk, about 28,000, and a typed message, about 89,000 to 34,000, were a little high: section 4 has the real figures.)

## 3. The search, end to end

The stand-in played a model that searches. Seen for a typed message and for a talk:

- `ToolSearch` for one Slack tool: the gate answered allow, `tool_search`, and the CLI returned that tool. The next call to it was allowed by its name (`tool_allowed`) and got the made-up answer.
- A search for `WebFetch` and `CronCreate`, which Wright may not use, found neither. The Studio tool named in the same search, which it may use, was found.
- The full descriptions sent stayed the same from the first call to the last. The found ones were added as deferred tools.
- With Slack taken away between two messages, the chat went on: the CLI took the old search results out of the history, and no search was listed.
- `claude-haiku-4-5` gets the search too.

## 4. The real model

On 2026-12-28 the owner allowed up to $4 on their API key for 12 short sessions. They cost **$1.62** (the CLI's own figure). Each ran once, one after another, on `claude-opus-5-5`, through the real message handler, `SessionManager`, gate and CLI. "Old" is `main` at `a24c24c5`, "new" is this change.

Nothing of the owner's was sent: a new, empty data folder, the default Wright settings, invented Slack people and messages, and Slack's own tool descriptions with the owner's user id replaced. The rehearsal's requests were searched for private text first. The key was read only by Studio's own API-key provider.

| Question | | First call, tokens | Seconds | Cost | Tools called |
|---|---|---|---|---|---|
| Talk: latest in the launch room on Slack | old | 44,484 | 5.24 | $0.249 (nothing cached) | search channels, read channel |
| | new | 25,521 | 6.82 | $0.165 (nothing cached) | **search**, search channels, read channel |
| Talk: did anyone say yes to moving the standup | old | 44,483 | 5.69 | $0.064 | search messages, search email |
| | new | 25,519 | 6.22 | $0.072 | **search**, search email, search messages |
| Talk: who is in the design team channel | old | 44,478 | 4.73 | $0.070 | search channels, list members |
| | new | 25,513 | 6.84 | $0.081 | **search**, search channels, list members |
| Talk: my tasks in Studio (needs no Slack) | old | 44,482 | 3.02 | $0.055 | list tasks |
| | new | 25,518 | 3.04 | $0.052 | list tasks |
| Typed: launch date in the Launch plan canvas | old | 80,336 | 6.57 | $0.445 (nothing cached) | search messages, read canvas |
| | new | 31,574 | 7.55 | $0.200 (nothing cached) | **search**, search messages, read canvas |
| Typed: what was decided about the standup | new | 31,575 | 7.89 | $0.084 | **search**, search email, search messages |
| Typed: post in the launch room | new | 31,576 | 7.29 | $0.086 | **search**, search channels, send message (held) |

- **Finding the tool:** 6 of 6 chats that needed Slack loaded the right tools with one search each. Two of the six questions, both about the standup, didn't mention Slack or a channel. The chat that needed no Slack did not search.
- **Time:** 1.6, 0.5, 2.1 and 1.0 seconds more in the four Slack questions asked of both; no difference in the other.
- **Cost:** a third to a half less with nothing cached. With the start cached, the two Slack talks cost 0.8 and 1.1 cents more and the other talk 0.3 cents less.
- **The gate:** every search was `tool_search`, every read was allowed by its exact name, and the post was held (`approval_required`).

Each request also carried one line with the test's own spending limit, in both versions.

## 5. Not proven

- More than one try of a question, other connections than Slack, and a long chat that needs a tool late.
- Crew members and Manager wakes on a real model after the change, so the Manager's figure stays an estimate.
