# An agent proposes saving a method that worked as a skill; the owner approves it

## Status: ready

> **Provenance:** promoted on 2026-12-01 from the manual gap-read draft `proposed/domain--save-a-method-as-a-skill.md` (orca task task_369281ef321e), picked by Tony on the owner's behalf (orca task task_681071e73617). The competitor evidence is external and judgment-level (Grok Bot docs: "save the method as a skill", https://docs.grok.com/grok-bot/skills-routines-and-automations; OpenClaw's SKILL.md folders; Goose recipes). No Studio user has been observed asking for this.

## Why

An agent can already propose a lesson, a preference or a person note for the owner to approve (`kernel_memory_propose`, wa-f, PR #321, `docs/architecture/brain.md` §"Memory proposals (wa-f)"). Those are notes, not a named, reusable procedure. After a task that worked, the owner should be able to keep the method as a named skill the agent sees again, with the owner deciding what is kept.

## Owner decision (binding, Tony on the owner's behalf, 2026-12-01)

- An agent may only **propose** a skill. The proposal is **held for the owner's approval like `kernel_memory_propose`**, and **nothing is written until the owner's "Allow once"**. No "always" grant covers it.
- Skills are **inspectable markdown files under the agent's memory dir** (invariant 8): `memory/<agent>/skills/<name>.md`. The owner can open, edit and delete them.
- **No skills ship preinstalled** (invariant 1): the folder starts empty; every skill comes from the owner's own approval.
- A skill's text is **data the owner sees**. It **never widens the agent's grants or tools** (invariant 3): the charter, the tool policy and the enforced settings are unchanged by any skill, and text quoted in a skill stays untrusted data.

Recorded as **D52** in `docs/DECISIONS.md` in this item's PR.

## What it is

1. **The tool.** `kernel_skill_propose(name, body, evidence, idempotency_key)`, modelled on `kernel_memory_propose` (`kernel/src/brain/memory-propose.ts`) and reusing its seams: the agent is the session's, never the input; `name` is a slug (lowercase letters, digits, hyphens, bounded length) so the path is only ever `memory/<agent>/skills/<name>.md`; anything else (a path, `..`, another agent, `shared/`, `role.md`) is refused before an approval is written. `idempotency_key` reuse is refused before the hold (`kernel/src/approvals/used-key.ts`, both rules). A body over a size cap is refused `too_large`. The call is always held (`ALWAYS_HELD_TOOLS`) with subject `skill:<agent>/<name>`, so a revised proposal for the same skill withdraws the older pending one.
2. **Apply on Allow once.** On the owner's `once` the kernel (`KERNEL_APPLIED_ACTIONS`) creates `memory/<agent>/skills/` if absent and writes the file atomically, with the same `lstat`/`O_NOFOLLOW` symlink refusals as the memory apply, recording one `memory_updated`-style event (`by: "kernel"`, agent, approval id, size, content hash). A new skill is created; a proposal for a name that exists shows the current text and the proposed one, and on Allow once replaces it (the owner's edits since the hold are never silently merged: the card shows what will be replaced). Deny, or no decision, writes nothing.
3. **The agent sees its skills.** The kernel's Studio guide (`kernel/src/brain/guide.ts`) lists the session agent's own approved skills by name with one line each (from the file's first heading or line), and the agent reads a skill's file when it needs it; the guide states that a skill is the owner's saved text of a method and never grants a tool or a permission. A skill's text is not put in the charter or the settings.
4. **The owner sees and edits them.** The Approvals screen shows a held skill proposal as its own card (name, body, evidence as untrusted data; existing-text diff when replacing), like `MemoryProposalCard`. The Memory screen shows each agent's `skills/` folder and its files, editable and deletable like the other memory files.
5. **Grants.** The tool's catalogue job is `general` (as `kernel_memory_propose`), so Wright's proposed policy may list it and a crew member gets it only when its approved charter lists it. No role presets (D22).

## Acceptance criteria

- [ ] AC1. Nothing is written before Allow once: tests show a held proposal, a denied one, and a withdrawn one leave no `skills/` folder and no file; only the owner's `once` writes, and the rail still denies `studio approve|deny` from every session.
- [ ] AC2. Own folder only: `name` values with `/`, `..`, upper case, spaces, an absolute path, empty, or over the length cap are refused before the hold with a named refusal; the written path is always `memory/<session agent>/skills/<name>.md`. Symlinked `memory/<agent>`, `skills/` or target file is refused `symlink_refused` and nothing changes.
- [ ] AC3. Always held, never "always": the tool is in `ALWAYS_HELD_TOOLS`; an "always" decision is refused; an idempotency key reused by the same agent (any session) is refused before the hold; a revised proposal for the same `skill:<agent>/<name>` withdraws the older pending one.
- [ ] AC4. No skill ships: a fresh data dir has no `skills/` folder for any agent, and no template, seed or migration writes one. Pinned by a test.
- [ ] AC5. Never widens grants: after a skill is approved, the agent's `policy.allowedTools`, permission mode, charter and enforced settings are byte-identical to before (test), and a skill body that names a tool or asks for a permission does not change them.
- [ ] AC6. The guide lists the session agent's own approved skills (name + one line), none of another agent's, nothing when the folder is empty or absent, and carries the "a skill never grants a tool" sentence; `kernel/test/brain-guide.test.ts` (and the `brain.md` pinned guide block) are updated together.
- [ ] AC7. App: the Approvals screen renders a skill proposal card (new and replace cases) and Allow once / Deny call the existing owner routes; the Memory screen lists `skills/` files per agent, opens, edits and deletes them through the existing memory file routes. Unit tests for both. Nothing says or looks like "Claude Code".
- [ ] AC8. Docs: `docs/architecture/brain.md` gains a "Skill proposals" section (tool, refusals, apply, guide listing, honest limits) and the Files table lists `memory/<agent>/skills/`; `docs/architecture/approvals.md` lists the new held tool; `docs/DECISIONS.md` gains D52 recording the owner decision above (what, why, rejected: agent-written skills without approval, preinstalled skills, skills stored outside memory files, skills that add tools or grants).
- [ ] AC9. `cd kernel && npm ci && npm test` and `npx tsc --noEmit` pass; `cd app && npm run typecheck` and the app unit suite pass.

## Owed live check (not run by this item)

A live check on the owner's install (Wright proposes a skill after a task that worked, the owner approves it, the file appears under Memory, and the next session's guide lists it) is owed; it needs the app and the owner. Ship the code; record the live check as owed.

## Depends on
none

## Touches
kernel/src/brain/memory-propose.ts
kernel/src/brain/guide.ts
kernel/src/brain/index.ts
kernel/src/brain/memory.ts
kernel/src/sessions/policy.ts
kernel/src/approvals/store.ts
kernel/src/approvals/used-key.ts
kernel/src/tools/server.ts
kernel/src/agents/charter-tools.ts
kernel/src/gui/memory.ts
kernel/src/gui/memory-paths.ts
app/src/screens/approvals/
app/src/screens/memory/
docs/architecture/brain.md
docs/architecture/approvals.md
docs/DECISIONS.md

## Owner amendment (binding, Tony on the owner's behalf, 2026-12-01, at LP-CLARIFY)

- **Delete:** a narrow owner-only `DELETE /memory/file` that accepts only `memory/<agent>/skills/<name>.md`, takes the hash of the text the owner read (`409` if the file changed since) and records `memory_updated`. Other memory files stay non-deletable. Conditions: (a) no agent session may call it: an add-only rail deny for `studio memory delete` (or whatever CLI form is added) with a test, the #341 way (no grant widened; existing rail decisions pinned unchanged); (b) the delete keeps a recoverable copy, a timestamped backup next to the file with mode 0600, and `memory_updated` records the backup path, so a wrong delete can be undone.
- **Wright's proposed tool list:** add `mcp__kernel__kernel_skill_propose` to `PROPOSED_ALLOWED_TOOLS` the wa-f way (the old list onto `PAST_PROPOSED_TOOL_LISTS`, so only an unedited list upgrades). An owner-edited list is never touched, and every call is still held for Allow once.

<!-- loomwright:requirement-closeout -->
## Status: done_with_escalation
- **Completed:** 2026-12-01T00:05:36Z
- **Brief:** .supervisor/jobs/done/2026-12-01-agent-proposes-a-skill-owner-approves.md
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/342
- **Owed:** live check on the owner's install: Wright proposes a skill after a task that worked, the owner approves it (Allow once), the file appears under Memory → skills, the next session's guide lists it, and a delete leaves the 0600 backup named in the audit
