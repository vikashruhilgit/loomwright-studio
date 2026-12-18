# D148 live case: the AI routing writes on a scratch repo (2026-12-18)

**What ran.** `kernel/test/d148-ai-routing-live.test.ts`, opt-in, with `STUDIO_LIVE_LW` set to the loomwright#1243 checkout (`feat/routing-seat-lists`, head `e14ba412`, stacked on #1241; it reports itself as 18.28.0). It drives Studio's real kernel routes (`PUT /loomwright/workspaces/:id/ai-routing`, `POST …/ai-routing/grants`, the cockpit's held card and its settle) with the real runners, so the writes run Loomwright's own `setup-routing.sh` from that checkout. The target is a scratch git repo (`origin` named `vikashruhilgit/studio-sandbox`, never fetched).

**What it could not touch.** HOME was a scratch dir, so the user-scope `~/.claude/loomwright/egress.json` that a grant writes was scratch too. PATH was the system dirs only, so no routed AI tool was on it: Loomwright's provider check graded Grok `installed: no => not usable: installed` and sent no smoke prompt. No provider was called, no tokens were spent, and nothing outside the temp dir was written. The owner's `~/.loomwright-studio/`, `~/studio-work/` and real `~/.claude` were not touched.

**What it shows.**
1. **Save** of Claude-only cells, the can't-run setting and an unset lands. Each part is one start of Loomwright's own action (`routing.set-on-unavailable`, `routing.set-seats` with one packed list, `routing.unset-seats`), confirmed by a fresh `routing-status`. The config file is the one `setup-routing.sh` wrote.
2. **Allow** is a held approval card (202). Its text leads with what is sent where; "What it changes" is the grant's, not the generic sentence about GitHub. Declined, the run is `denied` and nothing ran.
3. **Allowed**, the real check runs and Loomwright refuses: a REFUSED line, exit 0. The run reads `done` (the script ran), but the fresh read shows no grant, and the tab shows "not allowed. Loomwright refused it: …" in Loomwright's own words. A refusal is never shown as a grant.
4. **Remove** runs at once (200), with no card and no check, and says Loomwright's words (here a no-op, since nothing was granted).

**Not covered live.** A grant that succeeds needs a provider the check grades usable, which means a smoke prompt to every installed routed CLI (about 14,523 tokens on Grok, measured 2026-12-18). That was not run without the owner's say-so. The fake-runner tests in `kernel/test/d147-ai-routing-write.test.ts` cover the granted path.

**Output** (temp paths shortened to `<tmp>`):

```text
read: install 18.28.0, writes {"save":true,"grants":true,"why":null}, routing_state no_config
save 1: 200 [["routing.set-on-unavailable","done","the script ran; it acts on no rows; it said: apply routing: applied (created <tmp>/studio-sandbox/.supervisor/config.json) verify: == providers routing == config: /private/var/folders/jh/sbkxjbkj7y959rkxq2m61rbw0000gn/T/stud…"],["routing.set-seats","done","the script ran; it acts on no rows; it said: apply routing: applied backup: <tmp>/studio-sandbox/.supervisor/config.json.backup.20261218-104917 verify: == providers routing == config: /private/var/folders/jh/sbkxjbkj7y959rkx…"]]
save 2: 200; fresh read: on_unavailable strict, set {"heal_voter":"claude:sonnet","refute":"claude:opus"}
.supervisor/config.json (written by setup-routing.sh): { "routing": { "on_unavailable": "strict", "seats": { "refute": "claude:opus", "heal_voter": "claude:sonnet" } } }
allow grok: 202, card #1 pending; its text:
  Allow Grok to receive this project's prompts (studio-sandbox).
  
  What is sent where: each step you route to Grok sends its prompt, which holds the plan, diff or review thread that step reads, to Grok through its command-line tool on this Mac. Steps you leave on Claude send Grok nothing.
  
  Before it saves, Loomwright checks each installed AI tool with one short fixed prompt (no repo content).
  
  Remove, on this project's AI routing tab, takes it back in one click.
  
  Project: studio-sandbox
  Action: Loomwright action routing.grant
  Args: apply --grant grok
  Effect: outward
  What it changes: It lets studio-sandbox's routed steps send to the provider named above, as said there; it pushes nothing to GitHub. Loomwright says it refuses claude, a bad provider name, a provider the check does not grade usable and a repo with no slug (one REFUSED line, exit 0, nothing written); the grant lets read seats send this repo's prompts to the provider; re-runs setup-providers.sh check when it names a non-Claude provider, which sends one fixed prompt (no repo content) to each installed provider CLI.
declined: run denied
allowed: run done; outcome: the script ran; it acts on no rows; it said: apply: REFUSED (provider_not_usable) — `setup-providers.sh check` reports 'grok' as: not usable: installed. Only a provider marked 'usable for read-only seats' or 'usable for write seats' can be routed to; nothing was written.; fresh read grants []
remove grok: 200 [["routing.revoke-grant","done","the script ran; it acts on no rows; it said: revoke grant: no-op — <tmp>/home/.claude/loomwright/egress.json does not exist, so nothing is granted; nothing was written."]]
```
