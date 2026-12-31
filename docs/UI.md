# UI

"No compromise on UI" (D9). Design comes first: nothing is coded until the owner approves the mockups.

**Phase 0 is complete.** The approved design system and mockups, and what the review changed, are in `DESIGN.md`. The rest of this file is the original brief plus the additions the review made (marked *added in review*).

## Phase 0 deliverables

1. **Design system:**
   - type scale
   - colour tokens (light + dark)
   - spacing
   - radii and elevation
   - motion (durations, easing, reduced-motion)
   - iconography
   - the component set: buttons, inputs, lists, cards, tables, chat bubbles, diff views, streaming log, status dots, badges, toasts, dialogs, the ⌘K palette
2. **High-fidelity, clickable mockups** of every main screen below, in light and dark.
3. **Owner review and approval**, iterated until approved.

## Principles

- **Target quality bar:** Linear or Raycast.
- **Keyboard-first:** a ⌘K command palette; every action reachable without the mouse.
- **Live without jank:** streaming session output and new approvals appear without layout shift.
- **Native macOS feel:** vibrancy, menu-bar presence, native notifications, windows that restore where they were.
- **Accessibility:** WCAG 2.1 AA, including contrast in both themes and full screen-reader labels.
- **Every state designed:** empty, loading, error and "waiting on you" states are designed, never left as defaults.
- **Honest status:** a task or session never shows green unless the kernel has verified it.
- **Honest errors** (D240): a failure is one plain sentence (what failed, whether anything was done, what to do next) with the info icon right after its last word, also where it wraps or stands in a coloured box, which opens the actual error on a press. Only System health keeps the icon beside its red box.
  - Word it with `failed()` and draw it with `FailureLine` (`app/src/components/Failure/`), never with words of the screen's own for "no answer". A screen that holds a `Reply` words it with `replyFailed()` (`app/src/screens/schedules/model.ts`); `FailureText` draws a whole paragraph.
  - Every press that changes something does this. So does a page, or a part of one, that couldn't be read (`ReadFailure`), except while the kernel is down, which the window's band says once. One read's dropped connection isn't that: the kernel is asked once more, and only when nothing answers then is it down. A kernel that answers its check with an error isn't out of reach either: the band then says what happened, with the info icon. Connecting a service keeps its own words for a clear refusal by that service.
  - "Nothing was changed" only when the request never left the app or was refused. After a deadline, a lost connection or a 5xx: "Studio can't tell if that worked".
  - Never name a cause Studio doesn't know, and put no code in the sentence. Text from outside goes in the details only. That text and the kernel's own refusal go through `safeWords`.
- **A polish gate per screen:** each built screen passes a design review in the running app, not just in the mockup.

## Screens

| Screen | Purpose |
|---|---|
| **Chat** | Talk to Wright. Replies can carry a drafted playbook or a drafted crew charter with its dry-run preview and Enable / Create / Edit actions. *Added in review:* a thread is a timeline: system events (session started, playbook created, memory updated, approval decided) appear as one-line cards, and an agent's pending approval appears inline at the end of its thread |
| **Crew** (sidebar group) | *Added in review (D25):* one thread per specialist with presence: avatar state, last line, time, unread. Wright is not listed here; Chat is his thread |
| **Team** | Agent cards: avatar, name, role, current task, tokens today against the daily limit, status. Create (from a charter, D22), rename, or open an agent's thread. The inspector shows role, kernel-enforced permissions, model and limits, and the memory files as paths |
| **Tasks** | A board grouped by state. Cards show linked PRs/tickets and state (e.g. "1/2 approvals · CI green · waiting on Mason"); click through to history and session logs |
| **Automations** | One page for every playbook, schedule and trigger, each with its switch; a box that takes what you want to Wright; what can start one; and ideas, which are only text until the owner switches one on ([D326](decisions/D326.md)). Four tabs. *Overview:* what works or waits for your yes ([D335](decisions/D335.md)), and the box and ideas. *Playbooks* (`⌘7`): every playbook's intent, trigger, dedupe key, priority, model, last run, tokens, on/off, edited in English or directly. *Schedules & triggers* (`⌘8`): each with what it waits for (a time, a change, a page, a run) and starts, and a timeline of upcoming wake-ups, polls and cron jobs. One can be deleted, and a wake-up cancelled. *History:* every time one fired and what came of it. Every row opens all its details |
| **Sessions** | Live running sessions: agent, task, running time, tokens. Streaming output; **Stop** and **Kill** |
| **Approvals** | Inbox of pending actions showing exactly what will happen (review text, hook diff, message). Allow once / Always for this playbook / Deny |
| **Memory** | View and edit each agent's role, preferences, people and lessons files, plus shared memory |
| **Hooks** | Installed hooks, their scope, whether they're verified to fire, one-click rollback. *Phase 9 (owner, 2026-10-30); see the note below* |
| **Integrations** | Optional connectors: connect, disconnect, see scopes. *Phase 6, GitHub only (owner, 2026-10-24); see the note below* |
| **Budget & audit** | Usage per day, playbook and agent against caps; cap state; the full event log |
| **Settings** | Auth provider, data location, launch at login, notifications, theme |

**Menu-bar icon:**
- the MenubarGlyph (the app icon's Möbius ribbon as a template image, not a status dot): idle / working / waiting on you / paused at cap / killed, told apart by shape and strength; see the design system's MenubarGlyph component. The tray draws each state's still frame once per change, never a moving one (D112: a frame loop froze the app on 2026-12-16)
- the approval count
- quick actions: Open, **Pause all**, **Kill switch**

**Avatars** (*added in review*, D23): every crew member is a sea creature stitched from its own thread; Wright is the crowned whale, or the look the owner picked for it (D216). The loose thread end carries the kernel state (sways, sews, rises to you, hangs slack, ties a bow, is cut), so state is legible with motion off. Specified in the design system's Avatar component.

**Limits** (*added in review*, D24): tokens per day and sessions at once per agent; dollars only as estimates.

**GUI v1** (roadmap phase 5): menu bar, Chat (with Crew threads), Team, Approvals, Sessions. **GUI v2** (phase 7): all the rest.

**Integrations is phase 6, GitHub only** (the owner's decision, 2026-10-24). The ROADMAP's phase 6 row wins over the GUI v2 listing above: phase 6 builds the real Integrations screen with GitHub as its only connector (connect, disconnect, scopes, expiry, status and the repos the token reaches), on `⌘5` after Sessions, from a mockup the owner approves first (D9). Phase 7 adds its polish and the other connectors. DESIGN.md gets the matching note in phase 6.

**Hooks is phase 9** (the owner's decision, 2026-10-30). The Hooks screen is built with the hook-management mechanism it shows (propose, apply with backup, verified to fire, rollback), so it moves out of the GUI v2 listing above to the ROADMAP's phase 9 row. Phase 7 has no Hooks screen. See DESIGN.md §Phase 7.

**Tasks in phase 7.** A read-only board grouped by state, over the kernel's tasks, playbook runs and sessions. Each card shows its kind and state, and opens its history: the events that touched it, its runs, its sessions and any approvals that name it. It shows only what the kernel recorded; there is no edit or create. The shortcuts are a proposal (Tasks `⌘6`, Playbooks `⌘7`, Schedules `⌘8`, Memory `⌘9`, Budget & audit none, Settings `⌘,`) until the GUI v2 mockup sets the final ones.

**Tasks card and Integrations in phase 8.** Phase 8 (ROADMAP, acceptance test 2) changes two screens, and the owner approves one mockup for both first (D9): `docs/design/mockups/phase-8.html`, light and dark, every state. It is not drawn yet, so nothing below is final until that mockup is merged.
- **Tasks:** a card for a PR the tracker follows shows its state, approvals against what its repo's policy requires, CI, and who owns it (a live `/automate` run, a parked one, the owner, or someone else). This is the "1/2 approvals · CI green · waiting on Mason" card the Screens table above promised; it shows only what the kernel recorded (D40).
- **Integrations:** Jira and ClickUp join GitHub as optional connectors, each with a connect sheet that runs the vendor's OAuth 2.1 consent in the system browser (D38); the GitHub App gets a permission upgrade that the owner re-approves on github.com (D39); and each repo gets a merge-policy card, proposed from what GitHub reports and accepted or changed in one click (D40). Where GitHub cannot enforce branch protection the card says so plainly and never picks "trust this repo unprotected" for the owner.
