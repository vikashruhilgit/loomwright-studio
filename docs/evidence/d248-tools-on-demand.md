# Evidence: what a session's tool descriptions weigh, and loading them on demand (D248)

Measured on the owner's Mac on 2026-12-28, `@anthropic-ai/claude-agent-sdk` 0.3.284 (CLI 2.1.284). No model was called and nothing was spent. The installed Studio and its database were only read: the runs used a private copy of the database and of the agents' settings, a stand-in for the model on this Mac, a made-up key, and a fixed made-up answer for every connection tool, so no connection was called.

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

**The estimates in D248.** Talk: the net 48,536 characters at 2.5 a token, off 47,500. Typed before: 66,400 plus the connections and email; after: the talk's figure plus the 15,252 more characters of Studio's tools. Manager: probe p24 measured 50,189 tokens for the CLI's default list and 3,412 for a narrowed one on the same model, which is 46,800 of the 67,300, and the kernel tools that go are about 11,000 more. No new real session has been measured.

## 3. The search, end to end

The stand-in played a model that searches. Seen for a typed message and for a talk:

- `ToolSearch` for one Slack tool: the gate answered allow, `tool_search`, and the CLI returned that tool. The next call to it was allowed by its name (`tool_allowed`) and got the made-up answer.
- A search for `WebFetch` and `CronCreate`, which Wright may not use, found neither. The Studio tool named in the same search, which it may use, was found.
- The full descriptions sent stayed the same from the first call to the last. The found ones were added as deferred tools.
- With Slack taken away between two messages, the chat went on: the CLI took the old search results out of the history, and no search was listed.
- `claude-haiku-4-5` gets the search too.

## 4. Not proven

- That a real model searches when it should, and picks the right tool.
- The seconds the extra step adds to a talk.
- The real first-call tokens after the change.
