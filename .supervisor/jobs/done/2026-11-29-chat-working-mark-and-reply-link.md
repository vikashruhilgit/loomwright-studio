# Supervisor Job: Chat shows when Wright is working (two-ring working mark) and where an Ask or change reply lands

## Environment
- **Project:** ~/orca/workspaces/loomwright-studio/starfish-clone
- **CLAUDE.md:** ✓ Found (fresh)
- **Git:** clean (0 files), branch: main
- **GitHub CLI:** ✓ Authenticated
- **Blockers:** 0 | **Warnings:** 0
- **Source requirement:** .supervisor/requirements/auth-switch/2026-11-12-121226-chat-shows-working-and-where-replies-land.md
- **Base commit:** e3dd5ae39be064e88f5b29f80dad9e653c5d1afa

## Feasibility

| # | Check | Verdict | Detail |
|---|-------|---------|--------|
| 1 | Tech Stack Compatibility | GO | React 19 + TypeScript + plain CSS in `app/`; inline SVG and CSS keyframes need nothing new. |
| 2 | Dependency Availability | GO | No new dependency. `POST /ask` already returns `message_id` (`app/src/api/contract.ts` `AskResponse`). |
| 3 | Architecture Fit | GO | StatusDot is the one shared status mark; the chip already lives in `chat/model.ts`; Thread.tsx already has a scroll-to-row pattern (`#/chat?playbook=<id>`). |
| 4 | Scope vs Supervisor Capability | CAUTION | About 15 files in two groups with no file overlap: split into 2 subtasks (`genuine-parallelism`). |
| 5 | Hard Blockers | GO | None. `app/e2e/components.primitives.spec.ts` (outside Touches) reads `animationName` on `.status-dot[data-state="working"]` itself; the design below keeps the animation on that element, so the spec needs no change. |

**Overall Verdict:** CAUTION

## Task
**Goal:** Replace the faint breathing `working` dot with the owner's "two rings sliding through" mark everywhere StatusDot is used, make the chat title row say "working" whenever the agent has a session running (even with approvals pending), and give the charter card's Ask or change confirmation a link to the owner's Reply and to Wright's answer.

**Problem Statement:**
The owner needs to see plainly that Wright is working and where Wright's answer to a card's Ask or change went, because during phase 8 item 19a's Validation 2 walk they could not tell either.
Currently, (1) `agentAvatarState` checks pending approvals before `sessions_running`, so the "with Wright" chip stays on "waiting on you" while Wright replies; (2) the working mark is an 8px dot breathing from scale 1 to 0.85, which reads as still, and with motion off it is a filled dot like "waiting on you"; (3) `CharterAsk.tsx` only prints the grey "Sent to Wright in “…”. Wright answers there; …" line, and the drafting thread sits screens above the pending cards.
Success looks like: the title row reads "working · N waiting on you" while a Wright session runs, the two rings slide through each other in every working StatusDot, and the card's line offers "Go to the reply", then "Wright answered · View" once the answer is in.

**The working mark (authoritative spec, copied from the source requirement — do not drift):**
- Inline SVG, 16×16, `viewBox="0 0 16 16"`, `shape-rendering: geometricPrecision` (set as the `shapeRendering="geometricPrecision"` attribute on the SVG in `StatusDot.tsx`), two circles, no fill. Ring B drawn first (underneath): `cx=8 cy=8 r=4.4`, stroke width 1.4. Ring A drawn on top: the same circle.
- One 2.4s cycle, infinite. Each ring runs two animations on the same cycle:
  - Slide, `cubic-bezier(.65,0,.35,1)`: Ring A `translateX(-2px)` → `translateX(2px)` at 50% → `translateX(-2px)` at 100%; Ring B the opposite (+2px → −2px → +2px). They are exactly on top of each other at 25% and 75%.
  - Swap, linear: Ring A is `--working` from 0% to 20%, blends to `--ink` by 30%, holds to 70%, blends back to `--working` by 80%, holds to 100%. Ring B is the inverse (`--ink`, then `--working` from 30% to 70%, then `--ink`).
- Motion off (`prefers-reduced-motion: reduce`): no animation; Ring A at `translateX(-1.6px)` in `--working`, Ring B at `translateX(1.6px)` in `--ink`.
- The other states keep their 8px dots, centred in the same 16px slot so the words line up. The tray glyph (`app/electron/tray-glyph.ts`) and Avatars are unchanged.
- Shown and NOT chosen (never drift back): the breathing dot, radial fading ticks, a hoop with a hanging thread, typing dots, a smooth spinner, the sewing-hoop and drawing-hoop animations, a stitched ring with a solid ring, two stitched rings, two orbiting rings.
- Words do not change: `idle`, `working`, `waiting on you`, `paused at cap`. No "thinking" or "busy".
- **How to build it (keeps every existing selector and the primitives e2e green without editing it):** the `.status-dot[data-state="working"]` element is the 16×16 SVG and it alone carries the animations. Register two custom properties with `@property` in `StatusDot.css`, both with `inherits: true` (the circles read them from the SVG; with `inherits: false` they would see only the initial value and never move): `@property --status-ring-x { syntax: '<length>'; inherits: true; initial-value: -2px; }` and `@property --status-ring-mix { syntax: '<percentage>'; inherits: true; initial-value: 100%; }` and animate them on the mark: `animation: <slide> 2.4s cubic-bezier(.65,0,.35,1) infinite, <swap> 2.4s linear infinite`. Ring A reads `transform: translateX(var(--status-ring-x))` and `stroke: color-mix(in srgb, var(--working) var(--status-ring-mix), var(--ink))`; Ring B reads `translateX(calc(-1 * var(--status-ring-x)))` and the inverse mix. The reduced-motion block sets `animation: none` on the mark and pins `--status-ring-x: -1.6px` and `--status-ring-mix: 100%`. The rings themselves carry no `animation`, so `"only working animates"` still finds exactly `.status-dot[data-state="working"]`.
- **The crossing blend is `color-mix()` of two `tokens.css` properties, and that is a sanctioned exception:** several stylesheets' own token-only tests ban `color-mix(` (e.g. `app/e2e/budget.spec.ts`, `app/src/screens/settings/contrast.test.ts`); none reads `StatusDot.css`, and the requirement asks for "a short blend at the crossing". The StatusDot README and the code comment state that a `color-mix` of `--working` and `--ink` still counts as "colour only from tokens". The AC12 source test (StatusDot.test.tsx sources block) keeps its hex and `rgb()`/`hsl()` ban and adds a check that every `color-mix(` in `StatusDot.css` mixes only `var(--…)` operands.
- The 2.4s cycle is written as a literal in `StatusDot.css` (no token is 2.4s; `--duration-pulse` stays for the spinners that use it). Colours come only from `tokens.css` custom properties (`--working`, `--ink`).

## Acceptance Criteria
- [ ] AC1: Given Wright has a session running and no approval pending, when the owner opens Wright's thread, then the "with Wright" title row shows the two sliding rings and the word "working".
- [ ] AC2: Given Wright has a session running and N approvals from Wright pending, when the title row renders, then it shows the two sliding rings, "working", and the meta "· N waiting on you" (StatusDot's `meta`); it never shows "waiting on you" alone while a Wright session runs.
- [ ] AC3: Given no Wright session is running and N approvals from Wright are pending, when the title row renders, then it shows "waiting on you" with the meta "· N", as today.
- [ ] AC4: Given the `working` StatusDot anywhere in the app, when it renders, then it is the two-ring SVG specified in ## Task: the rings slide through each other and back, swapping colours at each crossing, in a 2.4s cycle; it keeps the 6px gap to its word and does not change the line's height; the other states' marks sit centred in the same 16px slot; `data-state="working"` stays on the mark's `.status-dot` element.
- [ ] AC5: Given the owner sends from a card's Ask or change (or its workspace question), when the send succeeds, then the card's confirmation line keeps its "Sent to Wright in “…”" sentence and adds a link "Go to the reply" that scrolls the chat to the owner's Reply (the `data-message` row whose id is the `POST /ask` response's `message_id`) in the drafting thread and gives it a brief highlight; the link keeps working after the card re-renders (including after a new version replaces the card).
- [ ] AC6: Given Wright's answer to that Reply arrives (its row's status becomes `replied`), when the card re-renders, then the line shows "Wright answered · View", and View scrolls to the answer; until the answer arrives (status `queued` or `running`) the line says "Wright is working on it".
- [ ] AC7: Given `prefers-reduced-motion: reduce`, when the working mark renders, then the two rings are still and overlapped (accent ring left at −1.6px, ink ring right at +1.6px) and differ in shape from every other state; the Reply highlight is an opacity fade capped at `duration-instant`.
- [ ] AC8: Given the Reply's row is not in the loaded part of the thread, when the owner uses "Go to the reply", then the chat loads earlier pages until the row is found before scrolling; if the row cannot be found (the thread is gone or the cursor runs out), the link is replaced by the plain sentence "Wright answers in “<thread title>”".
- [ ] AC9: Given a specialist's thread (not Wright), when its title row renders, then AC1–AC3 apply to that agent's title row in the same way.
- [ ] AC10: Given the Reply's row is `failed` or `parked`, when the card re-renders, then the line says so in the thread's own words ("Failed: <detail>" / "Paused: …", as Thread.tsx renders that row), keeps the link to the Reply, and never says "Wright answered".
- [ ] AC11: Given the change is complete, when `agentAvatarState` is read, then it is byte-for-byte unchanged (the crew avatars and Playbooks owner avatar keep their states); the title row uses a new function `titleChipFor` beside `chipFor` in `app/src/screens/chat/model.ts`.
- [ ] AC12: Given the new CSS and TSX, when the StatusDot source test runs, then no hard-coded colour appears (`#rgb`/`rgb()`/`hsl()`); colour comes only from `tokens.css` custom properties, and nothing looks like Claude Code (invariant 7).
- [ ] AC14 (e2e, source Validation 2): Given `app/e2e/chat-charter-card.spec.ts`, when it runs, then it asserts that after Ask or change the card shows "Go to the reply", that following it scrolls the Reply row (`data-message` = the fixture's `POST /ask` `message_id`) into view, and that "Wright answered · View" appears once the fixture marks that row `replied`. (An unchanged spec does not satisfy this.)
- [ ] AC13 (Validation): Given the change is complete, when `cd app && npm run typecheck && npm test` and `cd app && npx playwright test e2e/chat-charter-card.spec.ts e2e/components.primitives.spec.ts --workers=1` run, then a committed evidence file `docs/evidence/chat-working-mark-and-reply-link.md` contains the commands and their pass counts, has a `## Validation 3` section left for the owner's running-system walk (packaged app, kernel as the installed service: title row "working · 1 waiting on you" then "waiting on you · 1"; Ask or change → "Go to the reply" → Wright's answer; screenshots and the line `Verdict: PASS for Validation 3`, written by the owner), and the PR body links to it.

## Touched-file invariants

> Grounded at base `e3dd5ae39be064e88f5b29f80dad9e653c5d1afa`. Every worker re-checks the entries for the files in its lanes before hand-back.

- **`app/src/components/StatusDot/StatusDot.tsx`** — keep: the word as the mark's accessible name under `hideLabel` (`role="img" aria-label={word}`) and `aria-hidden="true"` on the mark otherwise; `data-state={state}` on the `.status-dot` element (selectors in `List.test.tsx`, `team.spec.ts`, `frame.test.tsx`, `menubar.test.tsx` read it); the guess form (`status-guess`) with no mark; `STATUS_WORDS` unchanged. reuse: the existing `metaNode` for meta. pinned by: `StatusDot.test.tsx` `"%s shows its dot and the word %j"` (reads `.status-dot` `data-state` and `aria-hidden`) and `"renders every gallery state with its word visible or as an aria-label"`.
- **`app/src/components/StatusDot/StatusDot.css`** — keep: the header line `Colour comes only from tokens.css custom properties`; `.status` `gap: 6px`; every non-working state's rule (`border: 2px solid var(--idle)`, `background: var(--attention)`, the paused `::after` bar). Only the working mark animates; the reduced-motion block (`@media (prefers-reduced-motion: reduce)`) turns its animation off. pinned by: `StatusDot.test.tsx` `"only working animates"` (`expect(animated.map(([prelude]) => prelude)).toEqual(['.status-dot[data-state="working"]'])` — stays as is), `"the working dot is static under prefers-reduced-motion: reduce"` (stays; extend it to check the pinned `-1.6px` offset), `"each state's mark and colour follow the README table"` (its working lines `background:\s*var\(--working\)` and `animation:[^;]*var\(--duration-pulse\)` are updated to the two-ring rule: `2.4s`, both timing functions, `var(--working)` and `var(--ink)`; never deleted), and the AC12 source test (StatusDot.test.tsx sources block) `expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)` / `\b(?:rgba?|hsla?)\(` (stays as is).
- **`app/src/components/StatusDot/StatusDot.states.tsx`** — keep: every gallery state id (`kernel-states`, `outcomes`, `guess`, `dot-only`); its header comment `the working dot's breathing is CSS` is reworded to the rings. Read by `e2e/components.primitives.spec.ts` through `gallery-statusdot`.
- **`app/e2e/components.primitives.spec.ts`** (consumer, NOT modified — outside Touches) — must stay green unchanged: `"AC9: under reduced motion the working dot is static"` reads `getComputedStyle(el).animationName` on `.status-dot[data-state="working"]` and expects `not.toBe("none")` normally and `"none"` under `emulateMedia({ reducedMotion: "reduce" })`; hence the animation stays on the mark element itself.
- **`app/src/screens/chat/model.ts`** — keep: `agentAvatarState` unchanged (`export function agentAvatarState(agent: RosterEntry | undefined, approvals: readonly Approval[] | undefined): AvatarState`); its callers `CrewSection.tsx` and `PlaybooksScreen.tsx` keep it; `chipFor` stays. The new title-row function sits beside `chipFor`, keeps `"off"` → `failed` first, and counts only `status === "pending"` approvals whose `requesting_agent` is the agent. If a message route is added, mirror the playbook route's form (`PLAYBOOK_CARD_ROUTE`, `playbookFromHash`, `rehashIfCurrent`).
- **`app/src/screens/chat/Thread.tsx`** — keep: the row anchor `data-message={item.id}` and the row outcomes `{name} is working on it`, `Failed: `, `Paused: retries at`; the playbook-card scroll effect (`if (handledHash.current === hash) return;`) and its `atEnd.current = false` stand-aside; `loadEarlier`'s single-flight guard (`if (cursor === null || pagingNow.current) return;`). mirror: the title row's `<StatusDot state={chip.dot} label={chip.word} />` now also passes `meta`. pinned by: `thread.test.tsx` `"the title row shows the agent's state, and a pending approval reads waiting on you"` (stays green: no session running there).
- **`app/src/screens/chat/CharterAsk.tsx`** — keep: `Never a guessed thread (AC7)` (no drafting message, nothing sent); the outcome element `data-testid="charter-ask-outcome"` and its sentence prefix `Sent to Wright in “` (pinned by `CharterCard.test.tsx` `toContain("Sent to Wright in “Mason's charter”")`, a file this brief does not change); `postToDrafting`'s `write<AskResponse>` call (the `message_id` comes from its body); the Approvals screen's `linkToThread` use (`ApprovalsScreen.tsx` `<CharterAsk api={api} approval={a} linkToThread />`), where "Go to the reply" navigates to Chat rather than scrolling in place.
- **`app/src/screens/chat/chat.css`** — keep: the crew colour rules pinned by `app/src/shell/frame.test.tsx` (`const CHAT_CSS = readFileSync(` and its `colorToken` checks on `.chat-crew-*` selectors); every rule takes colour only from `var(--…)` tokens, the new highlight rule included; under `prefers-reduced-motion: reduce` the highlight is an opacity fade at `var(--duration-instant)` at most.
- **`app/src/screens/chat/thread.test.tsx`** — keep: its helpers `kit(`, `renderChat(`, `approval(`, `message(` (reuse them for the new chip and CharterAsk tests, never a second harness); the existing title-row test `"the title row shows the agent's state, and a pending approval reads waiting on you"` stays green unchanged.
- **`app/src/components/StatusDot/StatusDot.test.tsx`** — shares `StatusDot.css`'s and `StatusDot.tsx`'s invariants above; its `topLevelBlocks(css)` parser skips `@`-preludes, so `@property` and `@keyframes` blocks never count as animated rules.
- **`app/e2e/chat-charter-card.spec.ts`** — keep: the fixture's `"POST /ask": (req: FixtureRequest)` handler and the AC4 assertion `{ text: "From the card's Ask or change (approval 9): add comment replies", agent: "wright", continues: 4 }`.

## Pin mutations

| Pin | Mutation (one line, applied to the code the pin protects) |
|-----|-------------------------------------------------------------|
| `app/src/screens/chat/model.test.ts` — running + pending reads working with meta "N waiting on you" (AC2) | in `titleChipFor`, swap the order so the pending-approval check returns before the `sessions_running` check |
| `app/src/screens/chat/model.test.ts` — pending only reads "waiting on you" with meta "N" (AC3) | in `titleChipFor`, drop the meta from the waiting branch |
| `app/src/screens/chat/model.test.ts` — `agentAvatarState` still returns `waiting` for running + pending (AC11) | flip `return "waiting";` → `return "working";` in `app/src/screens/chat/model.ts` |
| `app/src/screens/chat/model.test.ts` — running with no approval reads "working" with no meta (AC1) | in `titleChipFor`, return the idle chip when no approval is pending |
| `app/src/components/StatusDot/StatusDot.test.tsx` — "each state's mark and colour follow the README table", rewritten working lines (2.4s, both timing functions, `var(--working)`, `var(--ink)`) (AC4) | flip `2.4s` → `1.6s` in `app/src/components/StatusDot/StatusDot.css` |
| `app/src/components/StatusDot/StatusDot.test.tsx` — `@property` rings inherit (AC4) | flip `inherits: true` → `inherits: false` in the `--status-ring-x` rule in `StatusDot.css` |
| `app/src/components/StatusDot/StatusDot.test.tsx` — every `color-mix(` in StatusDot.css mixes only `var(--…)` operands (AC12) | in `StatusDot.css`, replace `var(--ink)` in Ring A's `color-mix(` with `currentColor` |
| `app/src/components/StatusDot/StatusDot.test.tsx` — working renders an SVG with two circles and keeps `data-state="working"` (AC4) | remove the second `<circle` from the working branch of `StatusDot.tsx` |
| `app/src/components/StatusDot/StatusDot.test.tsx` — reduced-motion block stops the mark and pins the rings apart at ∓1.6px (AC7) | delete the `--status-ring-x: -1.6px` line inside `@media (prefers-reduced-motion: reduce)` in `StatusDot.css` |
| `app/src/screens/chat/thread.test.tsx` — "Go to the reply" scrolls to the Reply row and highlights it (AC5) | in `CharterAsk.tsx`, drop the `message_id` from the stored outcome so the link has no target |
| `app/src/screens/chat/thread.test.tsx` — "Wright answered · View" appears only once the row is `replied` (AC6, AC10) | in `CharterAsk.tsx`, treat `failed` like `replied` when choosing the line |
| `app/src/screens/chat/thread.test.tsx` — "Go to the reply" loads earlier pages until the Reply row is found (AC8) | in `Thread.tsx`, stop after the first `loadEarlier` page instead of continuing until found |
| `app/src/screens/chat/thread.test.tsx` — the row cannot be found: the link becomes "Wright answers in “<thread title>”" (AC8) | in `CharterAsk.tsx`, keep rendering the link when the reveal reports not found |
| `app/e2e/chat-charter-card.spec.ts` — "Go to the reply" scrolls to the Reply; "Wright answered · View" after the fixture replies (AC14) | in `CharterAsk.tsx`, never render the answered line |
| `app/src/screens/chat/thread.test.tsx` — a specialist's title row reads working with meta (AC9) | in `Thread.tsx`, build the chip from `WRIGHT`'s roster entry instead of `entry` |

## Subtask Structure

| # | Title | Acceptance Criteria Subset | Est. Files (modify/create) | Skills | Status |
|---|-------|---------------------------|---------------------------|--------|--------|
| 1 | Two-ring working mark in StatusDot and its design docs | AC4, AC7 (mark), AC12, AC13 (StatusDot commands) | 7 modify, 0 create | `frontend-ui`, `unit-testing` | LAUNCHABLE |
| 2 | Title-row chip and the Ask-or-change reply link | AC1, AC2, AC3, AC5, AC6, AC7 (highlight), AC8, AC9, AC10, AC11, AC13 (evidence file), AC14 | 6 modify, 2 create | `frontend-ui`, `unit-testing` | LAUNCHABLE |

### File Impact Map

| Group | Files to Modify (lines at base) | Files to Create | Confidence |
|-------|----------------|-----------------|------------|
| statusdot (subtask 1) | `app/src/components/StatusDot/StatusDot.tsx` (81), `app/src/components/StatusDot/StatusDot.css` (73), `app/src/components/StatusDot/StatusDot.states.tsx` (54), `app/src/components/StatusDot/StatusDot.test.tsx` (154), `docs/design/design-system/components/StatusDot/README.md`, `docs/design/design-system/components/StatusDot/preview.html`, `docs/design/brand-book.md` (102) | — | HIGH |
| chat (subtask 2) | `app/src/screens/chat/model.ts` (376), `app/src/screens/chat/Thread.tsx` (695), `app/src/screens/chat/CharterAsk.tsx` (404), `app/src/screens/chat/chat.css` (594), `app/src/screens/chat/thread.test.tsx` (1010), `app/e2e/chat-charter-card.spec.ts` (214) | `app/src/screens/chat/model.test.ts`, `docs/evidence/chat-working-mark-and-reply-link.md` | HIGH (model, CharterAsk), MEDIUM (Thread scroll/load-earlier wiring) |

**Module layout (homes for new responsibilities):**
- Two-ring SVG and its CSS → `StatusDot.tsx` (81) / `StatusDot.css` (73): the mark's single home.
- Title-row chip function `titleChipFor` (returns `{ dot, word, meta }`) → `app/src/screens/chat/model.ts` (376), beside `chipFor`; its unit tests → CREATE `app/src/screens/chat/model.test.ts`.
- Message route / parse helper (if the link uses a hash route) → `model.ts`, beside `playbookCardHash` / `playbookFromHash`.
- Scroll-to-Reply, load-earlier-until-found and the highlight trigger → `Thread.tsx` (695 — past the threshold; appended because Thread.tsx is the single owner of the scroll container, `loadEarlier` and the existing playbook-card scroll effect it mirrors; Touches allows no new chat module). Keep the addition to one effect plus one small helper.
- The Reply's sent state (message id, persisted per approval id so it survives a card re-render or a new version) and the confirmation line → `CharterAsk.tsx` (404).
- Reply highlight style (opacity fade capped at `duration-instant` under reduced motion) → `chat.css` (594 — appended: the chat screen's single stylesheet that already styles `.chat-message`).
- CharterAsk link / answered-line tests → `thread.test.tsx` (1010 — appended: the link scrolls the thread, so the test needs the rendered thread; Touches names this file and not `CharterCard.test.tsx`).

### Subtask Contracts

```yaml
# Subtask 1
provides:
  - {kind: "symbol", path: "app/src/components/StatusDot/StatusDot.tsx", name: "StatusDot"}
  - {kind: "symbol", path: "app/src/components/StatusDot/StatusDot.css", name: "--status-ring-x"}
  - {kind: "symbol", path: "app/src/components/StatusDot/StatusDot.css", name: "--status-ring-mix"}
  - {kind: "symbol", path: "app/src/components/StatusDot/StatusDot.tsx", name: "geometricPrecision"}
  - {kind: "file", path: "docs/design/design-system/components/StatusDot/README.md"}
requires: []
lanes:
  - "app/src/components/StatusDot/**"
  - "docs/design/design-system/components/StatusDot/**"
  - "docs/design/brand-book.md"
external_requires: []

# Subtask 2
provides:
  - {kind: "file", path: "app/src/screens/chat/model.test.ts"}
  - {kind: "symbol", path: "app/src/screens/chat/model.ts", name: "titleChipFor"}
  - {kind: "symbol", path: "app/src/screens/chat/CharterAsk.tsx", name: "Go to the reply"}
  - {kind: "symbol", path: "app/src/screens/chat/CharterAsk.tsx", name: "Wright answered"}
  - {kind: "file", path: "docs/evidence/chat-working-mark-and-reply-link.md"}
  - {kind: "symbol", path: "docs/evidence/chat-working-mark-and-reply-link.md", name: "Validation 3"}
requires: []
lanes:
  - "app/src/screens/chat/model.ts"
  - "app/src/screens/chat/model.test.ts"
  - "app/src/screens/chat/Thread.tsx"
  - "app/src/screens/chat/CharterAsk.tsx"
  - "app/src/screens/chat/chat.css"
  - "app/src/screens/chat/thread.test.tsx"
  - "app/e2e/chat-charter-card.spec.ts"
  - "docs/evidence/chat-working-mark-and-reply-link.md"
external_requires: []
```

## Parallelism Analysis

### Dependency Graph
```
Subtask 1 (independent)
Subtask 2 (independent)
```

### File Overlap Matrix

| Group A | Group B | Overlapping Files | Serialize? |
|---------|---------|-------------------|------------|
| Subtask 1 | Subtask 2 | none | NO |

Subtask 2's tests assert the working mark only through `.status-dot[data-state="working"]`, which holds before and after subtask 1, so neither needs the other's output.

### Batch Plan
- **Batch 1:** Subtask 1, Subtask 2 (parallel)
- **Recommended workers:** 2
- **Estimated batches:** 1

## Skill References

| Subtask | Skills |
|---------|--------|
| 1 | `skills/frontend-ui/SKILL.md`, `skills/unit-testing/SKILL.md` |
| 2 | `skills/frontend-ui/SKILL.md`, `skills/unit-testing/SKILL.md` |

## Risk Assessment

| Risk | Impact | Mitigation |
|------|--------|------------|
| Feasibility (Phase 2.5), check 4: about 15 files across two groups with no overlap | MEDIUM | Split into 2 parallel subtasks (`genuine-parallelism`); no shared file, so no merge ordering. |
| The 16px working slot (8px today) can wrap a tight row; StatusDot is used on about 15 screens. | MEDIUM | Non-working states keep their 8px dot centred in a 16px slot so every state is the same width; the mark's height must not exceed the line height. Check the menu-bar panel and the sidebar footer at their narrowest in the e2e screenshots. |
| `app/e2e/components.primitives.spec.ts` (outside Touches) reads `animationName` on `.status-dot[data-state="working"]`; animating the circles instead would make it read `none` and fail | MEDIUM | Animate registered custom properties on the mark element itself (## Task, "How to build it"); the rings only read them. Never edit that spec. `@property` and `color-mix()` are supported by the app's Electron (Chromium); verify in the e2e run. |
| Selectors and pins on `.status-dot[data-state="working"]` (List, team, frame, menubar tests) | MEDIUM | Keep `data-state` on the `.status-dot` element, which now holds the SVG. |
| `CharterCard.test.tsx` pins the confirmation sentence and is outside this brief | MEDIUM | Keep `Sent to Wright in “<title>”` as the line's opening words; add the link and status after it. |
| The card re-renders (refetch, or a new version replaces it) and drops the sent Reply's id held in `useState` | MEDIUM | Persist the sent message id per approval id outside the component (module-level map or similar), so the link and answered line survive a re-render (AC5). |
| Load-earlier-until-found could loop or fight the keep-the-end-in-view effect | MEDIUM | Reuse `loadEarlier`'s single-flight guard, stop when `cursor === null`, and set `atEnd.current = false` before scrolling, as the playbook-card effect does. |
| `docs/design/tokens.json` still describes `duration-pulse` as "The working status dot's breathing loop" | LOW | Outside Touches; leave it (the token stays for spinners) and note the stale usage text in the PR body as a follow-up. |
| Validation 3 needs the owner's packaged app and installed kernel | LOW | The worker writes the evidence file with Validation 1 and 2 output and an empty `## Validation 3` section; the owner records the walk and the verdict line. |

## Configuration
- **Workers:** 2
- **Mode:** parallel
- **Estimated batches:** 1
- **Base Branch:** main
- **Split reason:** genuine-parallelism

## Handoff
```
/supervisor job: .supervisor/jobs/pending/2026-11-29-chat-working-mark-and-reply-link.md
```

## Outcome
- **Status:** completed
- **Completed:** 2026-11-28T21:11:45Z
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/324
- **Branch:** feature/chat-working-mark-and-reply-link
- **Files changed:** 16
- **Heal loop ran:** true
- **Heal decision:** PASS
- **Heal iterations:** 2
- **Red team advisory:** disabled
- **Until-mergeable dispatched:** false
- **Test guard:** armed
- **Summary:** Two-ring working mark in StatusDot; titleChipFor title row (working · N waiting on you); charter card Go to the reply / Wright answered · View with load-earlier-until-found reveal. Phase 4.5: round 1 FAIL (2 HIGH: AC8 reveal stall on an events-only newest page, focus lost from Approvals; 1 MEDIUM duplicated row wording) fixed in f7c56ce3; round 2 PASS with 1 MEDIUM (untested focus guards) fixed in b4b3a18c; round 3 PASS, no issues. 2 LOW dismissed (evidence pin table, new RowState.tsx vs "no new chat module"). Integrated: typecheck clean, 3515/3515 unit, 12/12 e2e (after rebuild, at f7c56ce3; b4b3a18c is test-only). Validation 3 left for the owner.

## Not verified
- **packaged app screens (menu-bar panel, sidebar footer at narrowest)** — no packaged build; layout observed only in an Electron probe page (subtask 1)
- **Approvals screen Go to the reply (linkToThread)** — no test on that screen (subtask 2)
- **packaged app with installed kernel (Validation 3)** — owner's running system (subtask 2)
- **two-ring mark in the title row** — lands from subtask 1; counts re-run after merge (12/12 e2e on the integrated build) (subtask 2)
