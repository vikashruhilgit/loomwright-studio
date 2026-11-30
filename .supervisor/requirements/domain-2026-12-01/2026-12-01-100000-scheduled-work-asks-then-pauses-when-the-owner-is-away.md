# Scheduled work asks, then pauses, when the owner has been away a long time

## Status: ready

> **Provenance:** promoted on 2026-12-01 from the manual gap-read draft `proposed/domain--scheduled-work-pauses-when-the-owner-is-away.md` (orca task task_369281ef321e), picked by Tony on the owner's behalf (orca task task_681071e73617). The competitor evidence is external and judgment-level (Grok Bot docs: "Grok Bot may ask whether to keep routines running after a long period away and pause them if there is no response", https://docs.grok.com/grok-bot/skills-routines-and-automations). No Studio user has been observed asking for this.

## Why

Studio runs on the owner's API key (D42), so every scheduled fire is real spend (invariant 9). Today nothing notices that the owner has been away: schedules keep firing until a budget or the cap stops them. The owner can already pause all new work (`POST /pause`, `docs/architecture/pause.md`, phase 5 item 05), but only by hand.

## Owner decision (binding, Tony on the owner's behalf, 2026-12-01)

- The away threshold is **owner-set and OFF by default**. With no setting, nothing changes.
- When it trips, the kernel **first asks the owner**, then, if the owner does not answer, **uses the existing Pause all**. There is no new pause mechanism: the same `pause_engaged` state, the same admission refusal, the same trigger handling, the same release.
- **Resuming stays the owner's action** (`POST /unpause`, `POST /resume`, the menu bar). Nothing unpauses automatically, not even the owner coming back.
- **The kernel owns the timer and the state** (invariant 2). No agent (Wright or a crew member), tool, playbook or handler can change the threshold, turn it on or off, or answer the ask.

Recorded as **D51** in `docs/DECISIONS.md` in this item's PR.

## What it is

1. **The setting.** One owner-set kernel setting, off by default: "away after N days" (whole days, ≥ 1) plus how long the ask waits for an answer before pausing (hours, ≥ 1). Both are the owner's policy (invariant 1): the kernel ships no on-value; the Settings control may show a suggested value the owner can change, but saving it is the owner's act. It is set from the app's Settings screen and the CLI, over an owner bearer route, and stored durably (survives a restart). No kernel tool exposes it; the rail and the tool policy keep every agent session off the route.
2. **Seen.** The kernel derives "last seen" from owner actions it already records (for example an owner `POST` from the app or CLI, an approval decision, a chat message, a pause or unpause). Background reads (`GET /status`, polling) do not count, and neither does the app merely being open or closed (D11). Nothing an agent session does counts.
3. **The ask.** When the setting is on and the owner has not been seen for the threshold, the kernel posts **one** notification through the existing notifier (deep link to where the owner answers), saying scheduled work will pause at a stated time unless the owner says to keep it running. Any owner action (rule 2) before then is the answer: the clock resets and nothing pauses. One ask per away period: no repeat notifications while the same period lasts.
4. **The pause.** If the wait ends with no owner action, the kernel engages the existing pause in one transaction: the same `pause_engaged` event (its payload says it came from the away setting, so the audit distinguishes it from the owner's own click), with every effect `pause.md` already documents (no trigger fires, no session starts or resumes, running sessions finish their turn, nothing is killed). It appends one audit event for the ask and one for the trip.
5. **Coming back.** The owner's return does not unpause. The app and `studio status` show that the pause came from the away setting and how to release it; releasing is the owner's existing unpause/resume.
6. **Durability.** The timer is the kernel's, read from durable state on every tick: a restart, `kill -9` or launchd KeepAlive never loses an ask, fires a second ask for the same period, or skips a due pause.

## Acceptance criteria

- [ ] AC1. With the setting absent (a fresh data dir, and an upgraded one), no ask and no pause ever happens, whatever the time since the owner was last seen. Pinned by a test that advances the kernel clock past any threshold.
- [ ] AC2. The owner sets and clears the setting from Settings and from the CLI; both use one owner bearer route; the value survives a kernel restart; `GET /status` (or the settings read the app already uses) shows it. Invalid values (0, negative, non-integer) are refused `400` with a reason and nothing is stored.
- [ ] AC3. No agent can change or answer it: no kernel tool reads or writes the setting; a session's attempt through `studio` or a raw `curl` to the route is denied by the rail the way `studio approve|deny` is (`approval_decision_blocked`-style test); an agent's own activity (tool calls, sessions, delegations, notifications it sends) never resets "last seen". Pinned by tests.
- [ ] AC4. Seen is owner actions only: a test shows an owner `POST` (and an approval decision, and a chat message) resets the clock, and `GET /status` polling plus an agent session's activity does not.
- [ ] AC5. Trip and ask: with the threshold reached, exactly one notification is posted (through the existing notifier, with its at-most-once rule) and one audit event recorded; ticks during the wait post nothing more; an owner action during the wait cancels the pause and starts a new away period.
- [ ] AC6. Pause: when the wait ends with no owner action, the kernel appends the existing `pause_engaged` (payload marks the away origin) and nothing else new: the `pause.md` trigger, admission and running-session tests hold unchanged, and no code path calls `stopSession`, `stopAll` or `loop.stop()`. No new pause state, flag or table.
- [ ] AC7. No automatic resume: after an away pause, owner activity alone does not release it; only `POST /unpause` / `POST /resume` (and the app and CLI that call them) do, exactly as today.
- [ ] AC8. Durability: tests restart the kernel over the same data dir (a) during the wait (the ask is not re-sent and the pause still lands at the stated time) and (b) after the pause (still paused).
- [ ] AC9. App: Settings shows the control (off by default) with the two fields; the status/menu bar shows an away pause as a pause with its origin and the existing release; unit tests cover off, on, invalid input and the away-paused state. Nothing says or looks like "Claude Code".
- [ ] AC10. Docs: `docs/architecture/pause.md` gains an "Away" section (setting, seen, ask, trip, release, honest limits); `docs/DECISIONS.md` gains D51 recording the owner decision above (what, why, rejected: a kernel default threshold, an automatic resume on return, a new pause mechanism, agent-settable thresholds).
- [ ] AC11. `cd kernel && npm ci && npm test` and `npx tsc --noEmit` pass; `cd app && npm run typecheck` and the app unit suite pass.

## Owed live check (not run by this item)

A live check on the owner's install (set a short threshold, stay away, see the ask, then the pause, then release it) is owed; it opens the app and needs the owner present. Ship the code; record the live check as owed.

## Depends on
none

## Touches
kernel/src/console/pause.ts
kernel/src/console/index.ts
kernel/src/console/types.ts
kernel/src/kernel.ts
kernel/src/api/server.ts
kernel/src/cli/index.ts
kernel/src/notifications/
app/src/api/contract.ts
app/src/screens/settings/
app/src/screens/menubar/
docs/architecture/pause.md
docs/DECISIONS.md

## Owner amendment (binding, Tony on the owner's behalf, 2026-12-01, after LP-SAVE-NOTE) — supersedes the brief where they differ

"Seen" is strict (option B plus C's marker). This replaces the brief's "every owner POST marks seen" and its honest limit that an agent's `studio <verb>` POST counts as seen (AC3, AC10, risks row "An agent session whose Bash prefixes admit studio…"):
- Only owner acts the kernel can attribute mark `away-seen.json`: app requests (`x-studio-client` = the app, i.e. `api`), approval decisions on the owner route, owner chat messages, and pause / unpause / resume. No other route and no other CLI POST counts.
- The `studio` CLI sends a session marker header whenever it runs inside a kernel-started session (the kernel sets an env var in every session it starts; the CLI forwards it). The kernel NEVER counts a marked request as seen, even on the routes above: an agent's `studio pause` must not count.
- Why (Tony): a false "away" only costs the owner one question, because it asks first; a false "present" silently defeats the safeguard. Err strict.
- Pin with tests: (1) a marked session POST leaves `away-seen.json` unchanged (on each counting route, `POST /pause` included); (2) an agent-session CLI call (the CLI run with the session env set) leaves it unchanged; (3) an app request updates it.
- Record the choice and its cost in D51 and in the PR body: an owner who uses only the CLI is seen only through approval decisions, chat messages and pause/unpause/resume.
- Also in the PR body: the MEDIUM 1–3 fixes from the deferred list, and the add-only `kernel/src/sessions/policy.ts` condition (no grant widened; a test pins the new deny and the unchanged existing rail decisions).

<!-- loomwright:requirement-closeout -->
## Status: done_with_escalation
- **Completed:** 2026-11-30T22:14:11Z
- **Brief:** .supervisor/jobs/done/2026-12-01-away-ask-then-pause.md
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/341
- **Owed:** live check on the owner's install: set a short away threshold, stay away, see the kernel:away ask, then the away pause, then release it; also verify STUDIO_SESSION_ID reaches a live SDK session's Bash tool so the x-studio-session marker is sent (NEEDS VERIFICATION in docs/OPEN_QUESTIONS.md)
