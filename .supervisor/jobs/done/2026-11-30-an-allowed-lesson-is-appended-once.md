# Supervisor Job: An allowed lesson is appended once, whichever session of the same agent repeats it

## Environment
- **Project:** ~/orca/workspaces/loomwright-studio/starfish-clone
- **CLAUDE.md:** ✓ Found (fresh)
- **Git:** clean (0 files), branch: main
- **GitHub CLI:** ✓ Authenticated
- **Blockers:** 0 | **Warnings:** 1 (source requirement is under gitignored `.supervisor/*`, so its provenance is unverified)
- **Source requirement:** .supervisor/requirements/triage-2026-11-30/2026-11-30-010000-an-allowed-lesson-is-appended-once.md
- **Base commit:** 86a787d70929e1d5a1f35567a0c7ca63013b7a16

## Feasibility

| # | Check | Verdict | Detail |
|---|-------|---------|--------|
| 1 | Tech Stack Compatibility | GO | Strict TypeScript kernel + vitest; no new stack |
| 2 | Dependency Availability | GO | No new dependency; `approvals.requesting_agent` column already exists (`kernel/src/approvals/store.ts` INSERT) |
| 3 | Architecture Fit | GO | Kernel mechanism only (invariant 1); stays in the shared `approvals/used-key.ts` rule module |
| 4 | Scope vs Supervisor Capability | GO | 5 files, one coherent change; single-agent default |
| 5 | Hard Blockers | GO | None; all five files exist and are inside the requirement's Touches |

**Overall Verdict:** GO

## Task
**Goal:** Make `kernel_memory_propose`'s `idempotency_key` check cover every session of the same agent, so a repeat of an allowed proposal from a second session (such as the continued session an approval's decision starts) is refused before any hold and never appends the entry twice.

**Problem Statement:**
The owner needs an allowed lesson to land in `memory/<agent>/<file>.md` once, because a duplicate entry pollutes the agent's context and asks the owner to decide the same thing twice.
Currently, `idempotencyKeyUsed` (`kernel/src/approvals/used-key.ts`) matches only `requesting_session`, so the same agent's same key from another session is held as a new approval and, if allowed, appended again (documented in `docs/architecture/brain.md` honest limits and pinned by `kernel/test/brain-memory-propose.test.ts` "another session's same key is held"). Finding 1 (Key 92a80e71) re-verified on `main` 86a787d7: it reproduces (the pin asserts it).
Success looks like: the second-session repeat is refused `idempotency_key_used` with nothing held and nothing appended; a new key still asks; another agent's same key is unaffected; a same-session retry is refused exactly as today (same message).

**Chosen option for AC2 (the implementer records why in `docs/architecture/brain.md`):** refuse before any hold, using the existing reason `idempotency_key_used`. Reason to record: it reuses the existing refusal token and pre-hold seam, so the owner is never asked a question whose only safe answer is a no-op, and the apply path (`applyOnApproval`) stays unchanged.

## Acceptance Criteria
- [ ] F1. Given `main` at 86a787d7, when the existing pin "another session's same key is held" in `kernel/test/brain-memory-propose.test.ts` is read, then Finding 1 (Key 92a80e71) is confirmed reproducing, and `docs/evidence/wa-f-memory-proposals.md` records that it was re-verified on 86a787d7 (what was checked: the per-`requesting_session` query in `used-key.ts` and that pin) and that this change fixes it.
- [ ] AC1. Given Wright's session 1 proposed with key `k1` and the owner allowed it (entry appended once, one `memory_updated`), when a second session of the same agent (`h.session("wright")`) calls `kernel_memory_propose` with the same `idempotency_key` `k1`, then the call is denied before any hold, the approval count is unchanged, the memory file is byte-for-byte unchanged and there is still exactly one `memory_updated` event. This test replaces the old "another session's same key is held" assertion (which pins the opposite on base 86a787d7, so the new assertion fails on base), and `docs/evidence/wa-f-memory-proposals.md` names the test and records that its assertion fails on 86a787d7 (the old code holds it as approval 3).
- [ ] AC2. Given that second-session repeat, when it is checked, then it is refused before the hold with the existing reason `idempotency_key_used` (no new refusal token; `MEMORY_PROPOSE_REFUSALS` unchanged), with a one-line message that is true for a cross-session repeat (says the key was already used by this agent, not "in this session"); `docs/architecture/brain.md` states this choice (refuse before hold, not hold-and-no-op) and why.
- [ ] AC3a. Given a session of the same agent, when it proposes with a new key, then it is held (asks the owner).
- [ ] AC3b. Given Wright used key `k1`, when crew member `mason` proposes with key `k1`, then it is held (another agent is not affected).
- [ ] AC3c. Given a same-session retry with a used key, when it is checked, then it is refused with today's exact text `kernel_memory_propose: idempotency_key_used: this idempotency_key was already used for a request in this session; use a new key to ask the owner again (nothing was held for the owner)` (the existing pin unchanged).
- [ ] AC3d. Given `kernel_agent_create` / `kernel_agent_update` (`kernel/src/agents/charter-tools.ts`), when they check a key, then they keep today's per-session rule: `idempotencyKeyUsed`'s signature and query are unchanged.
- [ ] AC4. Given the change, when `docs/architecture/brain.md`'s Honest-limits bullet ("A memory proposal's `idempotency_key` check covers one session only (wa-f)"), its kernel_memory_propose paragraph, `kernel/src/brain/memory-propose.ts`'s header comment and `kernel/src/approvals/used-key.ts`'s header comment are read, then each says what the code now does (per agent for `kernel_memory_propose`, per session for the charter tools), and none still claims a repeat from another session of the same agent is held or appended again.
- [ ] AC5. Given the change, when `cd kernel && npm ci && npm test` and `bash scripts/check-docs.sh` run, then both pass.

## Touched-file invariants

> Grounded at base `86a787d70929e1d5a1f35567a0c7ca63013b7a16`. Every worker re-checks the entries for the files in its lanes before hand-back.

- **`kernel/src/approvals/used-key.ts`** — keep: the import rule `This module imports only a type, so the \`studio\` CLI can load every feature` (only `import type { Store }`); keep the token `export const IDEMPOTENCY_KEY_USED = "idempotency_key_used";` and the existing `export function idempotencyKeyUsed(store: Store, sessionId: number, fullName: string, key: string): boolean` with its `requesting_session = ?` query unchanged (consumer: `kernel/src/agents/charter-tools.ts` calls `idempotencyKeyUsed(ctx.store, ctx.sessionId, fullName, key)`); keep `IDEMPOTENCY_KEY_USED_MESSAGE` text unchanged (charter tools and the same-session pin use it). reuse: the same `json_extract(payload_json, '$.tool')` / `json_extract(payload_json, '$.input.idempotency_key')` matching for the new agent-scoped helper `idempotencyKeyUsedByAgent(store, agent, fullName, key)`, which matches `requesting_agent = ?` (the column `approvals` already stores via `agentOf(request.agent)` in `kernel/src/approvals/store.ts`).
- **`kernel/src/brain/memory-propose.ts`** — keep: the agent comes from the session, never the input (`ctx.sessions.getSession(ctx.sessionId)?.agent`), and `agentRefusal` runs before any key check; keep the same-session check first, unchanged: `idempotencyKeyUsed(ctx.store, ctx.sessionId, MEMORY_PROPOSE_FULL_NAME, a.idempotency_key)` returning `holdRefusal(refused(IDEMPOTENCY_KEY_USED, IDEMPOTENCY_KEY_USED_MESSAGE))`; add the agent-scoped check right after it on one line containing `idempotencyKeyUsedByAgent(ctx.store`, refusing with `IDEMPOTENCY_KEY_USED` and a new agent-scope message; keep the import allow-list in the header (`so it imports only` … `../approvals/used-key.js`) — import only from `../approvals/used-key.js`; `proposeOnApproval` and `MEMORY_PROPOSE_REFUSALS` unchanged. pinned by: `kernel/test/brain-memory-propose.test.ts` (`expect(MEMORY_PROPOSE_REFUSALS).toContain("idempotency_key_used");`).
- **`kernel/test/brain-memory-propose.test.ts`** — keep: the gate-level harness (`boot()`, `h.session(...)`, `h.decide(1)`, `h.approvalCount()`, `h.memoryEvents()`), never the real SDK; keep the same-session exact-text pin `"kernel_memory_propose: idempotency_key_used: this idempotency_key was already used for a request in this session; use a new key to ask the owner again (nothing was held for the owner)"`; change only the block under `// Per session: another session's call with the same key is held.` (it flips to refused) and add the AC3b `h.session("mason")` case (crew `mason` is already used in this file).

## Pin mutations

| Pin | Mutation (one line, applied to the code the pin protects) |
|-----|-------------------------------------------------------------|
| `kernel/test/brain-memory-propose.test.ts` — AC1: second session of the same agent with an allowed key is refused, nothing held or appended (replaces "another session's same key is held") | delete `idempotencyKeyUsedByAgent(ctx.store` in `kernel/src/brain/memory-propose.ts` |
| `kernel/test/brain-memory-propose.test.ts` — AC3b: `mason`'s same key as Wright's is held | flip `requesting_agent = ?` → `requesting_agent <> ?` in `kernel/src/approvals/used-key.ts` |
| `kernel/test/brain-memory-propose.test.ts` — AC3c: same-session retry keeps today's exact message | delete `idempotencyKeyUsed(ctx.store, ctx.sessionId, MEMORY_PROPOSE_FULL_NAME` in `kernel/src/brain/memory-propose.ts` |

## Subtask Structure

| # | Title | Acceptance Criteria Subset | Est. Files (modify/create) | Skills | Status |
|---|-------|---------------------------|---------------------------|--------|--------|
| 1 | Agent-scoped idempotency key for kernel_memory_propose, docs and pins | all | 5 modify, 0 create | `skills/unit-testing/SKILL.md` | LAUNCHABLE |

### File Impact Map

| Group | Files to Modify (lines at base) | Files to Create | Confidence |
|-------|----------------|-----------------|------------|
| kernel | `kernel/src/approvals/used-key.ts` (33) — home of the new agent-scoped helper (the existing shared idempotency-key module); `kernel/src/brain/memory-propose.ts` (338) | — | HIGH |
| tests | `kernel/test/brain-memory-propose.test.ts` (540 — the single test file for this tool; the changes edit and extend the existing "a reused idempotency_key is refused before the hold" describe, no new responsibility) | — | HIGH |
| docs | `docs/architecture/brain.md` (516 — the doc that owns wa-f; edits existing paragraph and Honest-limits bullet, no new section); `docs/evidence/wa-f-memory-proposals.md` (81) | — | HIGH |

### Subtask Contracts

```yaml
# Subtask 1
provides:
  - {kind: "symbol", path: "kernel/src/approvals/used-key.ts", name: "idempotencyKeyUsedByAgent"}
  - {kind: "symbol", path: "kernel/src/brain/memory-propose.ts", name: "idempotencyKeyUsedByAgent"}
  - {kind: "file", path: "kernel/test/brain-memory-propose.test.ts"}
  - {kind: "file", path: "docs/architecture/brain.md"}
  - {kind: "file", path: "docs/evidence/wa-f-memory-proposals.md"}
requires: []
lanes:
  - "kernel/src/approvals/used-key.ts"
  - "kernel/src/brain/memory-propose.ts"
  - "kernel/test/brain-memory-propose.test.ts"
  - "docs/architecture/brain.md"
  - "docs/evidence/wa-f-memory-proposals.md"
external_requires: []
```

## Parallelism Analysis

single-agent (no fan-out)

### Batch Plan
- **Recommended workers:** 1

## Skill References

| Subtask | Skills |
|---------|--------|
| 1 | `skills/unit-testing/SKILL.md` |

## Risk Assessment

| Risk | Impact | Mitigation |
|------|--------|------------|
| An agent that reuses a generic key (e.g. `k1`) in an unrelated later conversation is refused for a genuinely new lesson | LOW | The refusal message tells it to use a new key; nothing is lost, the owner is never asked twice. Record this trade-off in the brain.md Honest-limits bullet |
| Changing `IDEMPOTENCY_KEY_USED_MESSAGE` or `idempotencyKeyUsed` would silently change the charter tools (`kernel_agent_create` / `kernel_agent_update`) | MEDIUM | Add a new helper and a new message constant; leave both existing exports byte-identical (AC3d, Touched-file invariants) |
| Load-sensitive kernel tests (recent #331/#333/#334 fixes) flake under the full suite | LOW | Re-run the full `npm test` once on a failure in an unrelated file before treating it as caused by this change |
| `charter-tools.ts`'s comment "shared with `kernel_memory_propose`" stays true (same module) but does not mention the per-agent variant | LOW | Out of Touches; do not edit it. The used-key.ts header states both scopes |

## Configuration
- **Workers:** 1
- **Mode:** single-agent
- **Estimated batches:** 1
- **Base Branch:** main

## Handoff
```
/supervisor job: .supervisor/jobs/pending/2026-11-30-an-allowed-lesson-is-appended-once.md
```

## Plan Review: PASS (attempt 1/3)
- LOW (Acceptance Criteria, below the MEDIUM fix floor — carried as a note): AC2's new agent-scope message has no pin. In the AC1 test, also assert the second-session reason starts with `kernel_memory_propose: idempotency_key_used: ` and does not contain `in this session`.

## Outcome
- **Status:** completed
- **Completed:** 2026-11-30T16:15:00Z
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/335
- **Branch:** feature/an-allowed-lesson-is-appended-once
- **Files changed:** 5
- **Heal loop ran:** true
- **Heal decision:** PASS
- **Heal iterations:** 0
- **Red team advisory:** disabled
- **Until-mergeable dispatched:** false
- **Test guard:** armed
- **Summary:** kernel_memory_propose now refuses a reused idempotency_key from any session of the same agent before any hold (idempotency_key_used, "by this agent" message) via new idempotencyKeyUsedByAgent; per-session check and charter tools unchanged; pin flipped, mason case added, brain.md and wa-f evidence updated. npm test 5660/0, tsc clean, check-docs OK; 3 pin mutations red by hand (script runner unsupported); Phase 4.5 code-reviewer PASS with 0 issues; required CI green.

## Not verified
- **A live continued-session repeat on the owner's install (resume via continueFrom / replay after a decision)** — covered only through the gate-level harness with h.session; no live SDK session run (subtask 1)
