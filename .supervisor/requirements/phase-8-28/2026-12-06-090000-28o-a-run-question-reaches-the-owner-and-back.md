# 28o — A run's question reaches the owner, and the owner's answer reaches the run

**As the** owner,
**I want** a Loomwright question raised inside a kernel-started session (`AUT-QUEUE`, `LP-SAVE`, `AUT-WAIVE`, …) to reach me in Approvals, and my chosen answer to go back to that session,
**so that** a run started from Studio carries on past a gate instead of stopping because it believes it cannot ask.

## Why
2026-12-06, cockpit test run (Loomwright screen → `automate`, studio-sandbox, args `--folder .supervisor/requirements/cockpit-test --limit 1 --inline-phases --no-auto-gates`). Session 309, cockpit action run 3, Loomwright 18.8.0. The run built its Queue and created its run file `20261206-021400`. `queue-confirm folder 2 1` printed `ask`, and the model said "This session has no ask tool". It tried `mcp__kernel__kernel_approval_request` (denied `tool_not_allowed`, correctly), recorded "AUT-QUEUE not asked", and ended. No approval was ever created for the question.
- Cause: the Agent SDK exposes the `AskUserQuestion` tool to a session only when the host supplies a `canUseTool` callback. The kernel supplies only a `PreToolUse` hook, so no kernel session has ever had the tool. D44 put `AskUserQuestion` in `ALWAYS_HELD_TOOLS` so a run's question would be held in Approvals, but a hold can only happen to a call, and the call could never be made. Probe p15 never exercised it, so this went unseen.
- Second cause, for the answer's way back: a decision on a held call continues the session only for a playbook-launched run (`runLaunchOf` reads the `automate-run` work steps). A cockpit run is not one, so a deny-then-continue design would send the answer to Wright's chat, not to the run.
- Defect evidence: observed and probed.
  - Observed: session 309's output (seq 89 "This session has no ask tool", seq 93–96 the denied approval request and the stop); approvals table has no `AskUserQuestion` row ever.
  - Probe 1 (zero cost, aborted at the init message, Agent SDK 0.3.284, the kernel's options shape): hook only → 28 tools, `AskUserQuestion` absent; hook + `canUseTool` → 31 tools, `AskUserQuestion` present.
  - Probe 2 (Haiku, one question): with `canUseTool` present, the SDK calls it for `AskUserQuestion` whether the hook answered `allow` or nothing; returning `{behavior: "allow", updatedInput: {...input, answers: {<question>: <label>}}}` gives the model the tool result "Your questions have been answered: \"Pick a colour?\"=\"Blue\"", and it answered "Blue".

## Owner decisions
- 2026-12-06: "Yes, file and fix".

## Design
- The kernel gives a session `canUseTool` when its policy allows `AskUserQuestion` (the run policies do; no charter grants it). That makes the tool exist. Every other tool keeps the `PreToolUse` gate as it is; `canUseTool` lets through only a call the hook already allowed (by tool use id), and denies anything else `kernel_gate_error`.
- The hook still decides `AskUserQuestion` first (policy, never boundary, dry run, draft mode, unchanged). Where it would hold it, it now admits the call as an owner question (`owner_question`) instead of holding and denying it.
- `canUseTool` then holds the question as one pending approval (payload `{kind: "owner_question", tool: "AskUserQuestion", questions}`) and **waits** for the owner's decision. The session keeps its turn; no message, no continuation, no repeated call. That works the same for a cockpit run and a playbook run.
  - Approve with answers: every question needs one of its option labels (several, comma-joined, for a multi-select question), plus an optional note per question. The answers ride on the decision's `approval_decided` event and go back as the tool's `answers` (notes as `annotations`).
  - Deny: the tool call is denied with "the owner declined to answer"; the run treats it as a gate it cannot pass, as Loomwright already does.
  - Stop, Kill, the session ending for any reason, or a kernel restart while it waits: the pending card is withdrawn by the kernel (a deny, never an answer), so no stale question stays in Approvals.
- A question card's decision queues no message (the session already has it). `always` stays refused (`ALWAYS_HELD_TOOLS`), so no standing grant ever answers a question. Approving a question with no answers is refused `invalid_approval`.
- The app's Approvals card draws each question with its options; Answer stays disabled until every question has a choice; Decline denies.
- Mechanism only (invariant 1): the kernel never picks or proposes an answer. Who else may answer (Wright, a crew member) is a later decision, not this item.

## Acceptance criteria
- [ ] A session whose policy allows `AskUserQuestion` has the tool; one whose policy does not, does not (no `canUseTool`).
- [ ] A run's `AskUserQuestion` call creates exactly one pending approval with the questions and options, and the session waits.
- [ ] Approving it with valid answers returns them to the session as the tool's answers; the approval's event records them; no message is queued.
- [ ] Approving with no answers, an answer that is not an option label, or `always` is refused and writes nothing.
- [ ] Denying it denies the tool call with the decline text.
- [ ] Stopping or killing the session while it waits withdraws the card; a kernel start withdraws any pending question card left from before.
- [ ] `canUseTool` denies any non-question tool call the hook did not allow.
- [ ] The Approvals card lets the owner pick an option per question and sends the answers.

## Validation (must pass before merge)
1. `cd kernel && npm test` and `cd app && npm test`, typecheck both.
2. Running system: re-run the cockpit test (`automate` with `--no-auto-gates` on the cockpit-test folder). The `AUT-QUEUE` card appears in Approvals with Process / Stop; answering Process lets the run go on to Launch Pad for the first item.

## Not covered
- Run `20261206-021400` in studio-sandbox: left `running` by session 309; the re-run asks `AUT-RESUME` about it, or it is closed by hand first.
- Wright or a crew member answering a run's question (a later decision).
- `studio approve` on the CLI cannot answer a question card (it sends no answers, so it is refused); the app is the way to answer.

## Touches
kernel/src/sessions/owner-question.ts
kernel/src/sessions/manager.ts
kernel/src/sessions/policy.ts
kernel/src/approvals/store.ts
kernel/src/approvals/replace.ts
kernel/src/approvals/routes.ts
kernel/src/kernel.ts
kernel/test/
app/src/screens/approvals/
app/src/api/contract.ts
docs/DECISIONS.md
docs/OPEN_QUESTIONS.md
docs/architecture/automate.md

## Status: pending
