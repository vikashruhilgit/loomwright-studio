# Lane questions in Chat: the answer outside Studio, answering from Chat, and the Manager's lookups

Seen by the owner on 2026-12-10 during parallel `/automate` run `automate-2026-12-09-005520`, waves 2 and 3, on the installed app (the run's watch log, entries 19:14 and 21:34 IST, items 11, 12 and 16). Built in a session, not through `/automate`. Each item got a failing test first.

## 11. An answer given outside Studio was logged as "denied"

**Seen.** Chat with LW Manager read "Approval 114 denied: Lane L5 asks: LP-SAVE-NOTE", and the same for 115 and 116. All three were answered "Save and exit" with Loomwright's `lane-answer` CLI. `studio.db` has, for each, one `approval_decided` event `{decision: "deny", by: "kernel", withdrawn_question: "lane_question_gone"}`.

**Root cause.** The kernel's lane-inbox pass (`notifyLaneQuestions`, `kernel/src/loomwright/lane-view.ts`) withdraws a pending lane-question card once its question leaves Loomwright's pending list. It handled every such card the same way: "gone", recorded as a kernel denial. It never looked at why the question left. Loomwright records the reason in the lane's inbox, `answers/<tool_use_id>.json`. Its documented contract (`docs/result-schemas/automate-run/parallel-lanes.md`, "Lane inbox answer file") gives `answers` keyed by question text, `note`, `source` (`human` or `policy`) and `via`.

**Checked live (2026-12-10, Loomwright 18.13.1).** The contract above was confirmed against the real files, not only the docs. Every answer file in this run's lanes (two each under L4, L5 and L6, in `<checkout>-lanes/automate-2026-12-09-005520/L*/.supervisor/inbox/answers/`) has exactly the keys `answers`, `at`, `note`, `source` and `via`. Each has `source: "human"` and `via: "claude-code"` (answered with `lane-answer` from a Claude Code session), and `answers` keyed by the question's full text. `readLaneAnswer` reads only those keys, so a file with an unknown `source` still reads, as "answered outside Studio".

**Fix.** Before withdrawing a gone card, the pass reads that file (`readLaneAnswer`, `kernel/src/loomwright/lanes.ts`, which reads one file, never throws, and refuses anything that isn't a non-empty map of labels). If the file is there, `closeAnsweredLaneCard` (`kernel/src/approvals/replace.ts`) closes the card with `withdrawn_question: "lane_question_answered"`, `answered_elsewhere` (label, source, via, and who answered it in Studio, if Studio sent it), and the answers and note the lane got. The label and note are kept to 2,000 characters, and `source` and `via` to 200. The row stays `denied` by the kernel, because Studio approved nothing and sent nothing, so no grant or message path changes. Only a card with no answer file is still `lane_question_gone`.

Chat's thread line, the Approvals card and the budget audit now say one of:

- "Approval 114 answered outside Studio: Save and exit (Lane L5 asks: LP-SAVE-NOTE)"
- "answered by Loomwright's policy: …" (`source: "policy"`)
- "answered in Studio by owner: …" (the Lanes tab or the Manager answered, not the card)

**Tests.** `kernel/test/lane-answered-outside.test.ts` (the CLI, policy and Studio cases, the gone case, and the file reader's refusals); `app/src/screens/approvals/QuestionCard.test.tsx` (the card's wording).

## 12. Chat couldn't answer a lane question

**Seen.** Card 117, "Lane L6 asks: SUP-OVERLAP" (proceed-anyway / revise-scope / abort). In Chat, Always said "Always needs an approval from a playbook session", and Allow once said "invalid_approval: approve it with answers".

**Root cause.** Chat's `ApprovalCard` (`app/src/screens/chat/cards.tsx`) drew every pending approval with EventCard's generic Allow once / Always / Deny. Allow once posted `{decision: "once"}` with no answers, which the kernel refuses for a question (`kernel/src/approvals/store.ts`, `invalid_approval`). The Approvals screen already has a question branch (`QuestionCard`, no Always, answers in the body). Chat never got one.

**Fix.** A question approval in Chat (a lane question, or a run's own `AskUserQuestion`) now renders the Approvals screen's `QuestionCard`: its options, an optional note, **Submit** and Decline. Submit posts the same request as the Approvals card's Answer: `POST /approvals/:id/approve` with `decision: "once"`, `answers` and `notes`. There is no Always button, and ⇧A sends nothing. Submit with no pick sends nothing and says "Pick an answer for every question first."

**Tests.** `app/src/screens/chat/questionCard.test.tsx`; the e2e below.

| | Light | Dark |
|---|---|---|
| Chat with LW Manager: card 117, and 114 to 116 answered outside Studio | `chat-lane-question/chat-lane-question-light.png` | `chat-lane-question/chat-lane-question-dark.png` |

`app/e2e/chat-lane-question.spec.ts` runs the built app against the fixture kernel, writes these (`CHAT_SHOTS=<dir>`), and checks that Submit posts the picked option and the note. The thread lines in the shots are the kernel's own summaries, as `console/threads.ts` now writes them. The "not_found" under Workspace comes from the fixture kernel, which doesn't answer that read.

## 16. The auto-mode Manager gave up after one refused search

**Seen.** Card 121 (L6, SUP-CHILDREN) woke Manager session 439. Its only lookup was `Bash grep -rl a455c91a39f84b4c0 …`, denied `bash_prefix_not_allowed`, because the `lw-manager` charter has `allowedBashPrefixes: []`. It then escalated "not something I could check against a file". It never tried Grep, which its charter grants, though the evidence was in `L6/.supervisor/logs/*.jsonl`.

**Root cause.** The Manager's wake message (`kernel/src/automate/run-events.ts`) said what to answer and what to cite. It never said which tools the Manager holds, that it has no shell, where a lane's evidence lives, or that a refusal means "try another tool", not "escalate".

**Fix.** Every question wake (a run's card, a stopped run, a lane question) now ends with `lookupGuide`:

- The tools for looking, **read from the crew member's own settings** (`readAgentSettings`), never from a fixed list. With no Bash prefixes it says "You have no shell: … a Bash call (grep, cat, ls, find) is refused. Search with Grep …, list with Glob, read with Read", naming only the tools granted. With prefixes, it names them.
- Where the evidence is, by absolute path. For a lane: the parent run file, the lane's own run file, the lane's `.supervisor/logs/*.jsonl`, its `state.md`, the inbox question file and the answers folder, the lane checkout, and Loomwright's state under the Studio data dir. For a run: its run file, logs, state, briefs and requirements.
- "If the kernel refuses a tool call, that is not a dead end: retry the same lookup with a tool listed above before you escalate."

The charter is not widened (D22). The wake only describes what the owner already granted.

**Tests.** `kernel/test/manager-wake-lookup.test.ts`: the live charter's tools, the lane paths, the retry rule, a charter with Bash prefixes and no Grep (the guide follows it), and a run card's wake.
