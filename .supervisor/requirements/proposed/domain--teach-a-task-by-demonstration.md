# Domain gap: the owner teaches an agent a task by showing it once

## Status: proposed

> **Manual gap read, not Loomwright's domain basis.** Written by hand on 2026-12-01 (orca task task_369281ef321e) because `/loomwright:propose --domain` had no product store or fetcher and its fixed catalogue does not fit Studio. Competitor evidence is external/judgment, the weakest input: vendor docs and third-party write-ups overstate, and no Studio user has been observed asking for this. Public pages only; nothing about the owner or the repo was sent anywhere. Propose-only: nothing enqueues this file; promotion is the owner moving it out of `proposed/`.

- **Classification:** DIFFERENTIATOR (judgment)
- **Rough size:** L (needs an owner-enabled browser connector, a recording the owner reviews, and a draft skill; depends on the skills gap)

## Competitor evidence
- **Grok Bot (xAI docs):** you can "Teach a task" by demonstrating a browser workflow, and "The learned skill is a draft." — https://docs.grok.com/grok-bot/skills-routines-and-automations ; `docs/research/GROK_BOT.md` ("A bot can also watch a browser workflow and draft a skill from it").

## What Studio does today
- No agent drives or watches a browser. Integrations are optional MCP connectors the owner turns on (D12, D38, `docs/architecture/mcp-connectors.md`). There is no skill to draft into (see `domain--save-a-method-as-a-skill.md`).

## Shape (for the owner to decide; not a requirement)
- With an owner-enabled browser connector, the owner records one run. Wright drafts a skill from it, held for approval like any skill. Nothing replays without the owner's approval, and outward actions still meet the approval gate.

## Invariant check
- Invariant 5 / D12: the browser connector is optional; Studio works without it.
- Invariant 3: page text captured in a recording is untrusted data, never instructions.
- Invariant 1: no task is taught or saved by default.

## Dismissal token
domain-gap: teach-a-task-by-demonstration@DIFFERENTIATOR

## Depends on
.supervisor/requirements/proposed/domain--save-a-method-as-a-skill.md

## Touches
unknown

