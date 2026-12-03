# lc-i — Wright knows how to use Loomwright

**As the** owner,
**I want** Wright to know what each Loomwright command is for, when to run it, and what state my projects are in, and to start a Loomwright action for me within the mode I set,
**so that** I can just ask Wright ("clean up studio", "what's stuck?", "set up this new repo") and it uses Loomwright properly.

## Why
2026-12-03, the owner: "Studio should know how to use LW properly: what to run when." Today `loomwrightManifestSummary` exists but nothing puts it in Wright's context (`docs/architecture/loomwright.md` §Limits, item 06), and Wright has no way to read a project's Loomwright state or start an action.

## Acceptance criteria
- [ ] Wright's Studio guide (`kernel/src/brain/guide.ts`) gains a bounded "Loomwright" section built from the resolved cockpit contract:
  - each command with one line and its effect class;
  - the signals as "when you see X, the action is Y";
  - the modes rule: Manual is the owner's, Ask holds a card, Auto runs.
  It stays inside `MAX_WRIGHT_GUIDE_CHARS`, and the guide test pins the bound with the largest fixture contract.
- [ ] A kernel tool, `kernel_loomwright_state(workspace?)`, read-only, returns the cached overview (lc-c) or one workspace's signals and report summaries, every report value wrapped as untrusted data.
- [ ] A kernel tool, `kernel_loomwright_action(workspace, action, args)`, starts an action as `wright` through lc-d's path. In Manual it returns the steps for the owner and runs nothing. In Ask it creates the card. In Auto it starts the run. It returns the run id and how to follow it. It can never set a mode.
- [ ] Both tools are Wright's alone in this story. No crew charter gains them, and Wright drafts no charter that holds them (invariant 3).
- [ ] When the owner asks Wright about a project's Loomwright state, Wright answers from `kernel_loomwright_state`, stating report ages, and offers a refresh when a report is stale. It doesn't answer from memory.

## Non-goals
- Crew access to cockpit tools (a later owner decision).
- Wright setting modes or schedules (owner routes only).

## Owner decisions
- 2026-12-03: Studio should know how to use Loomwright properly: what to run when (owner, in chat).

## Priority: MVP
This is what makes the cockpit usable from chat, the owner's main surface.

### Assumptions
- Item 06 (manifest summary in Wright's context) is covered by this story's guide section, and should be closed against it.

### Risks
- Guide growth crowds out memory. Mitigation: the bound and the pinned test.

## Validation (must pass before merge)
1. **Static — kernel tests:** `cd kernel && npm ci && npm test` (`brain-guide.test.ts` bound and content, tool policy tests for both tools, no crew grant, and Manual returning steps without a run).
2. **Running system — a Wright chat:** asked "what needs attention in loomwright-studio?", Wright calls `kernel_loomwright_state` and names the janitor actionable count and follow-up drafts with their age. Asked "clean up the leftover lanes", with janitor-act set to Ask, it creates one approval card. The transcript is in `docs/evidence/lc-i-wright-uses-loomwright.md`.

## Depends on
2026-12-03-150200-lc-c-the-kernel-keeps-each-projects-loomwright-reports-current.md
2026-12-03-150300-lc-d-every-loomwright-action-runs-manual-ask-or-auto.md

## Touches
kernel/src/brain/guide.ts
kernel/test/brain-guide.test.ts
kernel/src/loomwright/cockpit-tools.ts
kernel/src/loomwright/index.ts
kernel/src/features/catalogue.ts
kernel/test/loomwright-cockpit-tools.test.ts
docs/architecture/loomwright-cockpit-actions.md
docs/evidence/lc-i-wright-uses-loomwright.md


## Status: done_with_escalation — ABANDONED (merged by the owner into lc-4 of the lw-cockpit set)
