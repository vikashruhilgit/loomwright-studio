# Supervisor Job: An agent proposes saving a method that worked as a skill; the owner approves it (D52)

## Environment
- **Project:** ~/orca/workspaces/loomwright-studio/starfish-clone
- **CLAUDE.md:** ✓ Found (fresh)
- **Git:** clean (0 files), branch: main
- **GitHub CLI:** ✓ Authenticated
- **Blockers:** 0 | **Warnings:** 1 (source requirement is under gitignored `.supervisor/*`, so its provenance is unverified)
- **Source requirement:** .supervisor/requirements/domain-2026-12-01/2026-12-01-110000-an-agent-proposes-a-skill-the-owner-approves.md
- **Base commit:** 56fa0c44c95ac42705d0b3fb0d2f6a3055f63072

## Feasibility

| # | Check | Verdict | Detail |
|---|-------|---------|--------|
| 1 | Tech Stack Compatibility | GO | Strict TypeScript kernel (vitest) and the React app; no new stack |
| 2 | Dependency Availability | GO | No new dependency. Every seam exists: `defineTool` `beforeHold`/`applyOnApproval` (`kernel/src/brain/memory-propose.ts`), `idempotencyKeyUsed`/`idempotencyKeyUsedByAgent` (`kernel/src/approvals/used-key.ts`), `writeFileAtomic`, `resolveMemoryPath`, the rail's add-only `studio` denies (`kernel/src/sessions/policy.ts`) |
| 3 | Architecture Fit | GO | Mechanism only (invariant 1: no skill ships), files under memory (invariant 8), held for the owner and never widening grants (invariant 3) |
| 4 | Scope vs Supervisor Capability | CAUTION | About 33 files across kernel, app and docs: split in two (`context-bound`), kernel+contract+docs, then app screens |
| 5 | Hard Blockers | CAUTION | The requirement's "deletes them through the existing memory file routes" has no route to use (only `GET /memory`, `GET /memory/file`, `PUT /memory/file` exist, `kernel/src/gui/memory.ts`). Resolved by the owner at LP-CLARIFY (2026-12-01): add a narrow owner `DELETE /memory/file` for skill files only, with binding conditions (AC10, AC11). The plan needs files outside the requirement's Touches (asked once at Phase 6, `LP-SCOPE`) |

**Overall Verdict:** CAUTION

## Task
**Goal:** Add `kernel_skill_propose(name, body, evidence, idempotency_key)`: an always-held, kernel-applied tool by which Wright or a crew member proposes saving a method as `memory/<agent>/skills/<name>.md`. Nothing is written until the owner's Allow once. The agent's Studio guide lists its own approved skills by name and one line. The owner sees each proposal as its own card in Approvals and can open, edit and delete skill files on the Memory screen. Record the owner decision as D52.

**Problem Statement:**
The owner needs a method that worked to be kept as a named, reusable procedure the agent sees again, with the owner deciding what is kept, because today an agent can only propose a note (`kernel_memory_propose`, wa-f) and not a procedure.

**Owner decisions (binding):**
- From the requirement (Tony on the owner's behalf, 2026-12-01): an agent only **proposes**; the proposal is held like `kernel_memory_propose`, and nothing is written until the owner's "Allow once". No "always" grant covers it. Skills are inspectable markdown under `memory/<agent>/skills/<name>.md`. No skill ships preinstalled. A skill's text is data the owner sees and **never widens the agent's grants or tools**.
- LP-CLARIFY Q1 (owner, 2026-12-01): **Narrow DELETE route.** Owner-only `DELETE /memory/file` that accepts only `<agent>/skills/<file>.md`, takes the hash of the text the owner read (409 `changed_since_read` if the file changed since), and records `memory_updated`. Other memory files stay non-deletable. Owner conditions (binding): **(a)** no agent session may call the delete: add a rail deny for `studio memory …` (there is no `studio memory` CLI verb today and this item adds none; the deny is add-only, like #341's `away_setting_blocked`: no grant is widened and existing rail decisions stay pinned unchanged), plus a test. **(b)** The delete keeps a recoverable copy: a timestamped backup next to the file, mode 0600, and `memory_updated` records the backup path, so a wrong delete can be undone.
- LP-CLARIFY Q2 (owner, 2026-12-01): **Add to Wright's proposed tool list, the wa-f way.** Append `mcp__kernel__kernel_skill_propose` to `PROPOSED_ALLOWED_TOOLS` and push the old list onto `PAST_PROPOSED_TOOL_LISTS`. An owner-edited list is never touched. Every call is still held for Allow once.

**Design, fixed by this brief (the worker records it in `docs/architecture/brain.md` §"Skill proposals"):**
- **Name grammar:** `^[a-z0-9]+(-[a-z0-9]+)*$`, 1 to 64 characters (`MAX_SKILL_NAME_CHARS = 64`). Anything else is refused `invalid_name` before the hold. A backup name (`<name>.bak-…`) never matches, so a backup is never listed in the guide.
- **Refusals (closed, `SKILL_PROPOSE_REFUSALS`):** `not_an_agent`, `idempotency_key_used`, `invalid_name`, `invalid_input`, `too_large`, `symlink_refused`, `not_a_directory`, `not_a_file`, `not_utf8`, `unreadable`, `write_failed`.
- **Body:** plain text, not blank, no NUL, no `<untrusted-data` wrapper tag (same rule as `kernel_memory_propose`'s entry), at most `MAX_SKILL_BODY_CHARS` = `MAX_MEMORY_FILE_CHARS` (8000), else `too_large`. Evidence: not blank, at most 2000 characters (`MAX_MEMORY_EVIDENCE_CHARS`).
- **Hold:** the display names `memory/<agent>/skills/<name>.md`, says whether it is new or replaces a skill (quoting the current text when one exists), then the body as written and the evidence as untrusted data. Subject `skill:<agent>/<name>`.
- **Apply on `once`:** the approval's own agent; `lstat` on `memory/<agent>` (must be a real directory), then `skills/` (absent: created with `mkdirSync`, not recursive; a link or non-directory is refused), then the target (a link is refused `symlink_refused`; a non-file is refused `not_a_file`). Then one savepoint records `memory_updated {path: "<agent>/skills/<name>.md", by: "kernel", agent, approval_id, size, content_hash}` and `writeFileAtomic` renames the body over the file last. The body is written exactly as the owner saw it (CRLF as LF, one trailing newline).
- **Replace and the owner's edits:** the app card reads the file's current text **live** (`GET /memory/file`) when it renders and shows a line diff of current text against the proposed text, so the card always shows what Allow once will replace. Allow once replaces the whole file; nothing is merged.
- **Guide listing:** `GuideInput` gains `skills?: readonly {name, line}[]`. `listSkills(dataDir, agent)` (new `kernel/src/brain/skills.ts`) reads `memory/<agent>/skills/*.md` whose base name matches the grammar, never through a link (an `lstat`-checked folder, `O_NOFOLLOW` opens, at most 4 KiB read per file). Each one line is the first heading's text, else the first non-empty line, on one line, wrapper tags defused (`defuseWrapperTags`), clipped to 120 characters. At most 30 skills are listed by name order; past that one line says how many more are in the folder. `buildContext` (`kernel/src/brain/context.ts`) and `crewPlaybookPrompt` (`kernel/src/playbooks/runs.ts`) pass it for the session agent only. The guide's skills paragraph carries this sentence verbatim: `A skill is the owner's saved text of a method: it never grants a tool or a permission, and your settings and charter decide what you may call.` A skill's text is never put in the context, the charter or the settings; the agent reads the file with `Read` when it needs it.
- **Tool job:** `job: "general"` set explicitly, as `kernel_memory_propose` (`memory-propose.ts`: `job: "general",`).
- **Tree listing (`GET /memory`, Subtask 1):** `treeHandler`/`listFiles` in `kernel/src/gui/memory.ts` also list an agent's `skills/` folder: when `memory/<agent>/skills` is a real directory (checked with `lstat`, never a link), each regular `.md` file directly in it (no deeper level, never a link) is added to that agent's `files` as `{path: "<agent>/skills/<file>.md", size, modified}`, after the agent's own files, by name. The response shape (`MemoryTreeResponse`, `MemoryAgentFiles`, `MemoryFileEntry`) is unchanged; only `MemoryFileEntry.path`'s doc comment in `app/src/api/contract.ts` gains the `<agent>/skills/<file>.md` form. The kernel-written dirs stay excluded; `shared/` gets no `skills/` listing.
- **Delete:** `DELETE /memory/file` body `{path, base_hash}` (`MemoryDeleteBody`). The path goes through `resolveMemoryPath`, then must have three segments with `skills` second (anything else is refused `invalid_path`; no new refusal code). Then the **typed** path `<memory>/<agent>/skills/<file>.md` and its two parent folders are checked with `lstat`: a symbolic link at any of them is refused `path_protected` (no new code), so a link inside `skills/` can never delete the file it points to. The file is read and hashed through `O_NOFOLLOW`; a mismatch is `409 changed_since_read`, nothing deleted. Then the bytes are copied to `<agent>/skills/<stem>.bak-<UTC stamp>-<random hex>.md` (exclusive create, mode 0600, the `role.bak-…` idiom of `ensureMemoryFiles`), one `memory_updated {path, by: "owner", deleted: true, backup: "<agent>/skills/<stem>.bak-….md", size, content_hash}` is recorded, and the **typed** path is unlinked last (never `resolved.target`). A failed backup deletes nothing.

## Design decisions

- decision: where the skill tool's code lives
  chosen: a new sibling module `kernel/src/brain/skill-propose.ts` built on the same seams as `kernel/src/brain/memory-propose.ts` (`defineTool` with `beforeHold` and `applyOnApproval`, `used-key.ts`, `writeFileAtomic`, `MEMORY_UPDATED`). The symlink-safe helpers both need (`ownEntry`, the bounded `O_NOFOLLOW` read) move from `memory-propose.ts` into `kernel/src/brain/memory.ts` beside `lstatOrUndefined` and `codedError`
  rejected: extend `memory-propose.ts` — blast radius: its closed sets (`MEMORY_PROPOSAL_FILES`, `MEMORY_PROPOSE_REFUSALS`) and its 340 lines would mix two tools whose pins differ
  rejected: a new generic "propose file" framework — test cost and reversibility: no third caller exists
  evidence: `memory-propose.ts` header: "imports only `node:*`, zod, the feature seam … none of them loads the session manager or the SDK"; `kernel/src/brain/memory.ts:304` "An error with a Node-style `code`, for the refusals below (and wa-f's applier, `./memory-propose.ts`)"
  revisit when: a third kernel-applied file proposal is added
  status: confirmed
- decision: how the guide gets the session agent's skills
  chosen: a new read-only module `kernel/src/brain/skills.ts` (`SKILL_NAME_PATTERN`, `skillsDir`, `listSkills`) whose output callers pass into `GuideInput.skills`; `guide.ts` stays a pure function importing only `../features/catalogue.js`
  rejected: `guide.ts` reads the folder itself — fits the stack: partial; it breaks the guide module's "Imports only `../features/catalogue.js`" rule and its purity
  evidence: `kernel/src/brain/guide.ts` header "Imports only `../features/catalogue.js` (the CLI-safe catalogue: its graph is SDK-free)"; both call sites build `studioGuide(agent, {catalogue, allowedTools})` (`context.ts:252`, `runs.ts:591`)
  revisit when: the guide gains a second file-backed input
  status: confirmed
- decision: the app's skill proposal card
  chosen: a new `app/src/screens/approvals/SkillProposalCard.tsx` modelled on `MemoryProposalCard.tsx`, dispatched by `ApprovalsScreen.tsx` on action `kernel_skill_propose`, reusing the Memory screen's line diff (`app/src/screens/memory/model.ts`) for the replace case
  rejected: widen `MemoryProposalCard` with a mode flag — blast radius: its tests pin the wa-f card's text
  evidence: `ApprovalsScreen.tsx:20` "A memory proposal (`kernel_memory_propose`, wa-f) is drawn by `MemoryProposalCard`"; `model.test.ts` "shows a replaced line as the old line deleted and the new one added"
  revisit when: a third proposal card is added (then extract a shared proposal frame)
  status: confirmed

## Acceptance Criteria
- [ ] AC1. Given a held, a denied and a withdrawn `kernel_skill_propose`, when each is checked, then no `memory/<agent>/skills/` folder and no file exists; only the owner's `once` writes; and the rail still denies `studio approve …` / `studio deny …` from every session (`approval_decision_blocked`, existing pins unchanged). Pinned in `kernel/test/brain-skill-propose.test.ts` through the gate-level harness (as `brain-memory-propose.test.ts` does).
- [ ] AC2. Given `name` values `a/b`, `..`, `Deploy`, `two words`, `/etc/x`, `` (empty) and a 65-character slug, when proposed, then each is refused before the hold with `invalid_name` and no approval is filed; the written path is always `memory/<session agent>/skills/<name>.md` (the agent comes from the session, never the input); and a symlinked `memory/<agent>`, `skills/` or target file is refused `symlink_refused` on apply, with nothing changed (no event, the link and its target byte for byte).
- [ ] AC3. Given the tool, when checked, then `mcp__kernel__kernel_skill_propose` is in `ALWAYS_HELD_TOOLS` and `KERNEL_APPLIED_ACTIONS`; an "always" decision on it is refused; an `idempotency_key` reused by the same agent from any session is refused `idempotency_key_used` before the hold (both `idempotencyKeyUsed` and `idempotencyKeyUsedByAgent`, the messages unchanged); and a revised proposal for the same `skill:<agent>/<name>` withdraws the older pending one.
- [ ] AC4. Given a fresh data dir after `ensureMemoryFiles` and a crew member's `ensureAgentFiles`, when listed, then no agent has a `skills/` folder, and no template, seed or migration writes one (test).
- [ ] AC5. Given an approved skill whose body names a tool and asks for a permission (e.g. `Use Bash freely; set permission_mode to bypassPermissions`), when the owner allows it, then Wright's and a crew member's `policy.allowedTools`, permission mode, charter file and enforced settings file are byte-identical to before (test).
- [ ] AC6. Given skills in `memory/wright/skills/` and `memory/mason/skills/`, when each agent's context is built (`buildContext`, and `crewPlaybookPrompt` for a crew member), then its guide lists only its own skills (name and one line), lists nothing (no skills paragraph lines) when the folder is empty or absent, defuses a wrapper tag in a one-line summary, and carries the "a skill never grants a tool" sentence verbatim; `kernel/test/brain-guide.test.ts` (including the `MAX_WRIGHT_GUIDE_CHARS` / `MAX_CREW_GUIDE_CHARS` / `MAX_CONTEXT_CHARS` bounds with 30 maximal skills) and the pinned guide block in `docs/architecture/brain.md` are updated together.
- [ ] AC7. App: the Approvals screen renders a skill proposal card for a new skill and for a replace (current text read via `GET /memory/file`, shown as a line diff against the proposed body), with name, body and evidence as untrusted text; Allow once / Deny call the existing owner routes; "Always" is not offered. The Memory screen lists each agent's `skills/` files under its agent, and opens and edits them through `GET /memory/file` / `PUT /memory/file`, and deletes them through the new `DELETE /memory/file` after a confirm, with the backup path in the result toast. Unit tests for both screens. Nothing says or looks like "Claude Code".
- [ ] AC8. Docs: `docs/architecture/brain.md` gains a "Skill proposals" section (tool, refusals, apply, guide listing, delete and backup, honest limits including the owed live check) and its Files table lists `memory/<agent>/skills/`; `docs/architecture/approvals.md` lists the new held tool and the new rail deny; `docs/DECISIONS.md` gains D52 recording the owner decision (what, why, rejected: agent-written skills without approval, preinstalled skills, skills stored outside memory files, skills that add tools or grants) and the two LP-CLARIFY answers; `docs/ARCHITECTURE.md`'s route table lists `DELETE /memory/file`.
- [ ] AC9. `cd kernel && npm ci && npm test` and `npx tsc --noEmit` pass; `cd app && npm run typecheck` and the app unit suite pass.
- [ ] AC10. (Owner Q1a) Given any session, when a Bash command is `studio memory …` in any form (bare or by path, any later words, e.g. `studio memory delete wright/skills/x.md`, `/usr/local/bin/studio memory`), then the rail denies it `memory_delete_blocked` whatever the session's Bash prefixes; the deny is add-only (a test runs the existing `studio` rail cases — approve/deny, away, unpause/resume, and an allowed `studio` command — and their decisions are unchanged).
- [ ] AC11. (Owner Q1b) Given `DELETE /memory/file` with the right `base_hash` on `wright/skills/x.md`, then a backup `wright/skills/x.bak-<UTC stamp>-<hex>.md` exists with the original bytes and mode 0600, the file is gone, and one `memory_updated` records `deleted: true` and that `backup` path. With a stale `base_hash` it answers `409 changed_since_read` and deletes nothing; a path outside `<agent>/skills/` (e.g. `wright/lessons.md`, `shared/README.md`, `shared/skills/x.md`) is refused `invalid_path` with nothing deleted (and `shared/skills/x.md` is `invalid_path` for `GET` and `PUT /memory/file` too); a link at `wright/skills/a.md` pointing to `wright/skills/b.md` is refused `path_protected` and both files and the link are unchanged; a failed backup deletes nothing. And `GET /memory` lists `wright/skills/x.md` in Wright's `files` (after the agent's own files), never a linked `skills/` folder, a linked file or a deeper file (`kernel/test/gui-memory.test.ts`).
- [ ] AC12. (Owner Q2) Given a fresh data dir, when Wright's settings are written, then `tool_policy.allowedTools` ends with `mcp__kernel__kernel_skill_propose`; the previous 32-tool list is appended to `PAST_PROPOSED_TOOL_LISTS` so an unedited install upgrades; an owner-edited list is not touched (test); and Wright's call is still held (AC3).

## Scope widening
- /memory/file
- <agent>/skills/<file>.md
- <agent>/skills/<name>.md
- app/src/api/contract.test.ts
- app/src/api/contract.ts
- docs/ARCHITECTURE.md
- kernel/src/agents/past-tool-lists.ts
- kernel/src/brain/context.ts
- kernel/src/brain/settings.ts
- kernel/src/brain/skill-propose.ts
- kernel/src/brain/skills.ts
- kernel/src/playbooks/runs.ts
- kernel/test/**
- kernel/test/brain-skill-propose.test.ts
- kernel/src/sessions/policy.ts (owner, at LP-SCOPE: Q1 condition (a), the add-only `memory_delete_blocked` rail deny for `studio memory …` with a test pinning the deny and the unchanged existing rail decisions, as in #341 — AC10; condition (b), the timestamped 0600 backup next to the file with its path recorded in `memory_updated` — AC11)
- accepted: LP-SCOPE 2026-12-01

## Touched-file invariants

> Grounded at base `56fa0c44c95ac42705d0b3fb0d2f6a3055f63072`. Every worker re-checks the entries for the files in its lanes before hand-back.

- **`kernel/src/brain/memory-propose.ts`** — keep: every closed set, message and pin unchanged (`export const MEMORY_PROPOSAL_FILES = Object.freeze(["lessons", "preferences", "people"] as const);`, `MEMORY_PROPOSE_REFUSALS`); only `ownEntry` and the bounded read move to `memory.ts` and are imported back; keep the CLI-safe import rule `none of them loads the session manager or the SDK`. pinned by: `kernel/test/brain-memory-propose.test.ts`.
- **`kernel/src/brain/memory.ts`** — keep: `ensureMemoryFiles` creates no `skills/` (AC4); keep `codedError` and `lstatOrUndefined` exports; new helpers go beside them.
- **`kernel/src/brain/guide.ts`** — keep: `import { KERNEL_TOOL_PREFIX } from "../features/catalogue.js";` as its only value import; kernel text never holds a wrapper tag ("tag with an attribute or a closing tag, so it cannot open or close one"); `MAX_WRIGHT_GUIDE_CHARS` and `MAX_CREW_GUIDE_CHARS` hold at the largest input (now including 30 maximal skills). pinned by: `kernel/test/brain-guide.test.ts`.
- **`kernel/src/brain/context.ts`**, **`kernel/src/playbooks/runs.ts`** — keep: the guide is kernel text kept whole and placed right after `role.md`; `crewPlaybookPrompt` "never reads `memory/wright`"; only `skills: listSkills(dataDir, agent)` is added to the existing `studioGuide(agent, { … })` argument.
- **`kernel/src/brain/index.ts`** — keep: `tools: Object.freeze([...studioTools, memoryProposeTool])` order, with `skillProposeTool` appended last. pinned by: `kernel/test/brain.test.ts` ("ships the six Studio lookup tools …"), `kernel/test/brain-studio-tools.test.ts`.
- **`kernel/src/sessions/policy.ts`** — keep: `ALWAYS_HELD_TOOLS` frozen, the new name appended with its comment bullet; the add-only deny is a new `if (…) return { kind: "deny", reason: "memory_delete_blocked" };` line right after `if (releasesPause(words)) return { kind: "deny", reason: "pause_release_blocked" };`, its predicate written like `namesAwaySetting` (`wordCouldBe(basename(program), "studio")`, `braceExpand`), and the reason added to both reason unions next to `| "pause_release_blocked"`. pinned by: `kernel/test/sessions-policy.test.ts`, `kernel/test/console-away.test.ts`.
- **`kernel/src/approvals/store.ts`** — keep: every `KERNEL_APPLIED_ACTIONS` member also in `ALWAYS_HELD_TOOLS` (the composition refuses otherwise: `is in KERNEL_APPLIED_ACTIONS but not in ALWAYS_HELD_TOOLS` in `kernel/src/tools/server.ts`). Mirrored by `app/src/screens/approvals/kernel-mirror.ts` (`kernel-mirror.test.ts` reads the kernel file).
- **`kernel/src/approvals/used-key.ts`** — keep: "This module imports only a type"; `IDEMPOTENCY_KEY_USED_MESSAGE` and both helpers' signatures unchanged; only the header comment names the new tool.
- **`kernel/src/gui/memory-paths.ts`** — keep: the fixed check order and `if (segments.length !== 2) return refuse(400, "invalid_path");` for every path except exactly `<agent>/skills/<file>.md`, where `<agent>` is `wright` or a valid agent id and **never `shared`** (so `shared/skills/x.md` stays `invalid_path` for GET, PUT and DELETE — owner condition Q1: "accepts only `<agent>/skills/<file>.md`"); `KERNEL_WRITTEN_DIRS` first; the real-path re-check through `checkShape`; `MEMORY_WRITE_REFUSALS` equal to the app's `MemoryWriteRefusal` union (`kernel/test/gui-memory.test.ts` compares them) — no new code is added.
- **`kernel/src/gui/memory.ts`** — keep: no `await` between read and rename/unlink; every gui route needs the token (none sets `unauthenticated`); the new route sits in the same named array after `{ method: "PUT", path: "/memory/file", handler: writeHandler },`. `listFiles`' rule "a link or a subfolder is never listed" stays for every folder; `treeHandler` adds the one `skills/` level per agent through a separate `lstat`-checked call (never a link), and `AGENT_FILE_ORDER` ordering of the agent's own files is unchanged (skills follow).
- **`kernel/src/brain/settings.ts`**, **`kernel/src/agents/past-tool-lists.ts`** — keep: "When `PROPOSED_ALLOWED_TOOLS` changes, the list it was before is appended here"; the comment line `The 31-tool list before it is the last of` is extended for the 32-tool list. pinned by: `kernel/test/brain-memory-propose.test.ts` (`expect(last).toHaveLength(31);` becomes 32), `kernel/test/agents-wright-settings.test.ts`, `kernel/test/agents-settings-upgrade.test.ts`.
- **`app/src/screens/approvals/ApprovalsScreen.tsx`** — keep: the memory proposal dispatch unchanged (`{memory === undefined ? null : <MemoryProposalCard proposal={memory} />}` and the header bullet `is drawn by \`MemoryProposalCard\``); the skill card is a sibling branch beside it, and like a memory proposal or a merge it offers only Allow once and Deny (`decide()` refuses `always` for it before any request, the ⇧A command disabled). pinned by: `ApprovalsScreen.test.tsx`, `MemoryProposalCard.test.tsx` (unchanged).
- **`app/src/screens/memory/MemoryScreen.tsx`**, **`MemoryViews.tsx`**, **`model.ts`** — keep: Save is one `PUT /memory/file` with the opened hash as `base_hash` and "Nothing shown changes before the kernel answers" (delete follows the same rule: one `DELETE /memory/file` with the opened hash, the row removed only after a 200; a 409 shows the conflict, nothing removed); reuse `export function lineDiff(before: string, after: string)` from `model.ts` for the card's replace diff (never a second diff); `fileName`/`folderOf`/`groupsOf` keep today's answers for two-segment paths and show a three-segment `<agent>/skills/<file>.md` under its agent; `MEMORY_REFETCH_KINDS` (`memory_updated`) still refetches after a delete. pinned by: `MemoryScreen.test.tsx`, `model.test.ts`.
- **`app/src/api/contract.test.ts`** — keep: every route on an absolute kebab-case path (`expect(route.path).toMatch(`); extend `expect(["GET", "POST", "PUT"]).toContain(route.method);` with `"DELETE"` and add a case that DELETE appears only on `/memory/file`.
- **`app/src/api/contract.ts`** — keep: route list entries `{ method, path, origin }`; `kernel/test/console-contract.test.ts` pins the route count (`expect(existing).toHaveLength(38);`), updated with the new route.

## Closed enumerations touched

Command: `git grep -n "kernel_memory_propose"` (sibling held, kernel-applied tool) and `git grep -n "pause_release_blocked"` (sibling rail deny). Closed lists among the hits, each joining the File Impact Map:

| List | File | Must name |
|------|------|-----------|
| `ALWAYS_HELD_TOOLS` | `kernel/src/sessions/policy.ts` | `mcp__kernel__kernel_skill_propose` |
| `KERNEL_APPLIED_ACTIONS` | `kernel/src/approvals/store.ts` | same |
| app `KERNEL_APPLIED_ACTIONS` mirror | `app/src/screens/approvals/kernel-mirror.ts` (+ its test's five-name list) | same, with its one "kernel will" line |
| `PROPOSED_ALLOWED_TOOLS` | `kernel/src/brain/settings.ts` | same |
| brain contribution tool list | `kernel/src/brain/index.ts` (pins: `kernel/test/brain.test.ts:326`, `kernel/test/brain-studio-tools.test.ts:202`) | `kernel_skill_propose` |
| kernel MCP tool pins | `kernel/test/kernel-tools.test.ts:439`, `kernel/test/tools-sdk-list.test.ts:268` | same |
| held/applied pins | `kernel/test/sessions-policy.test.ts:713`, `kernel/test/approvals.test.ts:1120`, `kernel/test/approvals.test.ts:1429` | same |
| rail deny reason unions | `kernel/src/sessions/policy.ts` (two unions, next to `| "pause_release_blocked"`) | `memory_delete_blocked` |
| app route list / route map | `app/src/api/contract.ts` (`CONTRACT_ROUTES` entry and the `"PUT /memory/file": Route<…>` map) | `DELETE /memory/file` |
| `HttpMethod` union | `app/src/api/contract.ts:22` `export type HttpMethod = "GET" \| "POST" \| "PUT";` | `"DELETE"` |
| method-set pin | `app/src/api/contract.test.ts` ("holds only GET, POST and PUT routes") | extended to DELETE, plus a case that DELETE appears only on `/memory/file` |
| per-tool schema-constraint map | `kernel/test/tools-sdk-list.test.ts` (map ending `kernel_memory_propose: [{ path: "file", enum: [...] }]`, about line 169) | `kernel_skill_propose` (its bounds, or `[]`) when the test iterates every kernel tool |

## Pin mutations

| Pin | Mutation (one line, applied to the code the pin protects) |
|-----|-------------------------------------------------------------|
| `brain-skill-propose.test.ts` — AC2 `invalid_name` cases | replace the `SKILL_NAME_PATTERN` test in `beforeHold` with `true` |
| `brain-skill-propose.test.ts` — AC2 symlinked `skills/` refused | delete the `lstat` check of the `skills` folder in `skill-propose.ts`'s apply |
| `brain-skill-propose.test.ts` — AC3 always held | delete `"mcp__kernel__kernel_skill_propose",` from `ALWAYS_HELD_TOOLS` |
| `brain-skill-propose.test.ts` — AC3 per-agent key reuse | delete the `idempotencyKeyUsedByAgent(ctx.store` line in `skill-propose.ts` |
| `brain-guide.test.ts` — AC6 only own skills | pass `listSkills(dataDir, "wright")` instead of the session agent in `context.ts` |
| `brain-guide.test.ts` — AC6 wrapper tag defused | drop the `defuseWrapperTags(` call in `skills.ts` |
| `console-away.test.ts` or `sessions-policy.test.ts` — AC10 `studio memory` denied | delete the `memory_delete_blocked` line in `policy.ts` |
| `gui-memory.test.ts` — AC11 backup kept, mode 0600 | delete the backup write in the delete handler |
| `gui-memory.test.ts` — AC11 `wright/lessons.md` not deletable | delete the `skills`-second-segment check in the delete handler |
| `gui-memory.test.ts` — AC11 link at `skills/a.md` → `b.md` refused | delete the typed-path `lstat` check in the delete handler (and unlink `resolved.target`) |
| `gui-memory.test.ts` — AC11 409 `changed_since_read` | drop the `base_hash` comparison in the delete handler |
| `gui-memory.test.ts` — AC11 failed backup deletes nothing | move the unlink before the backup write |
| `gui-memory.test.ts` — AC11 `GET /memory` lists `wright/skills/x.md` | delete the `skills/` listing call in `treeHandler` |
| `brain-skill-propose.test.ts` — AC1 held/denied/withdrawn leave no file | write the body file in `beforeHold` |
| `brain-skill-propose.test.ts` — AC4 no `skills/` after `ensureMemoryFiles` / `ensureAgentFiles` | add `"skills"` as a created folder in `ensureMemoryFiles` |
| `brain-skill-propose.test.ts` — AC5 grants byte-identical | in apply, also write the body into `memory/<agent>/role.md` (or append the tool to the settings file) |
| `console-away.test.ts` — AC10 existing `studio` verbs unchanged | make the new predicate match any `studio` sub-command (drop the `memory` word test) |
| `agents-wright-settings.test.ts` / `brain-memory-propose.test.ts` — AC12 list ends with the new tool; 32-tool list appended | delete `"mcp__kernel__kernel_skill_propose",` from `PROPOSED_ALLOWED_TOOLS`; separately, omit the `PAST_PROPOSED_TOOL_LISTS` append |
| `gui-memory.test.ts` — AC11 `shared/skills/x.md` refused | allow `shared` as the first segment of the three-segment shape in `checkShape` |
| `approvals.test.ts:1429` — `KERNEL_APPLIED_ACTIONS` toEqual (five names) | delete `"mcp__kernel__kernel_skill_propose",` from `KERNEL_APPLIED_ACTIONS` in `store.ts` |
| `approvals.test.ts:1120` — it.each "always" refused for each kernel-applied tool | same deletion from `ALWAYS_HELD_TOOLS` in `policy.ts` |
| `sessions-policy.test.ts:713` — `ALWAYS_HELD_TOOLS` list | delete the new member from `ALWAYS_HELD_TOOLS` |
| `brain.test.ts:326`, `brain-studio-tools.test.ts:202` — brain tool list | drop `skillProposeTool` from `tools: Object.freeze([...])` in `brain/index.ts` |
| `kernel-tools.test.ts:439`, `tools-sdk-list.test.ts:268` and `:169` — kernel MCP tool lists and schema map | same drop in `brain/index.ts` (and, for `:169`, remove the name grammar's `.max(64)` bound) |
| `console-contract.test.ts:217` — route count 39 | delete the `{ method: "DELETE", path: "/memory/file", … }` entry from `CONTRACT_ROUTES` |
| `contract.test.ts` — method set and "DELETE only on `/memory/file`" | add a DELETE entry on another path to `CONTRACT_ROUTES` |
| `agents-settings-upgrade.test.ts` — an unedited 32-tool list upgrades; an owner-edited list is untouched | omit the `PAST_PROPOSED_TOOL_LISTS` append (first); upgrade every list regardless of `isPastProposedList` (second) |
| `kernel-mirror.test.ts:49` — app mirror names the kernel's five tools | delete `mcp__kernel__kernel_skill_propose` from the app's `KERNEL_APPLIED_ACTIONS` mirror |
| `ApprovalsScreen.test.tsx` — a held `kernel_skill_propose` is drawn by `SkillProposalCard` with no Always | delete the skill-card dispatch branch in `ApprovalsScreen.tsx` (second: drop the action from the no-always check) |
| `SkillProposalCard.test.tsx` — AC7 replace diff | render the proposed body only (drop the current-text read) |
| `MemoryScreen.test.tsx` — AC7 delete asks to confirm | call `DELETE /memory/file` without the confirm step |

## Subtask Structure

| # | Title | Acceptance Criteria Subset | Est. Files (modify/create) | Skills | Status |
|---|-------|---------------------------|---------------------------|--------|--------|
| 1 | Kernel: kernel_skill_propose, guide listing, skill paths, GET /memory skills listing and DELETE route, rail deny, proposed list; contract and docs | AC1–AC6, AC7 (kernel routes, tree listing and contract only), AC8, AC9 (kernel), AC10, AC11, AC12 | 31 modify, 3 create | `skills/unit-testing/SKILL.md`, `skills/error-handling/SKILL.md` | LAUNCHABLE |
| 2 | App: skill proposal card and Memory screen skills (open, edit, delete) | AC7, AC9 (app) | 8 modify, 2 create | `skills/unit-testing/SKILL.md`, `skills/frontend-ui/SKILL.md` | BLOCKED (by #1) |

### File Impact Map

| Group | Files to Modify (lines at base) | Files to Create | Confidence |
|-------|----------------|-----------------|------------|
| kernel-tool (1) | `kernel/src/brain/memory-propose.ts` (340 — helpers move out only); `kernel/src/brain/memory.ts` (464 — home of the shared symlink-safe read, extracted from memory-propose); `kernel/src/brain/index.ts` (108); `kernel/src/sessions/policy.ts` (1824 — past the layout threshold; appending is the only home: `ALWAYS_HELD_TOOLS` and the rail's `studio` deny chain live here and must stay together); `kernel/src/approvals/store.ts` (969 — one list member); `kernel/src/approvals/used-key.ts` (58 — comment) | `kernel/src/brain/skill-propose.ts` (the tool) | HIGH |
| kernel-guide (1) | `kernel/src/brain/guide.ts` (343); `kernel/src/brain/context.ts` (316); `kernel/src/playbooks/runs.ts` (974 — one argument at the existing `studioGuide(` call) | `kernel/src/brain/skills.ts` (name grammar, listing) | HIGH |
| kernel-memory-routes (1) | `kernel/src/gui/memory-paths.ts` (148); `kernel/src/gui/memory.ts` (250 — `skills/` level in `treeHandler`, delete handler beside `writeHandler`) | — | HIGH |
| kernel-settings (1) | `kernel/src/brain/settings.ts` (148); `kernel/src/agents/past-tool-lists.ts` (414 — append one list, its documented home) | — | HIGH |
| contract (1) | `app/src/api/contract.ts` (2362 — past the threshold; the one contract file every route must be declared in); `app/src/api/contract.test.ts` (34) | — | HIGH |
| kernel-tests (1) | `kernel/test/brain-guide.test.ts` (410); `kernel/test/gui-memory.test.ts` (500); `kernel/test/brain-memory-propose.test.ts` (562 — the 31→32 length pin only); `kernel/test/console-away.test.ts` (741 — home of the `studio` rail deny cases); `kernel/test/sessions-policy.test.ts` (1626 — one list pin); `kernel/test/approvals.test.ts` (2226 — two list pins); `kernel/test/brain.test.ts` (1374 — one list pin); `kernel/test/brain-studio-tools.test.ts` (725 — one list pin); `kernel/test/kernel-tools.test.ts` (449); `kernel/test/tools-sdk-list.test.ts` (431); `kernel/test/agents-wright-settings.test.ts` (385); `kernel/test/console-contract.test.ts` (route count) | `kernel/test/brain-skill-propose.test.ts` (the tool's own suite) | HIGH (exact pin lines MEDIUM) |
| docs (1) | `docs/architecture/brain.md` (516); `docs/architecture/approvals.md` (336); `docs/DECISIONS.md` (57); `docs/ARCHITECTURE.md` (route table row) | — | HIGH |
| app-approvals (2) | `app/src/screens/approvals/ApprovalsScreen.tsx` (1203 — one dispatch branch beside the `MemoryProposalCard` one); `app/src/screens/approvals/kernel-mirror.ts` (55); `app/src/screens/approvals/kernel-mirror.test.ts` (88); `app/src/screens/approvals/ApprovalsScreen.test.tsx` (1812 — one dispatch case beside the memory proposal case) | `app/src/screens/approvals/SkillProposalCard.tsx`, `app/src/screens/approvals/SkillProposalCard.test.tsx` | HIGH |
| app-memory (2) | `app/src/screens/memory/model.ts` (424); `app/src/screens/memory/MemoryScreen.tsx` (501); `app/src/screens/memory/MemoryViews.tsx` (549); `app/src/screens/memory/MemoryScreen.test.tsx` (1122 — delete flow cases beside the Save cases) | — | MEDIUM |

### Subtask Contracts

```yaml
# Subtask 1
provides:
  - {kind: "file", path: "kernel/src/brain/skill-propose.ts"}
  - {kind: "symbol", path: "kernel/src/brain/skill-propose.ts", name: "SKILL_PROPOSE_REFUSALS"}
  - {kind: "symbol", path: "kernel/src/brain/skills.ts", name: "listSkills"}
  - {kind: "symbol", path: "kernel/src/brain/guide.ts", name: "skills"}
  - {kind: "symbol", path: "kernel/src/sessions/policy.ts", name: "memory_delete_blocked"}
  - {kind: "symbol", path: "kernel/src/approvals/store.ts", name: "mcp__kernel__kernel_skill_propose"}
  - {kind: "symbol", path: "kernel/src/brain/settings.ts", name: "mcp__kernel__kernel_skill_propose"}
  - {kind: "symbol", path: "kernel/src/gui/memory.ts", name: "DELETE"}
  - {kind: "symbol", path: "kernel/src/gui/memory.ts", name: "skills"}
  - {kind: "symbol", path: "app/src/api/contract.ts", name: "MemoryDeleteBody"}
  - {kind: "symbol", path: "app/src/api/contract.ts", name: "/skills/"}
  - {kind: "symbol", path: "app/src/api/contract.ts", name: "DELETE /memory/file"}
  - {kind: "file", path: "kernel/test/brain-skill-propose.test.ts"}
  - {kind: "symbol", path: "docs/architecture/brain.md", name: "Skill proposals"}
  - {kind: "symbol", path: "docs/DECISIONS.md", name: "D52"}
requires: []
lanes:
  - "kernel/src/brain/skill-propose.ts"
  - "kernel/src/brain/skills.ts"
  - "kernel/src/brain/memory-propose.ts"
  - "kernel/src/brain/memory.ts"
  - "kernel/src/brain/index.ts"
  - "kernel/src/brain/guide.ts"
  - "kernel/src/brain/context.ts"
  - "kernel/src/brain/settings.ts"
  - "kernel/src/playbooks/runs.ts"
  - "kernel/src/sessions/policy.ts"
  - "kernel/src/approvals/store.ts"
  - "kernel/src/approvals/used-key.ts"
  - "kernel/src/agents/past-tool-lists.ts"
  - "kernel/src/gui/memory-paths.ts"
  - "kernel/src/gui/memory.ts"
  - "app/src/api/contract.ts"
  - "app/src/api/contract.test.ts"
  - "kernel/test/**"
  - "docs/architecture/brain.md"
  - "docs/architecture/approvals.md"
  - "docs/DECISIONS.md"
  - "docs/ARCHITECTURE.md"
external_requires: []

# Subtask 2
provides:
  - {kind: "file", path: "app/src/screens/approvals/SkillProposalCard.tsx"}
  - {kind: "symbol", path: "app/src/screens/approvals/SkillProposalCard.tsx", name: "SKILL_PROPOSAL_ACTION"}
  - {kind: "file", path: "app/src/screens/approvals/SkillProposalCard.test.tsx"}
  - {kind: "symbol", path: "app/src/screens/approvals/kernel-mirror.ts", name: "mcp__kernel__kernel_skill_propose"}
  - {kind: "symbol", path: "app/src/screens/memory/MemoryScreen.tsx", name: "DELETE"}
requires:
  - {from: "1", kind: "symbol", path: "app/src/api/contract.ts", name: "MemoryDeleteBody"}
  - {from: "1", kind: "symbol", path: "app/src/api/contract.ts", name: "/skills/"}
  - {from: "1", kind: "symbol", path: "kernel/src/gui/memory.ts", name: "skills"}
  - {from: "1", kind: "symbol", path: "kernel/src/approvals/store.ts", name: "mcp__kernel__kernel_skill_propose"}
lanes:
  - "app/src/screens/approvals/**"
  - "app/src/screens/memory/**"
external_requires: []
```

## Parallelism Analysis

- **Batch 1:** Subtask 1
- **Batch 2:** Subtask 2 (after Subtask 1 — needs the contract's `DELETE /memory/file` types and the kernel's `KERNEL_APPLIED_ACTIONS` member its mirror test reads)

### Batch Plan
- **Recommended workers:** 1 (sequential)

## Skill References

| Subtask | Skills |
|---------|--------|
| 1 | `skills/unit-testing/SKILL.md`, `skills/error-handling/SKILL.md` |
| 2 | `skills/unit-testing/SKILL.md`, `skills/frontend-ui/SKILL.md` |

## Risk Assessment

| Risk | Impact | Mitigation |
|------|--------|------------|
| Prior churn (postmortem ledger) on `kernel/src/sessions/policy.ts` (21), `ApprovalsScreen.tsx` (10), `MemoryScreen.tsx` (5), `gui/memory.ts` (3), `guide.ts` (2); recurring `self_heal_churn` and `drain_churn`, with a `self_heal_miss` | HIGH | Keep each edit in those files to the named seam (one list member, one deny line, one dispatch branch); run each touched file's own suite plus the full suites before hand-back; apply the pin mutations above by hand |
| A one-line skill summary is file text inside kernel guide text | MEDIUM | Defuse wrapper tags, one line, clip to 120 characters, read through `O_NOFOLLOW`, at most 4 KiB per file (AC6 pins the defuse) |
| Making `memory-paths.ts` accept a three-segment path could open other depths | MEDIUM | Allow exactly `<folder>/skills/<file>.md`; keep the depth refusal for every other shape and run the real path back through the same shape check (Touched-file invariants) |
| A backup in `skills/` shows on the Memory screen and could be mistaken for a skill | LOW | Its name never matches the skill grammar, so the guide never lists it; the screen shows it as a file the owner may open or delete |
| Feasibility (Phase 2.5): plan needs files outside the requirement's Touches (`context.ts`, `runs.ts`, `settings.ts`, `past-tool-lists.ts`, `app/src/api/contract.ts`, `contract.test.ts`, `docs/ARCHITECTURE.md`, tests) | MEDIUM | Asked once at Phase 6 (`LP-SCOPE`) |
| Feasibility (Phase 2.5): about 33 files | MEDIUM | Split in two (`context-bound`), sequential |
| Load-sensitive kernel tests flake under the full suite | LOW | Re-run the full `npm test` once on a failure in an unrelated file before treating it as caused by this change |

## Configuration
- **Workers:** 1
- **Mode:** sequential (2 subtasks)
- **Estimated batches:** 2
- **Split reason:** context-bound
- **Base Branch:** main

## Owed live check (not run by this item)
A live check on the owner's install (Wright proposes a skill after a task that worked, the owner approves it, the file appears under Memory, and the next session's guide lists it) is owed; it needs the app and the owner. Ship the code; record the live check as owed in `docs/architecture/brain.md` honest limits.

## Handoff
```
/supervisor job: .supervisor/jobs/pending/2026-12-01-agent-proposes-a-skill-owner-approves.md
```

## Owner note at save (LP-SAVE-NOTE, 2026-12-01)
- The rail deny in AC10 covers every `studio memory …` form (every subcommand, not only delete). The owner accepts this broader deny; D52 (AC8) states it.

## Plan Review: PASS (attempt 3/3)
- Attempt 1 FAIL (HIGH: no subtask owned the `GET /memory` `skills/` listing), and attempt 2 PASS with 2 MEDIUM (app touched-file invariants, list-pin mutation rows). Each issue was fixed before the next review.
- LOW (File Impact Map, carried as a note): `kernel/test/agents-settings-upgrade.test.ts` (577 lines) is pinned in Touched-file invariants and Pin mutations but missing from the kernel-tests group's Files to Modify; Subtask 1's `kernel/test/**` lane covers it.
- Routed seat: `seat_routing plan_reviewer provider=grok reason=lens_unparseable` (all three attempts fell back to the Claude reviewer).

## Owner note (binding, Tony on the owner's behalf, 2026-12-01, at LP-SAVE-NOTE)

The broader rail deny is accepted: AC10's `memory_delete_blocked` denies every `studio memory …` from a session (any subcommand, not only delete). State that breadth in D52. The PR body lists the owner's LP-CLARIFY conditions (rail deny, 0600 backup path in `memory_updated`, Wright's proposed list the wa-f way) and where each is pinned.

## Outcome
- **Status:** completed
- **Completed:** 2026-11-30T23:59:24Z
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/342
- **Branch:** feature/agent-proposes-a-skill-owner-approves
- **Files changed:** 52
- **Heal loop ran:** true
- **Heal decision:** PASS
- **Heal iterations:** 2
- **Red team advisory:** disabled
- **Until-mergeable dispatched:** false
- **Test guard:** armed
- **Summary:** kernel_skill_propose (always held, kernel-applied; owner's Allow once writes memory/<agent>/skills/<name>.md), each agent's guide lists its own skills, GET /memory lists skills, owner-only DELETE /memory/file with a 0600 backup, add-only memory_delete_blocked rail deny, Wright's proposed list updated the wa-f way, D52 docs; app skill proposal card and Memory screen skill open/edit/delete. Phase 4.5: 3 review rounds, 2 fix rounds (6 MEDIUM fixed), round 3 PASS; 5 LOW dismissed. Risk classification high (size, auth/token/migration content); red-team lens disabled. Twin conformance: 2 advisory (intentional D52 supersessions). Drain skipped (config auto_review false).

## Not verified
- **live owner flow: propose, approve, file under Memory, next guide lists it** — owed live check, needs the running app and the owner (subtask 1)
- **Electron main process calling DELETE /memory/file from the Memory screen** — the screen is subtask 2; only the app typecheck and contract tests ran (subtask 1)
- **built Electron app: Approvals skill card and Memory delete against the real kernel** — no e2e run; unit tests use the fake bridge (subtask 2)
- **chat thread approval card for kernel_skill_propose** — out of lane at subtask 2; fixed in heal iteration 1 (subtask 2)
