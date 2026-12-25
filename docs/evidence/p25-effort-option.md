# Probe 25: the Agent SDK's `effort` option (D197)

**Question.** What does `effort` do to the request a kernel session sends: on a start, on a resume, for a level the model doesn't take, for a word that is no level, and when the environment sets one too?

**Run.** 2026-12-24, SDK 0.3.284 (the pinned one, with its bundled CLI), [`probes/p25-effort-option.mjs`](../../probes/p25-effort-option.mjs), under `env -i`, isolated like a kernel session (`settingSources: []`). The CLI talks to a stub Messages API on 127.0.0.1 with a fake key, and the probe reads `output_config.effort` in the request bodies: what is sent, at no cost. The Stop hook's `effort.level` agreed with the request in every case.

| Model | No option | low | medium | high | xhigh | max |
|---|---|---|---|---|---|---|
| `claude-fable-5-1` | high | low | medium | high | xhigh | max |
| `claude-opus-5-5` | **medium** | low | medium | high | xhigh | max |
| `claude-sonnet-5-5` | **medium** | low | not run | not run | xhigh | not run |
| `claude-opus-4-6` | high | low | medium | high | **high** | max |
| `claude-sonnet-5` | high | low | medium | high | xhigh | max |
| `claude-sonnet-4-6` | high | low | medium | high | **high** | max |
| `claude-sonnet-4-5` | none sent | none sent | not run | not run | none sent | not run |
| `claude-haiku-4-5-20251001` | none sent | none sent | none sent | none sent | none sent | none sent |
| `claude-unheard-of-9` (made up) | high | low | medium | high | xhigh | max |

| Case | Sent |
|---|---|
| `effort: 'turbo'` | the model's default; one line on stderr: `Unknown --effort value 'turbo' — ignoring it and using the default effort` |
| Start `low`, then resume with `high` | high |
| Start `low`, then resume with no option | the model's default, not low |
| `CLAUDE_CODE_EFFORT_LEVEL=max` inherited, option `low` | **max** |
| `CLAUDE_CODE_EFFORT_LEVEL=max` inherited, no option | max |
| `CLAUDE_EFFORT=max` inherited, no option | the model's default (this one is only what the CLI tells its tools) |

**Findings.**
- The option works on a start and on a resume. A resume does not remember the earlier level, so the kernel passes it each time.
- **A level the model doesn't take never fails a session, and nothing says so.** The CLI lowers it (xhigh to high) or leaves it out (Haiku 4.5, Sonnet 4.5).
- An inherited `CLAUDE_CODE_EFFORT_LEVEL` beats the option, so the kernel drops it from a launch for an agent with a level saved, sent or not.
- `CLAUDE_EFFORT`, which a session's own commands see, does not set the level of a CLI they start. So a session's level does not pass to Loomwright's lanes that way.

**Real turns.** With `--real` (the Mac's login, one-line prompts): Haiku with `high` ran and reported no level; Sonnet 5 with none reported high; a start with `low` reported low, and its resume with `high` reported high. The real API accepted each.

## The kernel, live

The built kernel on a throwaway data folder and the CLI login, 2026-12-24. Each crew member may run one command, `printenv CLAUDE_EFFORT`, and replies with what it printed.

| Crew member | Saved effort | Reply |
|---|---|---|
| Sonnet 5.5 | `low` | `low` |
| Sonnet 5.5 | `xhigh` | `xhigh` |
| Sonnet 5.5 | cleared with `studio agents set … effort none` | `medium` |
| Haiku 4.5 | `high` | `NONE` |
| Sonnet 5.5 | `turbo` | not created: `charter_invalid: effort: Invalid option: expected one of …` |

**Not checked.** A resume through the live kernel (the resume above is the SDK's own, and `kernel/test/sessions-effort.test.ts` covers the kernel's half), and how many tokens or seconds a level saves on real work.
