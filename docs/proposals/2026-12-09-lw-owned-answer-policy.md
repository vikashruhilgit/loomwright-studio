# Proposal: one answering policy, owned by Loomwright (LW-D)

- **Status:** proposal for the owner to rule on. Nothing here is built, and `docs/DECISIONS.md` is unchanged until the owner decides.
- **Date:** 2026-12-09.
- **Asked by:** the owner, 2026-12-09, as fix item LW-D after watching run `automate-2026-12-09-005520`.
- **Would supersede:** parts of D65, and narrow D57 and D64 (see [What it supersedes](#what-it-supersedes)). D40 is not changed.
- **Read against:**
  - Studio `main` at `8642852e`;
  - Loomwright 18.11.9, the active install (`~/.claude/plugins/cache/atelier/loomwright/18.11.9`);
  - `gate-auto.sh` and `lane-policy.sh` on Loomwright's GitHub `main` (18.11.11). Neither file has changed there since 18.11.9: the last commits are 2026-11-09 and 2026-12-05.

Loomwright file paths below are relative to that install. Studio paths are relative to this repo.

## The question

A question that a Loomwright run asks the owner can be answered today by three things:

1. Loomwright's own `auto` tier, plus its `allowed` tier of owner-stamped policy answers;
2. Studio's LW Manager. That is D57's allowed list, and since D65 it can also be auto mode, which answers every question;
3. the owner.

The owner's direction of 2026-12-06 is that Studio is a UI for Loomwright: Studio sets no limits of its own on Loomwright, and the Manager only auto-answers. The 2026-12-08 direction (no third-party dependency: build it in Loomwright) points the same way.

The proposal has three parts:

- one answering policy, owned by Loomwright;
- Studio's auto-mode toggle only sets that Loomwright policy and shows its answers;
- the Manager keeps only questions that no Loomwright policy can own: a coordinator's ad-hoc question, and a judgment that spans runs.

## What answers what today

### Loomwright (18.11.9)

Every gate has a code, its labels, and one of three tiers. The one authoritative table is `scripts/lane-policy.sh catalog`, which `docs/LANE_GATES.md` mirrors.

| Tier | Who answers | How | Evidence |
|---|---|---|---|
| `auto` (4 codes: AUT-RESUME, AUT-QUEUE, LP-SAVE, LP-SAVE-NOTE) | `gate-auto.sh decide` | Applies the row's one `!` label without asking, unless a deterministic trigger fires. In order, the triggers are `off`, `not_auto`, `label`, `destructive` (delete, discard, merge or push), `severity` (MEDIUM or higher) and `high_risk` (`classify-risk.sh`). Every error fails toward asking. "Every trigger is a deterministic read — never a model's confidence." | `scripts/gate-auto.sh:1-31`; `docs/LANE_GATES.md:19-32` |
| `allowed` (AUT-SUMMARY, SUP-CHILDREN, plus `auto` codes not in `_LP_POLICY_EXEMPT`) | `lane-policy.sh decide` in a lane's relay | An exact lookup in a stamped project policy (`.agent/lane-policy.json`) or the wave policy the coordinator writes from the owner's own answers. A call is answered all or nothing. Otherwise it prints `human`. | `scripts/lane-policy.sh:1-60`, `:229-232`; `scripts/automate-lanes.d/relay.sh:113-124` |
| `human-only` (every other code: LP-CLARIFY, SUP-OVERLAP, AUT-WAIVE, AUT-DISMISS, AUT-LEFTOVER, LP-SCOPE, …) | the owner | "No policy ever answers it, whatever a policy file says." | `docs/LANE_GATES.md:7` |
| Any header that is no catalog code (a coordinator's ad-hoc question) | the owner | "A question whose `header` is not a catalog code is **always** human." | `docs/LANE_GATES.md:17` |

Each tier is recorded:

- An `auto` decision leaves an `auto-answered` or `auto-escalated` line in the run file's `## Progress`.
- `gate-auto.sh list` prints those lines at every park and at the run's end.
- `automate-next-step.sh:970` treats both prefixes as reserved, so a forged line is caught.

The off switch has three places:

- `auto_gates:` in the run file's `## Run Config`;
- `.supervisor/lane.json`;
- `.supervisor/config.json`.

All three are listed at `scripts/gate-auto.sh:17-20`.

### Studio (`main`, 8642852e)

| Mode | Answers | Checks | Evidence |
|---|---|---|---|
| D57, allowed kinds (auto mode off) | Only catalog codes that the owner ticked and that are policy-answerable, plus `run_stop_question` | The kind and the labels match the catalog. A verbatim citation from `.supervisor/requirements/`, `.supervisor/jobs/` or the Manager's memory. The cap. | `kernel/src/automate/question-routing.ts:404-412` (`kindRefusal`); `:565-600` (`answerRunQuestion`) |
| D64, lane questions | The same, through `answerLane` (`lane-answer` / `lane-scope-decide`) | The same | `question-routing.ts:676-700` |
| D65, auto mode on | **Every** question: human-only codes, policy-exempt codes, ad-hoc headers, and lane questions with no header (`lane_question`) | One single-select question, and an offered option. A `reason` when the answer abandons, deletes, dismisses or waives. A waive also needs a `post_merge_validation`, which becomes a `tasks` row. Wider citation roots (the whole checkout, lane checkouts, `<dataDir>/loomwright-state`, and `pr:` facts). Escalation needs a `ground`. | `question-routing.ts:26-32`, `:406` (the auto bypass in `kindRefusal`), `:502-512` (`extrasOf`), `:518-541` (follow-ups), `:279-282` (`autoCitationRoots`); `run-events.ts:98-107` (`autoStanding`) |

In both modes the approval cards stay the owner's. The Manager decides only owner-question cards, and in auto mode it may explain an approval card (`run-events.ts:185`).

The charter grants the three tools by name (`kernel/src/loomwright/project-crew.ts:212`). The toggle is in `app/src/screens/loomwright/ProjectSettings.tsx:178-212`.

### Where they overlap or conflict

1. **The Manager answers exactly what Loomwright's auto tier just declined.**
   - An `auto` gate reaches the ask path only when a trigger fired. D57's own rejection column says so: "an `auto` gate reaches the owner only when a Loomwright risk trigger fired".
   - The live settings for workspace 3 tick AUT-RESUME, AUT-QUEUE and LP-SAVE (`project_question_settings`, below). So D57 hands the Manager the risky cases of those codes, and only those.
   - D65 goes further. It would answer LP-SAVE-NOTE after a `severity` or `high_risk` escalation, which is the one case Loomwright's owner decision keeps from any policy (`LANE_GATES.md:34`).
2. **Two "human-only" lists disagree.**
   - Loomwright's catalog says no policy ever answers a human-only code.
   - D65 overrides that for Studio. The override isn't visible to Loomwright: it still records `auto-escalated` and believes the owner decided.
3. **Two audit trails.**
   - Loomwright's answers are `## Progress` lines in the run file.
   - Studio's are `run_question_answered` events and notifications.
   - Neither sees the other's. The owner reading `gate-auto.sh list` at a park doesn't see the Manager's answers.
4. **Two "allowed" mechanisms for the same codes.**
   - Loomwright's `allowed` tier is a deterministic lookup from an owner-stamped policy.
   - D57 lets an LLM answer the same codes with a citation.
   - In a lane, Loomwright's relay answers first when a policy exists, so the Manager's wake for that code only ever sees the questions the policy did not answer.
5. **The rules that keep an answer safe live in Studio only.** These are the reason words, waive-for-validation, and the risky and diversion grounds. A run started outside Studio, or under another host, gets none of them.

## Evidence from run automate-2026-12-09-005520

Read from `~/.loomwright-studio/studio.db` with `sqlite3 -readonly`, and from the run files under `/Users/vikashruhil/studio-work/loomwright` and `…-lanes/automate-2026-12-09-005520/L*`.

- **The live store is at migration 35.** `project_question_settings` has no `auto_mode` column, so D65 (migration 36, PR #403) is not yet deployed in the running Studio, and no answer anywhere has come from auto mode.
- **The saved settings** (workspace 3) are:
  - `allowed_kinds` = `run_stop_question, AUT-RESUME, AUT-QUEUE, AUT-SUMMARY, LP-SAVE, SUP-CHILDREN`;
  - `answer_cap` = 50.
- **Questions came in two ways**, and this section counts each source separately:
  - **Lane inbox:** 19 `lane_question_notified` records (events 98620 to 101195), read at about 16:10Z on 2026-12-09.
    - They cover 15 distinct lane questions (lane plus `tool_use_id`), because a resume re-records an open one: L1-ADOPT ×2, L3-NEXT ×3 and SUP-CHILDREN ×2 are each one question.
    - They got 15 `lane_answered`, all `by: owner`.
    - The run was still live. A further AUT-WAIVE on L3 (event 101198, 16:16Z, a new `tool_use_id`) and its owner answer (101199) came after that read, and they are not in the table below.
  - **Owner-question cards** in the coordinator's run sessions (`approvals`, `action` `Question: …`, sessions 341 to 397): 9 cards (ids 99 to 108, except 104, the grant card). Their headers are LP-SCOPE ×2, L1-ADOPT, L3-NEXT ×2, AUT-LANES ×2, SUP-CHILDREN and AUT-WAIVE. All 9 were decided `by: owner`. Several relay a lane question that is also in the inbox (L1-ADOPT, L3-NEXT, SUP-CHILDREN, AUT-WAIVE).
  - **The Manager:** 2 `run_question_escalated` (100893, 101126), and 0 `run_question_answered`.
- **These counts are not D65's.** D65 records "19 run questions (8 cards, 11 lane questions)" for this run, and it doesn't say how it counted. The figures above are read from the store, as the queries above describe. Neither count changes the reading below: most questions were either human-only codes or headers with no catalog code.

Each lane-inbox question by header:

| Header | Tier in Loomwright | n | What happened | Under D65 | Under this proposal |
|---|---|---|---|---|---|
| LP-SAVE-NOTE (L1, L2, L3) | `auto`, exempt | 3 | Loomwright's tier ran in the lane and **escalated**: `auto-escalated LP-SAVE-NOTE: severity` (L1 line 23, L2 line 24) and `: high_risk` (L3 line 24). The owner answered. | The Manager answers over Loomwright's trigger | Loomwright decides. The escalation stands unless Loomwright's own policy says otherwise. |
| LP-CLARIFY | human-only | 1 | The owner | The Manager answers | Loomwright's policy decides (option B), or the owner |
| SUP-OVERLAP | human-only | 1 | The owner (after ~5.5 h) | The Manager answers | Same as LP-CLARIFY |
| SUP-CHILDREN | `allowed` | 2 | The Manager escalated it (100893: "shell is not allowed to me" and nothing quotable). The owner answered. | The Manager answers | Loomwright's `allowed` policy, or option B's seat |
| AUT-WAIVE, AUT-DISMISS | human-only | 2 | The owner | The Manager answers, with a reason and post-merge validation | Loomwright, with the same rules moved into it |
| Ad-hoc: `L2 push`, L3-RESUME, L1-ADOPT ×2, L3-NEXT ×3, `L2 drain`, PUSH-GUARD, L1-MARKER | none ("always human") | 10 | The owner. Each asked how to recover a stalled lane. Four name a refused push in their own text: `L2 drain`, PUSH-GUARD and L1-MARKER (events 100779, 101152, 101195) name the finalize-publish guard. | The Manager answers | **The Manager keeps these** |
| (cards only) LP-SCOPE ×2, AUT-LANES ×2 | LP-SCOPE human-only; AUT-LANES none | 4 | The owner | The Manager answers | LP-SCOPE as LP-CLARIFY; AUT-LANES stays the Manager's |

Some ad-hoc questions are repeats (`L1-ADOPT` ×2, `L3-NEXT` ×3, `SUP-CHILDREN` ×2): the same question was re-recorded after a resume.

**LW-A to LW-C** are the run watcher's fix items, filed for Loomwright on 2026-12-09 alongside this one. They are not recorded in this repo yet:

- LW-A: resume a run the owner started without a click.
- LW-B: the fix-now re-drain push is denied by `finalize_publish_guard`.
- LW-C: a stale `state.md` after Supervisor completes, suspected (not shown) to be LW-B's cause.

They are named here only as the open work that could remove some ad-hoc questions. No cause is established for any of them here. `docs/evidence/catch-up-after-update-2026-12-09.md` likewise found nothing that links the lane-resume stalls to a cause.

Two readings follow:

- **The biggest share was neither tier's.** 10 of 19 lane-inbox records (and both AUT-LANES cards) had no catalog code. They were the coordinator's or driver's own recovery questions. Under any option they stay outside Loomwright's catalog until Loomwright catalogs them or removes what made it ask. That is why the Manager keeps ad-hoc questions in the proposal.
- **The Manager failed for reasons a move to Loomwright would not fix.**
  - It had no answer grant until card #104 (D65's evidence).
  - It could not read the brief (100893).
  - It could not deliver an answer, because `lane-answer` reads stdin and kernel policy refuses pipes (101126).

  These are plumbing faults, not policy ones, and PRs #402 and #404 address them.

## The proposed split

| Question | Owner of the answer | Studio's part |
|---|---|---|
| A catalog gate of any tier, in a run or a lane | **Loomwright**, by its one policy: `auto`, `allowed`, a widened "auto mode" (below), else the owner | Writes the owner's toggle into Loomwright's setting. Reads Loomwright's `auto-answered` and `auto-escalated` records and shows them as feed entries and notifications. Relays an escalated gate to the owner as today. |
| A coordinator's or driver's ad-hoc question (no catalog code) | **The Manager**, under D65's rules (citation, reason, waive-for-validation, ground) | Unchanged from D65 for this class only |
| A judgment across runs: which run next, an item to re-file, a repeated failure across runs, post-merge follow-ups | **The Manager** (`kernel_run_next_suggest`, follow-up tasks) | Unchanged |
| An approval card (push, PR, merge, settings, charter) | **The owner**, always (invariant 3) | Unchanged. The Manager may explain a card (`explain_approval`). |
| A turn-ending question (`run_stop_question`) | The Manager | Unchanged. It has no Loomwright gate code. |

The toggle:

- Studio's "Auto mode" becomes "Loomwright auto answers" for the project.
- On, it sets Loomwright's setting. Off, it clears it.
- The allowed-kinds list (D57) goes, because Loomwright's `allowed` tier already does that job deterministically. One option keeps it: see option C.

## What would move to Loomwright

Loomwright work, built in Loomwright and decided by its owner under its own invariants:

1. **One setting** (a name such as `answer_policy: auto|ask`) that widens the `auto` tier from today's four codes to an owner-chosen set. It needs a home Studio can write and a run session can't (see Risks).
2. **The safety rules D65 put in Studio, moved:**
   - a reason for abandon, delete, dismiss or waive;
   - waive only what can be validated only after the merge, with a recorded post-merge check;
   - escalation on risky answers or diversions.

   The existing `destructive`, `severity` and `high_risk` triggers already cover "risky" deterministically.
3. **If the owner wants human-only codes answered (D65's reach):**
   - an answer seat in Loomwright that may use a model;
   - its record format;
   - an amendment to Loomwright's "no policy ever answers human-only" rule.

   This is Loomwright's decision, not Studio's.
4. **A stable record contract** Studio can read to show answers: today's `auto-answered <code>: <label> — <reason>` Progress line, made a documented contract (and lane-safe).

## What Studio would delete

The following goes under option B. Option A deletes the same, but keeps the Manager on ad-hoc questions only.

- `question-routing.ts:406`, the auto bypass in `kindRefusal`. Auto mode no longer answers catalog codes.
- `question-routing.ts:577-581`, the auto branch for non-catalog headers. It is kept only for ad-hoc headers.
- In `laneQuestionKind` (`:676-685`), `LANE_NO_HEADER` stays for ad-hoc lane questions.
- `question-routing.ts:146-163` and `:175-199`, the allowed-kinds settings and `setQuestionSettings`'s kind checks, and `run-events.ts`'s allowed-kinds wake gating (D57 and D64's kind clause). Kept under option C.
- `autoCitationRoots` and `prFactsText` (`:279-292`) stay: the Manager still needs them for ad-hoc questions.
- `extrasOf`, `recordPostMergeFollowUp` and `openPostMergeFollowUps` (`:502-541`) stay for the Manager's ad-hoc answers, and are duplicated by Loomwright's own rules for gates.
- Migration 36's column stays, because migrations are append-only. It is read as the Loomwright toggle's last-written value, or left unused.
- The ProjectSettings toggle text (`ProjectSettings.tsx:178-240`) changes to describe Loomwright's setting. The allowed-kinds checklist goes.
- **New in Studio:**
  - a reader of Loomwright's `auto-answered` and `auto-escalated` lines (run file and lane run files), as feed entries and owner notifications;
  - the toggle writer.

## What it supersedes

- **D65:**
  - the switch's meaning ("the Manager answers every run question");
  - its override of Loomwright's human-only list;
  - its "what it answers when on" list.

  The reason, waive and ground rules move to Loomwright for gates and stay in Studio for ad-hoc questions.

  Kept unchanged: approval cards stay the owner's; truthful attribution (`client` on `approval_decided` and `lane_answered`, and `403 session_refused`); the cap (D64).
- **D57:** the allowed-kinds mode, under options A and B, because Loomwright's `allowed` tier replaces it. D57's citation, event and notification rules stay for the Manager's remaining classes.
- **D64:** a lane question with a catalog code no longer wakes the Manager. Ad-hoc lane questions still do. "Unset cap is no limit" stays.
- **D40:** not superseded. The merge stays Loomwright's single `--auto-merge` gate through the owner's opt-in. Loomwright's `destructive` trigger already asks on merge and push, and nothing here lets an answer merge. D40 matters only as a constraint, which is noted under Risks.

## What's still unknown about Loomwright's auto tier

Each of these is to be probed or asked before building, not assumed.

1. **Whether Loomwright will take a model seat at all.** Today every `auto` decision is deterministic by design ("never a model's confidence", `gate-auto.sh:10`, `LANE_GATES.md:21`), and human-only is a Loomwright invariant. Widening to D65's reach needs that rule reversed in Loomwright. If Loomwright says no, "Loomwright auto mode" can only add codes with a fixed `!` label, and human-only questions go back to the owner.
2. **Which codes, with which labels.** Each newly `auto` code needs one `!` label and a risk read. For AUT-WAIVE, AUT-DISMISS, SUP-OVERLAP and LP-CLARIFY, no single label is right every time. LP-CLARIFY is free text, which `auto` cannot answer at all.
3. **Where the setting lives.**
   - Today's off switch is read from the run file, `lane.json` and `config.json`.
   - All three are inside the checkout, where a run session can write them.
   - `lane-policy.sh:33` says the wave policy file is "not owner-authenticated".
   - Unknown: whether Loomwright accepts a launch flag (the kernel builds the prompt, as D63's authority argument) or a host-state path outside the checkout.
4. **Lanes.** The lane run files show `gate-auto.sh` running inside lanes (LP-SAVE-NOTE). It's unverified whether AUT-RESUME and AUT-QUEUE take the tier in a lane's own resume. It's also unverified whether lane questions flow through it before `relay.sh` defers to the owner.
5. **The record contract.**
   - `gate-auto.sh record` is "NOT concurrency-safe" (`gate-auto.sh:44-47`).
   - The Progress line is a reserved prefix, but not a documented cross-tool contract.
   - Studio would need it pinned: the memory note "read a contract, not its internals" applies.
6. **Ad-hoc headers.** In run 005520, 10 of 19 lane-inbox records and 2 of 9 cards had none. Loomwright's `check-gate-headers.sh` checks engine prose, not a coordinator model's improvised asks. Unknown: whether Loomwright will catalog these or remove what made the coordinator ask (LW-A to LW-C are candidates, not established causes).

## Risks

- **Invariant 3 (the safety kernel can't be edited by the brain).**
  - Today the toggle is an owner-only route that the API server refuses to a kernel session.
  - If the toggle becomes a file in the checkout (`.supervisor/config.json`, the run file's Run Config), any run session, or the Manager with Edit, could switch its own answering policy on.
  - The setting must be delivered so that no session can write it: a flag in the kernel-built launch prompt, or a host-state file outside the checkout that the kernel writes and sessions can't. Until Loomwright supports one of those, option B is not safe to ship.
- **The approval gate.**
  - Lanes run outside the kernel. A lane's ordinary `git push` and PR creation already go out without Studio's approval card (the owner-direction memory, 2026-12-06).
  - An answer that unblocks a lane can therefore lead straight to a push. This is true of D65 today, and it stays true under any option.
  - Loomwright's `destructive` trigger must stay on for anything that pushes, merges or deletes, and the widened policy must never remove it.
  - In-kernel runs keep the approval gate unchanged: an answer grants nothing.
- **Visibility.** Moving answers into Loomwright moves the record into run files. If Studio's reader lags, the owner loses the notifications D57 and D65 give today. The reader must ship with the switch-over, not after it.
- **Divergence while both exist.** During the change, a gate could be answered by Loomwright and also wake the Manager. Studio must stop waking the Manager for catalog codes in the same release that turns the Loomwright setting on.
- **Loomwright versions.** The tier's shape (codes, triggers, setting) changes across Loomwright versions. Studio must read the catalog from the active install by exact path, as it does now (`gate-catalog.ts`), and refuse the toggle when the installed Loomwright lacks the setting.

## Options

### A. Loomwright owns gates, deterministically only

- Loomwright adds a setting that widens the `auto` tier to more codes with `!` labels and its existing triggers. No model seat.
- Studio's toggle writes it, and Studio drops the allowed-kinds mode and the Manager's answers to catalog codes.
- The Manager keeps ad-hoc and cross-run questions.
- **For:** one owner per gate, no new trust in a model, and it fits Loomwright's design as it stands.
- **Against:** human-only codes (AUT-WAIVE, AUT-DISMISS, SUP-OVERLAP, LP-CLARIFY) go back to the owner, which undoes part of what the owner asked for on 2026-12-09 ("only risky or divertion should come to user").

### B. Loomwright owns gates, with its own auto-mode answer seat (recommended)

- Everything in A.
- Loomwright also adds an owner-switched answer seat that may answer human-only codes. It carries D65's rules: a citation, a reason for abandon, delete, dismiss and waive, waive-for-validation, and escalation on a deterministic trigger or a risky or diverting answer.
- The setting comes from the kernel-built launch, never a checkout file.
- Studio's toggle sets it. Studio shows Loomwright's records and keeps the Manager for ad-hoc and cross-run questions only.
- **For:**
  - It keeps D65's reach and puts the policy where the owner said it belongs.
  - One record, one list of human-only codes, one set of rules.
  - It works for runs started outside Studio.
- **Against:**
  - The most Loomwright work.
  - It needs Loomwright's own decision to allow a model seat (unknown 1).
  - Studio keeps D65 until Loomwright ships.

### C. Keep D65, and defer to Loomwright's tier

- No Loomwright change.
- Studio stops the Manager answering any gate that Loomwright's tier escalated on a deterministic trigger: it reads the `auto-escalated <code>: <trigger>` line before answering.
- Studio shows Loomwright's `auto-answered` lines next to its own.
- **For:** small; closes conflict 1 now.
- **Against:**
  - Three answerers remain, and so do two human-only lists and two sets of rules.
  - It doesn't follow the "Studio is a UI for Loomwright" direction.

### Recommendation

**B**, and C's one guard in the meantime if D65 is deployed before Loomwright ships B.

- B is the only option that keeps what the owner asked for on 2026-12-09 (everything but risky or diverting questions answered) while putting the policy in Loomwright, as the 2026-12-06 and 2026-12-08 directions ask.
- B is blocked on two Loomwright decisions:
  - a model seat (unknown 1);
  - a setting no session can write (the invariant 3 risk).
- If Loomwright refuses the model seat, fall back to A, and accept that human-only codes stay with the owner.
- D65 is merged but not yet live (the store is at migration 35), so ruling now costs no deployed behaviour.

## What the owner decides

1. A, B or C.
2. For B: whether Loomwright may answer human-only codes with a model seat. That is a Loomwright invariant change, to be decided in the Loomwright repo.
3. Whether D57's allowed-kinds checklist goes (A and B) or stays (C).
4. Whether Studio should deploy D65 as is before Loomwright ships, with or without C's guard.
