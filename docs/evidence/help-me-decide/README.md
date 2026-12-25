# "Help me decide", the button and the timed hold (D206): pictures

Taken 2026-12-25 in the built app against the e2e fixture kernel. The card's question is a real one (card 276); the
check's findings, times and tokens are made up. Lines that read "404 · not_found" or "Standing answers can't be read" are
routes the fixture does not serve, not faults of the page. Every picture has a `-light` and a `-dark` version.

| Picture | Shows |
|---|---|
| `wide-…` | Approvals at 1280 px |
| `narrow-…` | Approvals at 900 px, the window's narrowest |
| `…-1-before`, `…-2-before-no-advice` | before a press, with LW Manager's advice and without |
| `…-3-checking` | the check running: what it has read, its time, Stop |
| `…-4-agree`, `…-5-differ`, `…-6-nothing-settled` | the help: one main button, two equal choices, or none |
| `…-7-failed`, `…-8-out-of-date`, `…-10-over` | help that can't be used |
| `…-9-kept` | the card after "Keep it for me" |
| `wide-11-cannot-start` | the kernel refused to start a check |
| `chat-agree`, `lane-question-help-lanes`, `lane-question-help-queue` | the same help in crew chat, Lanes and Queue |
| `lane-question-help-setting` | how long LW Manager waits, per project |

The specs that draw them: `app/e2e/help-me-decide.spec.ts` and `app/e2e/loomwright-lane-question.spec.ts`. The first also
measures that nothing is wider than the card and no button's words are cut.
