# D150 live check: a cockpit command run's card decisions continue that run

2026-12-18. This branch's kernel (`kernel/dist`) ran in-process on a scratch data dir with the owner's API key (read from the Keychain, never written) and the installed Loomwright 18.28.0. The project was a scratch `notes-app` repo whose `origin` is a local bare repo, in branch mode, so nothing left the Mac. The script drove the kernel API like the owner:

1. Set `product-owner` to `auto` on the scratch project.
2. Started it with one feature: pin one note to the top of the note list.
3. Answered each question card with its first options.
4. Allowed each held `plan-waves` and `right-size` step once.

Script: the session scratchpad's `live/d150-live.mjs`, not committed. Home paths below are shortened to `~`.

## Before the chain fix (commit f31e1a4b, one continuation per card)

The owner approved cards 2 (`plan-waves`) and 3 (`right-size`), both raised by run 1's session 1, a few seconds apart.

| Run | Started by | `approval_id` | Session | Status | Outcome |
|---|---|---|---|---|---|
| 1 | owner | none | 1 | done | "two checks are waiting for your approval in Studio, so I've stopped here" |
| 2 | owner | 2 | 2 | done | "The dependency and file check passed. The story is still waiting on the size check (approval 3)" |
| 3 | owner | 3 | none | **failed** | `session_not_started: not_resumable: session 1's SDK conversation is in use by another session` |

Both continuations resumed session 1 at once, so card 3's step never ran. That is why continuations now go by chain (commit 362baad1).

## After the chain fix (commit 362baad1)

The same flow and the same two cards:

| Run | Started by | `approval_id` | Session | Status | Outcome (start) |
|---|---|---|---|---|---|
| 1 | owner | none | 1 | done | "I've written the pin story, but two of its checks are waiting for your approval" |
| 2 | owner | 2 | 2 | done | "The pin story is finished and saved in this checkout, but I couldn't push it to the shared metadata branch" |

- `loomwright_action_relayed`: `{approval_id:2, run_id:1, decision:approved}`, `{approval_id:3, run_id:1, decision:approved}`
- `loomwright_action_continued`: `{approval_id:2, from_run:1, run_id:2}`, `{approval_id:3, from_run:1, run_id:2}`, so one run took up both cards
- `brain_messages`: none. No Wright chat turn was started for either decision. On main each decision starts a fresh Wright chat session with no Bash prefixes, as `kernel/test/d150-cockpit-card-decisions.test.ts` reproduces.
- Sessions: 1 and 2, both `wright`, both completed. Session 2 continued session 1.
- Tool decisions on the held helpers:

| Session | Command | Decision |
|---|---|---|
| 1 | `bash ~/.claude/plugins/cache/atelier/loomwright/18.28.0/scripts/automate-helpers.sh plan-waves .supervisor/requirements/2026-12-18-114106-pin-o…` | deny `approval_required` |
| 1 | `… automate-helpers.sh right-size .supervisor/requirements/2026-12-18-114106-pin-o…` | deny `approval_required` |
| 2 | `… plan-waves …` (same command) | **allow `approval_granted`** |
| 2 | `… right-size …` (same command) | **allow `approval_granted`** |

## Seen, not in scope

Run 2's own report says the cockpit `/product-owner` command policy refused its final `meta-publish` push (`bash_prefix_not_allowed`). That predates D150: D135 released `meta-publish` only for the Requirements tab's conversations. It is a separate follow-up.
