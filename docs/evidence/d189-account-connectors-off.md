# Evidence: account connectors no longer load, and lane builds are no longer overhead (D189)

Measured on the owner's Mac on 2026-12-24, on `@anthropic-ai/claude-agent-sdk` 0.3.284 (its bundled CLI is 2.1.284). Connectors are counted here and never named, and nothing one returned is recorded.

## 1. The problem, read from the transcripts

Read only: the CLI's own transcripts of the 141 `cli-login` run sessions from 2026-12-17T18:30Z to 2026-12-24 that still had one (of 143; sessions a wake started and ones the owner's run work started).

- The first model call of each of the newest 25 carried 255,738 to 256,078 prompt tokens.
- The newest coordinator wake's recorded prompt held 293 tool definitions, 859,804 characters: 224 from the account's connectors (633,574 characters, 74%), 38 from the kernel (85,529, 10%) and 31 CLI built-ins (140,115, 16%).
- None of the 141 made one call to a connector tool.
- Loomwright 19.1.0 declares no MCP server and names no connector tool in its commands, agents, skills or scripts. The project's checkout has one `.mcp.json`, in a subfolder for its own MySQL server, which `settingSources: []` never loaded.

## 2. The live probe: `main` against this change

A throwaway script (not committed) started one session through the built `SessionManager` with the `cli-login` provider, stopped it in the shutdown mode, and resumed it: once on `main` at `5523117f`, once on this change. Each had its own temporary data dir, a new empty git repository as its checkout, a clean environment, model `claude-sonnet-5-5` (the coordinators' model) and a policy that allows one read-only kernel tool. The prompt asked for one call of that tool. It never touched the running Studio, its data dir or a real checkout.

| | `main`, start | `main`, resume | this change, start | this change, resume |
|---|---|---|---|---|
| Prompt tokens of the first model call | 244,401 | 244,893 | **63,246** | **63,738** |
| Account connector servers connected | 7 (2 more need sign-in) | 7 (2 more need sign-in) | **0** | **0** |
| Account connector tools offered | 224 | 224 | **0** | **0** |
| Kernel tools offered | 51 | 51 | 51 | 51 |
| CLI built-ins offered | 26 | 27 | 23 | 24 |
| `ToolSearch` offered | no | no | no | no |
| `mcp__kernel__kernel_task_list` | allowed, answered | allowed, answered | allowed, answered | allowed, answered |

The first call is **181,155 tokens smaller** (74%). All of it was a cache write in all four legs, so on a cold cache it is counted use (D26), not only context. The three built-ins that go are `ListMcpResourcesTool`, `ReadMcpResourceTool` and `ReadMcpResourceDirTool`, which the CLI offers only when a server has resources; no run policy lists them. The Loomwright plugin loaded in all four legs.

Not covered live: a connector granted through `ToolPolicy.connectors`. Its tools are served by the same in-process `kernel` server (`toolsForConnectors`), which this probe shows still loads, and the unit tests cover the grant.

## 3. Overhead, old against new

The same built code ran `startReasonWindow` and the overhead check on two copies of `studio.db` taken at 17:46 local on 2026-12-24. `lane_usage` had 796 linked rows and no two named one `budget` row, so the duplicate case is covered by a unit test only.

| Local day | Counted tokens | Overhead, old | Overhead, new | Lane builds | Alert at 50%, old | Alert at 50%, new |
|---|---|---|---|---|---|---|
| 2026-12-21 | 12,554,409 | 10,545,871 (84.0%) | 3,388,935 (27.0%) | 9,014,267 | yes | no |
| 2026-12-22 | 57,009,245 | 53,882,300 (94.5%) | 5,465,360 (9.6%) | 50,559,576 | yes | no |
| 2026-12-23 | 39,162,998 | 39,159,329 (100.0%) | 7,336,414 (18.7%) | 31,822,915 | yes | no |
| 2026-12-24, to 17:46 | 23,902,358 | 23,053,867 (96.5%) | 4,420,069 (18.5%) | 19,363,999 | yes | no |

These are each day's figures as the copy held them. **Replayed row by row through each day**, the new count passes 50% once: on 2026-12-24 from 02:02:31Z to 02:12:28Z, just after the day reached the owner's 1.8M-token minimum, it was 62% (1,132,269 of 1,827,176). That is real overhead: the own use of four coordinator wakes and eight Manager checks, before most of the lanes' builds were recorded. The checks ran at 02:03Z that day, so the new code would have opened that day's alert too, at 62%, and an overhead alert stays until the owner dismisses it.

A pass of the new checks over the copy opened nothing, cleared nothing and left the four open overhead alerts (2026-12-21 to 2026-12-24) word for word as they were.
