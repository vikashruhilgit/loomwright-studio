# Evidence: Chat shows when Wright is working, and where an Ask or change reply lands

During phase 8 item 19a's Validation 2 walk, the owner could tell neither that Wright was working nor where Wright's answer to a card's Ask or change went. This change fixes both in Chat:

- **The title row.** It reads "working" whenever the agent has a session running, and that agent's pending approvals ride along as the meta: "working · 1 waiting on you". `titleChipFor` in `app/src/screens/chat/model.ts` builds it, beside `chipFor`. With no session running it reads "waiting on you · 1", as it did before. The same applies to a specialist's thread. `agentAvatarState` is unchanged, so the crew avatars and the Playbooks owner avatar keep their states.
- **The charter card's confirmation line.** After a send from Ask or change or from the workspace question, the line keeps its "Sent to Wright in “…”" sentence and adds "Go to the reply". The link goes to `#/chat?reply=<message_id>`, using the `message_id` from the `POST /ask` answer. Chat's thread loads earlier pages until that row is found, scrolls to it, and lights it briefly.
- **The line follows the Reply's row.** While the row is queued or running, the line says "Wright is working on it". A failed row reads "Failed: …" and a parked row "Paused: …", in the thread's own words, and both keep the link. Once the row is `replied`, the line reads "Wright answered · View", and View goes to `#/chat?answer=<id>`. If the row can't be found, because the thread is gone or the cursor runs out, the link becomes the plain sentence "Wright answers in “<thread title>”."
- **Where the sent Reply is kept.** It's stored per approval outside the component, so the line survives a re-render, a remount and a new version Wright drafts while answering that Reply.

The two-ring working mark itself is in StatusDot (`app/src/components/StatusDot/**`). The chat tests assert the working state only through `.status-dot[data-state="working"]`, which holds both before and after that change.

## Validation 1: unit tests and typecheck

Run on 2026-11-29 (macOS, Darwin 25.6.0) in the main checkout on the integrated branch `feature/chat-working-mark-and-reply-link` at `2ab2c4d9` (both subtasks merged onto `e3dd5ae`).

| Command | Result |
|---|---|
| `cd app && npm run typecheck` | exit 0 (`tsc -p tsconfig.json && tsc -p tsconfig.node.json`, no errors) |
| `cd app && npm test` | exit 0: 113 test files passed (113); 3504 tests passed (3504). Re-run after review iteration 1's fixes: 113 files, 3508 tests passed. After review iteration 2: 113 files, 3515 tests passed |

The per-file counts below were taken by the subtask workers on their own branches:

| Command | Result |
|---|---|
| `cd app && npx vitest run src/screens/chat/model.test.ts` | 9 passed (AC1, AC2, AC3, AC9 and AC11 for `titleChipFor` and `agentAvatarState`, plus the reveal route's parser) |
| `cd app && npx vitest run src/screens/chat/thread.test.tsx` | 70 passed (the original 57, plus 4 title-row tests for AC1–AC3 and AC9 and 9 charter-card reply-link tests for AC5, AC6, AC8 and AC10). After review iteration 1: 74 passed (4 more: AC8 with an events-only newest page, AC8 with no cursor and no newer message, and two focus tests for a reveal reached with focus on `<body>` and with focus elsewhere). After review iteration 2: 81 passed (7 more, each pinning a new guard, listed under Pin mutations) |

## Validation 2: end-to-end

Same tree as Validation 1. The Electron harness launches the built app, so the app was rebuilt first (`cd app && npm run build`, exit 0). A first run against the previous build timed out 4 of the `chat-charter-card.spec.ts` tests; after the rebuild all passed.

| Command | Result |
|---|---|
| `cd app && npx playwright test e2e/chat-charter-card.spec.ts e2e/components.primitives.spec.ts --workers=1` | exit 0: 12 passed (4 in `chat-charter-card.spec.ts`, including the new AC14 test, and 8 in `components.primitives.spec.ts`, unchanged — its `AC9: under reduced motion the working dot is static` runs against the two-ring mark) |

The AC14 test in `app/e2e/chat-charter-card.spec.ts` checks the following:

1. After Ask or change, the card shows "Go to the reply" with `href` `#/chat?reply=200`, where 200 is the `message_id` from the fixture's `POST /ask`.
2. With the thread scrolled away, so that the Reply's `data-message="200"` row is out of view, following the link scrolls the owner's bubble in that row into view and lights the row.
3. Once the fixture marks the row `replied` and sends `event_done`, the card shows "Wright answered · View", and View's `href` is `#/chat?answer=200`.

## Pin mutations

Each mutation was applied, the pinning file was run and failed, and the change was reverted. The unit rows stand as last run against the PR's final tree, after its review iteration 2 (Validation 1's re-run notes). The e2e row and its AC14 mutation were re-run on 2026-11-29 at base `782578bf` plus the follow-up branch `feature/four-review-follow-ups-from-runs-1-and-2`, which touches neither `Thread.tsx` nor `CharterAsk.tsx`: rebuilt, 4 passed; with the mutation, rebuilt, 1 failed with the result below; reverted, rebuilt, passed again ([record](four-review-follow-ups-runs-1-and-2.md#finding-5-key-c71d159f-the-e2e-row-ran-before-the-final-reveal-effect-guard)).

| Pin | Mutation | Result |
|---|---|---|
| `model.test.ts`: running and pending reads working, with the meta "N waiting on you" (AC2) | in `titleChipFor`, the pending check moved before the `sessions_running` check | 3 failed |
| `model.test.ts`: pending only reads "waiting on you" with the meta "N" (AC3) | the meta dropped from the waiting branch | 2 failed |
| `model.test.ts`: `agentAvatarState` still returns `waiting` for running and pending (AC11) | `return "waiting";` → `return "working";` | 1 failed |
| `model.test.ts`: running with no approval reads "working" with no meta (AC1) | the idle chip returned when nothing is pending | 1 failed |
| `thread.test.tsx`: "Go to the reply" scrolls to the Reply row and lights it (AC5) | `message_id` dropped from the stored Reply, so the link has no target | 4 failed |
| `thread.test.tsx`: "Wright answered · View" only once the row is `replied` (AC6, AC10) | `failed` treated like `replied` | 1 failed |
| `thread.test.tsx`: "Go to the reply" loads earlier pages until the row is found (AC8) | Load earlier stopped after the first page | 2 failed |
| `thread.test.tsx`: an unfound row turns the link into "Wright answers in “<thread title>”" (AC8) | the link kept when the reveal reports the row unfound | 1 failed |
| `thread.test.tsx`: a specialist's title row reads working with the meta (AC9) | the chip built from `WRIGHT`'s roster entry instead of `entry` | 1 failed |
| `thread.test.tsx`: a 404 reply route arrived at with focus on `<body>` starts in the composer (AC8) | `if (focusLost()) focusComposer();` deleted from the reveal's 404 branch (`Thread.tsx`) | 1 failed |
| `thread.test.tsx`: a reply route the cursor cannot reach, arrived at with focus on `<body>`, starts in the composer (AC8) | `if (focusLost()) focusComposer();` deleted from the cursor-null unfound branch (`Thread.tsx`) | 1 failed |
| `thread.test.tsx`: focus moved to the composer stays there when Go to the reply is replaced by View (AC6) | `if (!focusLost()) return;` deleted from CharterAsk's line-focus effect | 1 failed |
| `thread.test.tsx`: a focused Go to the reply replaced by View moves focus to View (AC6) | the line's link lookup dropped (the `<p>` focused instead) | 1 failed |
| `thread.test.tsx`: a 500 thread read never marks the Reply unfound (AC8) | the `status !== 404` check dropped from the reveal's refused branch | 1 failed |
| `thread.test.tsx`: a send answered without a numeric `message_id` offers no Go to the reply (AC5) | `keepSent`'s `message_id` guard deleted | 1 failed |
| `thread.test.tsx`: leaving the reply route and following it again reveals again (AC5) | the `handledMessage` reset deleted from the off-route branch | 1 failed |
| `chat-charter-card.spec.ts`: AC14 | the answered line never rendered (app rebuilt with the mutation, then rebuilt again after the revert) | 1 failed: expected "Wright answered · View", received "Go to the reply" |

## Validation 3

Left for the owner's walk on the running system, after the merge: the packaged app, with the kernel running as the installed service. The owner records here:

- The title row reading "working · 1 waiting on you" while a Wright session runs with one approval pending, then "waiting on you · 1" once the session ends.
- On a held charter card: Ask or change, then "Go to the reply", which scrolls to the Reply and lights it, then Wright's answer, shown as "Wright answered · View".
- Screenshots of each step.
- The verdict line, written by the owner.
