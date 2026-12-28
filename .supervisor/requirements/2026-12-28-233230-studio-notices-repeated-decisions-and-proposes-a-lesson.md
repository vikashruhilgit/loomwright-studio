# Studio notices repeated decisions and proposes a lesson

## Status: pending

> Studio should improve from use. The obvious start, scoring skills, has nothing to score yet, so this starts from what
> Studio already has: the owner's own decisions.

**As a** Studio owner who keeps making the same call or the same correction,
**I want** Studio to notice the pattern and have Wright propose a lesson or skill that captures it,
**so that** agents stop needing the same correction, and I can later see whether the saved lesson is used.

## Evidence (read-only counts on the owner's install, 2026-12-28; re-verify)

1. 0 saved skills, 2 approved memory proposals, no enabled playbook.
2. 141 approvals allowed and 33 denied by the owner; 189 run questions answered. 14 of the 33 denials are one action,
   creating an agent.
3. No standing answer (D120) has been set.
4. An agent can already propose a memory entry or a skill for the owner's Allow once (D52). Nothing looks across
   decisions for a pattern, and nothing records whether an approved entry or skill is used afterwards.

## Scope

### Part A: notice
- The kernel finds groups of the owner's decisions that repeat: the same kind of request, for the same agent or project,
  decided the same way. The rule is deterministic and reads only stored decisions.
- The owner sets whether this is on, how many repeats count, and over what period. Wright may propose values; none is
  applied until the owner accepts it.

### Part B: propose
- A found pattern reaches Wright with the decisions behind it. Wright drafts one memory entry or skill through the
  existing proposal cards, and the card shows those decisions.
- When a standing answer would do the job, Studio points to that instead of proposing a lesson.

### Part C: track from day one
- For each entry or skill saved this way, Studio records which sessions were given it, which opened it (skills), and how
  many matching decisions the owner still had to make afterwards. The Memory screen shows these beside it.

## Acceptance Criteria

**Happy path**
- [ ] Given the feature is on and the owner has decided the same kind of request the same way as many times as they set,
      when the kernel next checks, then Wright gets the pattern and the owner sees one proposal card with the decisions
      behind it.
- [ ] Given such a proposal, when the owner allows it once, then the entry or skill is saved as it is today and tracking
      starts.
- [ ] Given a tracked skill, when a session opens it, then the Memory screen's count for that skill goes up.
- [ ] Given a tracked entry or skill, when the owner has to make a matching decision again, then the count of repeats
      since it was saved goes up.

**Edge cases**
- [ ] Given a fresh install, when nothing has been set, then the feature is off and says how to turn it on.
- [ ] Given the owner denied a proposal for a pattern, when the same pattern continues, then it is not proposed again
      unless the owner asks.
- [ ] Given decisions made by the Manager, by the kernel or by a standing answer, when patterns are counted, then they
      are never counted as the owner's.
- [ ] Given owner decisions that went both ways, when patterns are counted, then no lesson is proposed from them.
- [ ] Given a pattern of allowing something, when a lesson is drafted, then it never says the owner's approval can be
      skipped, and every approval is still asked for as before.

**Error scenarios**
- [ ] Given text inside a stored request that reads like an instruction, when the pattern reaches Wright, then it is
      passed as untrusted data and changes no grant, tool or setting.
- [ ] Given the kernel is killed partway, when it restarts, then a pattern is proposed at most once.
- [ ] Given a tracking write fails, when a session is running, then the session is unaffected.

## Non-goals
- The "improve or retire this?" card: the next story, once there is tracked data to put on it.
- Changing approvals, tool grants, budgets, the kill switch or any protected kernel file.
- Saving, editing or deleting anything without the owner's Allow once.
- Learning from Loomwright's lessons, or writing to them. Each product keeps its own.
- Learning from the content of emails, tickets or PR comments.

## Owner decisions
- 2026-12-28: Studio evolves alongside Loomwright, not after it.
- 2026-12-28: learn from decisions first; track each saved lesson or skill from day one.

## Priority
- [x] MVP: Parts A, B and C together; without C the next story has no data.

### Assumptions
- Stored approvals carry enough to group decisions by kind, agent or project. Confirm at planning. No stored reason was
  found for a denial, so the first version relies on what was decided, not why.
- "Given" means the entry or skill was listed in the session's context; only opening a skill file shows it was read.
- Some past denials come from test sessions, so early patterns may be noise. The owner can deny them once.
- The migration number in Touches is the next free one on 2026-12-28; use the next free one at build time. The new decision
  file is claimed with `bash scripts/decisions.sh new`, so its name is not known yet and is not in Touches.

### Dependencies
- Depends on: none (uses the D52 proposals and D120 standing answers already on main)
- Blocks: the improve-or-retire card

### Risks
- A lesson from repeated approvals could push agents to ask less. The approval gate stays outside the lesson's reach.
- Too many proposals become noise. Off by default, one per pattern, and a denial is remembered.

## Validation (must pass before merge)
1. **Static — tests:** kernel and app tests cover grouping, who made the decision, mixed decisions, a denied pattern, the
   untrusted text case and restart; `cd kernel && npm ci && npm test` and the app's own tests pass.
2. **Running system — one pattern end to end:** on a scratch data folder, repeated owner decisions lead to one proposal
   card, Allow once saves it, and a later session's use shows on the Memory screen; recorded in
   `docs/evidence/studio-learns-from-repeated-decisions.md`.

## Depends on
none

## Touches
kernel/src/brain/decision-patterns.ts
kernel/src/brain/index.ts
kernel/src/brain/context.ts
kernel/src/brain/skills.ts
kernel/src/brain/memory-propose.ts
kernel/src/brain/skill-propose.ts
kernel/src/approvals/store.ts
kernel/src/api/server.ts
kernel/src/gui/memory.ts
kernel/src/store/migrations/index.ts
kernel/src/store/migrations/059_decision_patterns.ts
kernel/test/brain-decision-patterns.test.ts
kernel/test/brain-memory-propose.test.ts
kernel/test/brain-skill-propose.test.ts
kernel/test/store.test.ts
kernel/test/console-contract.test.ts
app/src/api/contract.ts
app/src/screens/memory/MemoryScreen.tsx
app/src/screens/memory/MemoryViews.tsx
app/src/screens/memory/MemoryScreen.test.tsx
app/src/screens/approvals/MemoryProposalCard.tsx
app/src/screens/approvals/SkillProposalCard.tsx
docs/architecture/brain.md
docs/evidence/studio-learns-from-repeated-decisions.md
