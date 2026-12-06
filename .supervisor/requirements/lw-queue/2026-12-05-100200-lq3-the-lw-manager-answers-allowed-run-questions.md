# lq3 — The LW Manager is woken by run events and answers only the question kinds the owner allows, citing its source

## Status: pending

**As the** owner,
**I want** the project's LW Manager to be woken when a run stops on a question, parks or finishes, and to answer the kinds of question I allowed for that project from text it can cite,
**so that** runs keep moving while I am away, and every answer given in my name is one I permitted, sourced, capped, shown and logged.

## Why
- A run's questions reach the owner two ways today: a held `AskUserQuestion` card (`ALWAYS_HELD_TOOLS`, `kernel/src/sessions/policy.ts:717-735`; D44), and a turn that ends on a question with no held call (live: session 235, `kernel/src/gui/paused-runs.ts` §Reply). Only the owner continues either (D47; `runReplyPrompt`, `kernel/src/automate/run-sessions.ts`).
- Loomwright exposes its asks as a machine-readable catalog: every engine ask has `header` = a gate code with fixed labels, authoritative in `scripts/lane-policy.sh catalog` (TSV `code, policy, labels, purpose`), mirrored in `docs/LANE_GATES.md`. Each code has a policy: `auto`, `allowed` or `human-only`; "A human-only code only names the gate: `decide` never answers it, whatever a policy says", and "a question whose `header` is not a catalog code is always human". In the active install, Loomwright 18.7.1 (`installed_plugins.json`; catalog re-run 2026-12-05, identical to 18.3.0), 31 of 37 codes are human-only (LP-CLARIFY, LP-APPROACH, AUT-LEFTOVER, SUP-OVERLAP, AUT-WAIVE, AUT-DISMISS among them); only AUT-RESUME, AUT-QUEUE, LP-SAVE, LP-SAVE-NOTE (auto) and AUT-SUMMARY, SUP-CHILDREN (allowed) are not.
- The Manager's reach may widen: if Loomwright reclassifies LP-CLARIFY, LP-APPROACH, AUT-LEFTOVER or SUP-OVERLAP to `allowed` (owner undecided), they become selectable with no Studio change, because the kinds are read from the active catalog. A repo whose Loomwright automation profile has `cleanup: auto` (lq7) gets no AUT-LEFTOVER ask at all, so that kind leaves the Manager's scope there.
- Triggers today are `once`, `cron` and `poll` (`TRIGGER_KINDS`, `kernel/src/triggers/store.ts:85`): nothing wakes a crew member on a run event, and a crew member must not loop or poll (invariant 2).
- Owner, 2026-12-05: the LW Manager's "responsibility is to keep tab on all the runs and questions and reply".

## Acceptance Criteria
- [ ] Wake: the kernel wakes the project's Manager (lq2 slot) with one message per run event: a run session stopped on a question (a pending `AskUserQuestion` card, or a turn ended with no held call while the run is not done), a run parked, a run finished. Each wake is deduped per event (one per card, one per ended session, one per park / finish) and survives a restart without a second wake. The Manager never loops or polls.
- [ ] Allowed kinds: per project, the owner sets a list of allowed kinds through an owner route (no tool or session writes it). A kind is a Loomwright catalog code read from the active install's catalog by exact path (D53 style, read-only), plus one Studio kind for a turn-ending question with no gate code (`run_stop_question`). No default list ships; unset or empty ⇒ the Manager answers nothing. A code the catalog marks `human-only` cannot be added (refused `human_only_code`; Loomwright's own invariant, invariant 4), and an unknown or removed code is ignored and shown as such.
- [ ] Answer cap: per project, an owner-set number of Manager answers per run. Unset ⇒ the Manager answers nothing (invariant 1). At the cap the question goes to the owner.
- [ ] Answering: the Manager answers through one kernel tool naming the question (card or ended session), the answer (for a card: exactly one of its offered labels, `(Recommended)` stripped, plus an optional note) and at least one citation (a file among the run's backlog item, its Launch Pad brief, or the Manager's own memory, and a quoted span). The kernel accepts it only when: the kind is allowed for this project; the card's labels are exactly the catalog row's and it is single-select and not batched with another question (the catalog's own rules); every quoted span is found verbatim in its cited file; the cap is not reached. Otherwise it is refused with the reason and the question stays the owner's.
- [ ] Confidence = citation: the Manager answers only from text it can cite; with nothing to cite it escalates (one `run_question_escalated {reason}` event and the owner's notice, as today). Nothing is guessed.
- [ ] An accepted answer (revised 2026-12-06 for 28o, PR #374, where a run's `AskUserQuestion` is held inline by `canUseTool` as one owner-question approval):
  - for a card, the answer decides that same approval `once`, with `answers` and `decided_by` naming the Manager, and the waiting session gets it inline, with no continuation queued;
  - for a turn-ending question, it continues the run through D47's `continue`, framed as "the project's Manager answered on the owner's behalf".
  
  Either way it appends one `run_question_answered {by: <agent>, kind, session, run_id, question, answer, citations}` event; the owner is notified with question, answer and source.
- [ ] Outward stays the owner's: the Manager never decides an approval of an outward or persistent call (push, PR, merge, charter change; anything that is not an `AskUserQuestion` of an allowed kind). Its answer never unblocks an outward step: the run's next outward call is held for the owner as always. The Manager's charter has no GitHub write.
- [ ] "Run next": the Manager may file a suggestion naming a queued run, shown to the owner; it never changes the order (lq1).
- [ ] Every Manager answer is listed with its run (question, answer, citations, time) for the owner to read later.

## Non-goals
- Answering any human-only code, or any card for an outward or persistent call, the owner's merge card (lq4) included.
- Any merge role: the PR Crew is dropped and merging is lq4's kernel step.
- The Manager starting, stopping or retiring runs, or reordering the queue.
- App UI for the settings and the answers list (lq5).

## Owner decisions
- 2026-12-05: The LW Manager answers clarifying questions, including held `AskUserQuestion` asks, ONLY of the question kinds the owner allows per project (owner-set list keyed on Loomwright's ask ids/kinds; no default list shipped). Anything that leads to an outward step (push, PR, merge, charter change) stays the owner's; a Manager answer never unblocks an outward step.
- 2026-12-05: Confidence = it answers only from text it can cite (backlog, brief, its memory); otherwise it escalates to the owner.
- 2026-12-05: Owner-set cap on answers per run. Every answer shown to the owner and logged.
- 2026-12-05: It does not loop or poll (invariant 2): kernel triggers wake it on run events (stopped on a question, parked, finished).
- 2026-12-05: It may propose "run next" but never reorders the queue.
- 2026-12-05: Question routing is set per project.
- 2026-12-05 ("Yes, update it"): only the LW Manager remains (questions + run events); the PR Crew is dropped. Whether Loomwright reclassifies LP-CLARIFY / LP-APPROACH / AUT-LEFTOVER / SUP-OVERLAP to `allowed` is undecided.

- 2026-12-06: "Approve D57", as revised for 28o's inline card. D57 is recorded in docs/DECISIONS.md.
- 2026-12-06 (open question 4): keep LP-CLARIFY, LP-APPROACH, AUT-LEFTOVER and SUP-OVERLAP human-only. If Loomwright reclassifies them, they become selectable with no Studio change.
- 2026-12-06 (open question 5): an unset cap or an empty list answers nothing.
- 2026-12-06: keep a citation for every answer, even when the Manager picks the recommended option. Asked because "most questions take the recommended option": the ones that did reached the owner only because runs passed `--no-auto-gates`, and Loomwright's own auto tier answers them otherwise.

## Findings while building (2026-12-06, Loomwright 18.10.0)
- The catalog has 38 codes, 32 of them human-only. BUDGET is new. The non-human-only codes are unchanged from 18.7.1.
- LP-SAVE-NOTE is `auto` but in Loomwright's `_LP_POLICY_EXEMPT` (`lane-policy.sh:229`): a policy never answers it, so it is refused like a human-only code. Five codes are selectable: AUT-RESUME, AUT-QUEUE, LP-SAVE, AUT-SUMMARY and SUP-CHILDREN.
- A park or finish wake reads the run file's mtime, so a run in Loomwright's branch mode wakes the Manager only on its questions and stops.

## Decision (approved 2026-12-06; recorded as D57 in docs/DECISIONS.md)
**D57, amending D47 and D44's "AskUserQuestion is held for the owner": the project's LW Manager may answer a run's question of a kind the owner allowed for that project.** Kinds are Loomwright catalog codes that a policy may answer, plus `run_stop_question`. The answer must cite text the kernel finds verbatim, and an owner-set cap per run applies. A card answer decides the held owner-question approval inline (28o); a turn-ending question continues through D47's `continue`. Every answer is shown and logged. The kernel wakes the Manager on run events. Never: an outward or persistent approval, a human-only code, an answer that unblocks an outward step. Does not supersede: D47 for every other card, D45's run policies.

## Assumptions
- New files in Touches: `kernel/src/automate/question-routing.ts`, `kernel/src/automate/run-events.ts`, `kernel/src/loomwright/project-settings.ts`, `kernel/src/store/migrations/032_project_question_settings.ts`, `kernel/test/automate-question-routing.test.ts`, `kernel/test/automate-run-events.test.ts`.
- A held `AskUserQuestion` card's payload carries the ask's `questions[].header` and labels (`{tool, input, cwd}` as the rail files it); the plan confirms on a live card.
- `lane-policy.sh catalog` is runnable read-only by exact install path: run 2026-12-05 from the 18.7.1 install against this checkout, it printed the 37-row TSV and changed nothing; the plan confirms it needs no repo state.
- Depends on Loomwright (index §"Depends on Loomwright"): none required to build; a reclassification of human-only codes only widens the selectable list.

## Risks
- Most of what Loomwright asks today is human-only, so the Manager's reach is small until Loomwright reclassifies a code; owner question in the index.
- A wrong but cited answer acts in the owner's name until read; the next outward step is still held.
- Question text is model output and may echo ticket text: data only, and the Manager's session can do nothing outward.

## Validation (must pass before merge)
1. **Static — kernel suite:** `cd kernel && npm test`, with tests: one wake per event across a restart; unset list or cap ⇒ nothing answered; a human-only code refused at set time and at answer time; label, batch and multi-select rules; a citation not found verbatim refused; an allowed answer queues one `continue` and the event; an outward card never decidable by the tool (scan plus test); "run next" never changes the order.
2. **Running system — an allowed answer:** on studio-sandbox with `AUT-SUMMARY` and `run_stop_question` allowed and a cap of 2, a run's ask of an allowed kind is answered by the Manager with a quoted source, shown and logged, and the run carries on; an `LP-CLARIFY` ask reaches the owner untouched.

## Depends on
2026-12-05-100100-lq2-the-loomwright-page-starts-and-resumes-runs.md

## Touches
kernel/src/automate/question-routing.ts
kernel/src/automate/run-events.ts
kernel/src/automate/run-sessions.ts
kernel/src/approvals/store.ts
kernel/src/gui/paused-runs.ts
kernel/src/loomwright/project-settings.ts
kernel/src/sessions/policy.ts
kernel/src/tools/server.ts
kernel/src/notifications/notifier.ts
kernel/src/store/migrations/032_project_question_settings.ts
kernel/src/store/migrations/index.ts
kernel/test/automate-question-routing.test.ts
kernel/test/automate-run-events.test.ts
app/src/api/contract.ts
docs/architecture/automate.md
docs/architecture/approvals.md
