# Domain gap: an agent saves a method that worked as a skill the owner approves

## Status: proposed

> **Manual gap read, not Loomwright's domain basis.** Written by hand on 2026-12-01 (orca task task_369281ef321e) because `/loomwright:propose --domain` had no product store or fetcher and its fixed catalogue does not fit Studio. Competitor evidence is external/judgment, the weakest input: vendor docs and third-party write-ups overstate, and no Studio user has been observed asking for this. Public pages only; nothing about the owner or the repo was sent anywhere. Propose-only: nothing enqueues this file; promotion is the owner moving it out of `proposed/`.

- **Classification:** DIFFERENTIATOR (judgment)
- **Rough size:** M (one kernel tool modelled on `kernel_memory_propose`, a skills folder per agent, the guide lists an agent's skills, a Memory tree node)

## Competitor evidence
- **Grok Bot (xAI docs):** skills are saved from chat ("Save the process we just used as a skill called…"); "Start with a one-time task. Make it reliable, save the method as a skill." — https://docs.grok.com/grok-bot/skills-routines-and-automations (redirected from https://docs.x.ai/grok-bot/skills-routines-and-automations). Also `docs/research/GROK_BOT.md` ("Skills learned from use", D7).
- **OpenClaw:** "A Skill is a folder containing a SKILL.md file with YAML frontmatter and natural language instructions." — https://www.freecodecamp.org/news/how-to-build-and-secure-a-personal-ai-agent-with-openclaw
- **Goose:** recipes "package tools, goals, and instructions into reusable workflows" — https://goose-docs.ai/docs/guides/recipes/session-recipes

## What Studio does today
- An agent can propose a lesson, a preference or a person note, which the owner approves (`kernel_memory_propose`, wa-f, PR #321; `docs/architecture/brain.md`). These are notes, not a named, reusable procedure.
- Playbooks (D3, `docs/architecture/playbooks.md`) are trigger-driven duties, not a method an agent invokes on request.
- `grep -ril skill kernel/src` matches only Loomwright's own capability catalogue, not any Studio agent skill.

## Shape (for the owner to decide; not a requirement)
- After a task that worked, Wright or a crew member proposes `memory/<agent>/skills/<name>.md` (steps, decision rules, output, approval boundaries), held for the owner like `kernel_memory_propose`. Nothing is saved without the owner's approval.
- Each agent's Studio guide lists its own approved skills by name; the owner can edit or delete the file (invariant 8: inspectable markdown).

## Invariant check
- Invariant 1 / D3: no skill ships preinstalled; each comes from the owner's own work and approval.
- Invariant 3: a skill is the owner-approved text of a method; its steps never override the safety kernel, and untrusted text quoted in it stays data.
- Invariant 8 / D22 / D34: the files sit in the agent's memory folder; they are not part of the charter or the enforced settings.

## Dismissal token
domain-gap: save-a-method-as-a-skill@DIFFERENTIATOR

## Depends on
none

## Touches
unknown

