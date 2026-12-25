# Help me decide: design notes

**Status: approved by the owner on 2026-12-24, with all three recommended choices:** no main button when the check and LW Manager differ; the hold ends 15 minutes after the help or the last follow-up, and the owner can change that per project; Sonnet does the check. **Built:** part 1, the check itself (D199, `kernel/src/loomwright/card-check.ts`). Parts 2 and 3, the hold and the button (D206, [pictures](../../../evidence/help-me-decide/README.md)). The follow-up box and the live check are not done. Open [`help-me-decide.html`](../../mockups/help-me-decide.html) in a browser, or the owner's private copy: https://claude.ai/artifact/BbMykJatwK4fL7XoaLFzZr. A hash opens one view: `#<state>-<approvals|chat>-<wide|narrow>-<light|dark>`, with the states `before`, `checking`, `agree`, `unconfirmed`, `disagree`, `followup`, `failed`, `blocked`, `outdated` and `gone`.

The page itself holds the five-question review, the one-button reasoning, the three decided choices, the costs and the build plan in plain words. This file holds what a builder needs.

## Rules the build must keep

1. **It only advises.** The session has no tool that answers, merges, waives or writes. Its one writing tool records its result. The owner's click still goes through today's `POST` answer path.
2. **Who checks.** A fresh session the kernel starts, called "the check" on screen. It is not a crew member (invariant 9). It counts under Wright's limits, as requirement turns do, with a start reason of its own. It has no memory. Tools: Read, Glob and Grep inside the project's read scope, the kernel's GitHub pull request reads, and the recording tool.
3. **Independence.** It is not shown LW Manager's advice until its own pick is recorded. The kernel compares the two labels. Only then may the session write the one "where they differ" line, and it can't change its pick. It is still Claude reading the same files, and it can't run tests.
4. **Untrusted text.** Question text, pull request text and run files go in as marked data. The kernel checks that the pick is one of the card's own options. The one-click rules of D105 and D120 (`oneClickOf`) apply to the check's pick too.
5. **No solid ground, no pick.** If no fact that decides the answer could be confirmed, there is no recommendation and no button.
6. **Main button.** One main button when both agree. None when they differ (choice 1). With no earlier advice, the check's pick is the main button.
7. **Once per question.** The result is keyed by the card and its question text; twin cards (D78) share it. A second press while one runs joins it. "Check again" shows only after a failure or when out of date.
8. **Refusals.** Kill switch, pause, update hold (D93), restart, budget and session limit refuse at once, with the reason. Nothing is queued and no hold is placed. The kill switch and "Stop the check" end a running check. A check is stopped after 3 minutes. Studio learns a session's tokens only when its turn ends, so a stopped check shows "not measured", never 0 (the mockup's "22k tokens" on a failed check is not possible today).
9. **Out of date.** The question text changed, the card was decided or withdrawn, or the pull request's head moved in the readings Studio already takes. No new polling. The check's answer button goes away.
10. **Scope.** Question cards only, not push, merge or settings approvals.

## How the hold ends

Pressing the button places a timed help hold, separate from "Leave for me" (D90). `cardHold` honours both, so the Manager is neither offered the card nor able to answer it. A Manager answer already in flight when the button is pressed loses to the hold, or wins and shows the question as answered; it never does both.

| Ends when | Then |
|---|---|
| The card is answered or withdrawn | The hold goes with it |
| 15 minutes after the help, or the last follow-up, arrived (choice 2) | The card goes back to exactly what it was. If the Manager could answer it before, it may be offered again (D100). The owner gets one notification |
| The check fails or is stopped | The same 15 minutes, counted from then |
| "Let LW Manager answer now" | At once |
| "Keep it for me" | It becomes today's "Leave for me", with no end |

The end time is stored when the hold is placed (3 minutes for the check plus 15), so a `kill -9` can't leave a card held. The card always shows the end time and how long the lane has waited. When the Manager had already left the card to the owner, there is nobody to hold back, and the card says nobody else will answer it.

## Where it shows

| Place | What it needs |
|---|---|
| Approvals, crew chat, Lanes, Queue | Nothing of their own: all draw `CardAdvicePanel`. `H` presses the button in Approvals |
| Crew chat, follow-up | "Ask about this question" on the card goes to the check, resuming its session. The composer still messages LW Manager, in a session that can act and doesn't see the check |
| Menu bar panel | Nothing. It shows a count and already links to Approvals |

## Decisions this would change

None is replaced. D199 records part 1, and D206 the hold and the button.

| Decision | Change |
|---|---|
| D90 | A second hold beside the owner's, with an end time |
| D96 | The Manager's read scope and pull request reads also serve this session |
| D100 | A help hold that ends can offer the card to the Manager again |
| D160 | One more start reason |
| D169 | A second adviser, and "Use recommended" stops being the main button when the two differ |

## The five questions

The cards answered most recently, all with "Use recommended". Read from Studio's records, the run files and GitHub, without changing any.

| Card | What the owner needed | What a check finds |
|---|---|---|
| 324, waive a live test (PR 1295) | Whether it can run first; what waiving does | The advice said "Merge now". The run is in safe mode, so waiving only passes the pull request to the owner. Two more live tests were also not run. Of the three run later, one failed and showed a real gap |
| 331, overlap with PRs 1300 and 1301 | What "Revise scope" does | It stops the lane, no more. The lane waited from 17:12Z to 01:50Z, 8 h 38 min, then went ahead with the same scope (PR 1306). Whether proceeding would have been free of conflicts can't be proved |
| 356, publish with two tests not run (PR 1313) | Whether it can be undone | Publishing never merges, so the pick was fine. The advice also sent the note "1, 2", copied from its prompt's example, to a question with no findings |
| 276, three review findings (PR 1266) | Which are defects | The third is an approval. The first two rest on the reviewer's word |
| 288, two small findings (PR 1271) | Whether either matters to a user | Neither does; "Fix none" was right |

## What was measured

Read-only `claude -p` sessions on 2026-12-24, one per card, told the time to judge from and not told LW Manager's advice. Tokens are input, output and cache writes.

| Run | Model | Seconds | Tokens | ≈ at API rates |
|---|---|---|---|---|
| 276 | Sonnet 5.6 | 40 | 45,935 | $0.23 |
| 288 | Sonnet 5.6 | 39 | 33,209 | $0.18 |
| 324 | Sonnet 5.6 | 38 | 30,384 | $0.17 |
| 331 | Sonnet 5.6 | 43 | 55,384 | $0.28 |
| 331 | Haiku 5.5 | 45 | 53,032 | $0.01 |
| Follow-up on 331 | Sonnet 5.6 | 13 | 9,210 | not separable |
| Today's advice, mean of 12 | Haiku 4.5 | 38 | 63,700 | $0.12 |

Limits of these numbers:

- Later results were on disk and on GitHub. The sessions were told to ignore them; that can't be proved.
- They read GitHub through `gh`. The build uses the kernel's reads and its own prompt, so cost and time will move.
- Sonnet and Haiku were compared on one card.
- Studio's crew runs on Sonnet 5.5 (same list price as 5.6), so the build names `claude-sonnet-5-5` in full. Its first live checks, on a small made-up project, took 30 to 46 seconds and 8,937 to 13,392 tokens ([p24](../../../evidence/p24-only-listed-tools.md)). Real cards read more.
- Card 356 was checked, but only after it was settled, so it isn't in the table.
- The mockup's text is shortened from these results. The waiting, end and change times, the failed check's 22k tokens and the "question gone" answer are examples.

## Build plan

| Pull request | Holds | Done when |
|---|---|---|
| 1. The check (built) | Table, start and stop in the kernel, session, tool policy, refusals, once per question. The HTTP routes moved to part 2, so nothing can start a check without the hold | Tests show no writing tool, no Manager advice before the pick, one session for two presses, and each refusal |
| 2. The hold (built) | The start and stop routes, the timed hold, its end, the re-offer, the notification | Tests cover a restart in the middle and a Manager answer racing the press |
| 3. The card (built with part 2) | The button and states in `CardAdvicePanel`, with D192 loaders | The four places show the same help, light and dark, 1280px and 900px |
| 4. Follow-ups | The box and the resumed session. The out-of-date notice moved to part 3 | A moved head or changed question removes the check's button |
| 5. Live check | Real cards in the installed app | Cost and time recorded beside the table above |

The titles in the mockup are the plain ones a drafted Loomwright change would give. Until it lands, titles show codes as they do today.

## Screenshots

| State | Light | Dark |
|---|---|---|
| agree-approvals-wide | [light](agree-approvals-wide-light.png) | [dark](agree-approvals-wide-dark.png) |
| before-approvals-wide | [light](before-approvals-wide-light.png) | [dark](before-approvals-wide-dark.png) |
| blocked-approvals-wide | [light](blocked-approvals-wide-light.png) | [dark](blocked-approvals-wide-dark.png) |
| checking-chat-narrow | [light](checking-chat-narrow-light.png) | [dark](checking-chat-narrow-dark.png) |
| disagree-approvals-narrow | [light](disagree-approvals-narrow-light.png) | [dark](disagree-approvals-narrow-dark.png) |
| disagree-approvals-wide | [light](disagree-approvals-wide-light.png) | [dark](disagree-approvals-wide-dark.png) |
| failed-chat-wide | [light](failed-chat-wide-light.png) | [dark](failed-chat-wide-dark.png) |
| followup-chat-wide | [light](followup-chat-wide-light.png) | [dark](followup-chat-wide-dark.png) |
| gone-approvals-wide | [light](gone-approvals-wide-light.png) | [dark](gone-approvals-wide-dark.png) |
| outdated-approvals-narrow | [light](outdated-approvals-narrow-light.png) | [dark](outdated-approvals-narrow-dark.png) |
| unconfirmed-approvals-narrow | [light](unconfirmed-approvals-narrow-light.png) | [dark](unconfirmed-approvals-narrow-dark.png) |

All 80 combinations of state, place, width and theme were checked in Chrome: nothing runs past the card, all enabled text has a contrast of at least 4.5 to 1, and there are no script errors. The token block is the verbatim output of `node app/scripts/tokens.mjs`.
