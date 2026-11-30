# Supervisor Job: The owner picks Draft or Live on the one enable approval card (23c, option A)

## Environment
- **Project:** ~/orca/workspaces/loomwright-studio/starfish-clone
- **CLAUDE.md:** ✓ Found (fresh)
- **Git:** clean (0 files), branch: main
- **GitHub CLI:** ✓ Authenticated
- **Blockers:** 0 | **Warnings:** 0
- **Source requirement:** .supervisor/requirements/phase-8-23/2026-11-16-224200-c-live-mode-is-reachable-without-a-second-round.md
- **Base commit:** d5906bdedabcabc22e38b23d0214292f128bd72b

## Feasibility

| # | Check | Verdict | Detail |
|---|-------|---------|--------|
| 1 | Tech Stack Compatibility | GO | Strict TypeScript kernel (zod, better-sqlite3, vitest) and React app; no new library |
| 2 | Dependency Availability | GO | Nothing new: `z` and the app's `Button`/`Dialog` components already exist |
| 3 | Architecture Fit | GO | The approve route already carries one owner-only field into a kernel-applied action (`owner_grant`, item 21b, `kernel/src/approvals/store.ts` `OWNER_GRANT_ACTIONS`); the Draft/Live choice rides the same seam into `kernel_playbook_enable`'s `applyOnApproval` |
| 4 | Scope vs Supervisor Capability | GO | 10 modify + 3 create = 13 files including tests and docs, est. ~650 changed lines; one coherent seam (route → decision → applier → enable write → card), so one worker |
| 5 | Hard Blockers | CAUTION | None in code. The plan needs 3 files outside the requirement's `## Touches` (2 new tests, 1 new app component) — asked once at Phase 6 (`LP-SCOPE`) |

**Overall Verdict:** CAUTION

## Task
**Goal:** One owner decision — the Draft / Live choice on the `kernel_playbook_enable` approval card, Draft preselected — reaches an enabled playbook in the mode the owner chose, after the one dry run the enable already requires, with no second version, dry run or approval.

**Problem Statement:**
The owner needs to turn a dry-run playbook on in live mode with one approval, because today each live playbook costs two dry runs (about 126k–190k Sonnet tokens each) and two enable approvals (walk step 1, 2026-11-16: approvals 47+48, 49+50).
Currently, an agent's `mode: live` is refused `live_mode_owner_only` with a message naming the `studio playbooks set <id> mode live` CLI command (`kernel/src/playbooks/store.ts`, `checkPolicyValue`), the owner's `set mode live` is accepted only on an `enabled` playbook and stored as the next version (back to `draft`: a second dry run and enable), and the enable card shows `mode` but cannot change it. Wright relayed the CLI command to the owner twice.
Success looks like: the enable card offers Draft / Live (Draft preselected); Allow once with Live enables the playbook at the approved version with `mode = 'live'`, `mode_set_by = 'owner'`, in the decision's transaction, with no new version; every existing enable check still runs first; and no agent-visible text names a `studio` command for Live.

**Owner decision (binding, 2026-11-30):** option A. Rejected: (B) Wright proposing `mode: live` in the draft; (C) setting Live on an enabled playbook without a new version. The owner's `set mode live` path (`live_needs_enable`, next version) is NOT changed by this item.

## Design decisions
- decision: Where the card's Draft / Live control lives (T2: the File Impact Map creates `app/src/screens/approvals/EnableModeChoice.tsx`)
  chosen: a new small module `EnableModeChoice.tsx` (a labelled native radio group — `<fieldset>` + `<legend>` + two `<input type="radio">`, the idiom `app/src/screens/integrations/RepoPolicyCard.tsx` already uses), exporting the component and its Live explanation text, rendered by `ApprovalDetail` only for a pending enable approval
  rejected: inline in `ApprovalsScreen.tsx` (the `role="radiogroup"` button idiom of `app/src/screens/playbooks/PlaybookDetail.tsx`) — reversibility partial: grows a 1127-line file past the Module layout threshold
  rejected: a new UI dependency — not in the manifest, blast radius beyond the map
  evidence: `grep -rl 'radiogroup\|type="radio"' app/src` → `PlaybookDetail.tsx`, `RepoPolicyCard.tsx`, `NewCrewMember.tsx`; no shared radio component under `app/src/components/`; `wc -l app/src/screens/approvals/ApprovalsScreen.tsx` → 1127
  revisit when: a third approval card needs a choice control (then extract a shared `components/` radio group)
  status: confirmed

## Acceptance Criteria
- [ ] AC1. Given a pending `kernel_playbook_enable` approval on the Approvals screen, when the owner opens it, then the card shows a Draft / Live choice with Draft preselected, a sentence saying what Live means (the playbook acts for real: its outward calls go through the approval gate instead of being recorded as drafts) visible before Live is chosen, and both options reachable and selectable by keyboard (Tab into the group, arrow keys between options); Live is selected only by the owner's own click or key, never by default or by anything the approval's payload or display says. While focus is on a Draft/Live radio, the screen's decision keys A, ⇧A and D do nothing (the existing `isEditableTarget(event.target)` early return in `ApprovalsScreen.tsx`, unchanged; `app/src/commands/keyboard.ts` is not edited): the owner decides with the Allow once button, or with A after focus leaves the group. When the held playbook's current `mode` (the screen's `playbooks` listing) is already `live` (an earlier owner `set mode live`), the card instead says it is already Live, shows no choice, and Allow once sends `{decision}` alone (as today).
- [ ] AC2. Given a held enable whose current version has a `done` dry run, when the owner Allows once with Live, then in the decision's one transaction the playbook is `enabled` at the version the owner saw with `mode = 'live'` and `mode_set_by = 'owner'`, `version` unchanged and no `playbook_updated` event or `playbook_versions` row written, the `playbook_enabled` event carries `mode: "live"`, the `approval_decided` event carries `mode: "live"` only when the apply was applied, and the agent's applied sentence says it was enabled live; and when the owner Allows once with Draft (the default: no `mode`, or `mode: "draft"`), then the row, events and applied sentence are byte-identical to today's.
- [ ] AC3. Given any of today's enable refusals at apply time (`not_found`, `crew_cannot_draft`, `not_owner`, `turned_off_by_owner`, `not_draft`, `version_changed`, `no_dry_run`, `playbook_looser_than_repo`, `no_target_repo`, `target_repo_not_reachable`, `charter_gap`), when the owner Allows once with Live, then the enable is refused exactly as today and `mode`, `mode_set_by` and the status are unchanged (a refused enable sets no mode).
- [ ] AC4. Given an agent, when it creates or updates a playbook with `mode: live`, then it is still refused `live_mode_owner_only` with nothing written; when `kernel_playbook_enable`'s held input carries a `mode` key, then the applier's parse drops it and the enable is Draft (the tool's shape has no `mode`); when the approve body carries `mode: "live"` with `decision: "always"`, then the decision is refused `400 invalid_approval` and nothing is decided (the owner-mode check in `decideApproval` runs before `alwaysRefusal`, so this is never the `409 always_not_supported` an `always` without `mode` still gets).
- [ ] AC5. Given any refusal or tool description an agent sees about Live (`live_mode_owner_only`'s message, `kernel_playbook_enable`'s description), when it is read, then it names no `studio` CLI command and points to the enable card's Live choice or the playbook page's Draft/Live control.
- [ ] AC6. Given `POST /approvals/:id/approve`, when the body carries `mode` that is not `"draft"` or `"live"`, then the route answers `400 invalid_body` and nothing is decided or enabled; when it carries a valid `mode` on an approval that is not a held `kernel_playbook_enable`, or with `decision: "always"`, then `400 invalid_approval` and nothing is decided; and the app's `ApproveBody` in `app/src/api/contract.ts` declares `mode?: "draft" | "live"` matching the route.
- [ ] AC7. Given the PR, when `docs/DECISIONS.md` is read, then it has a new row `| D50 |` recording option A (rejected B and C, supersedes nothing it does not name); `docs/architecture/approvals.md` documents the `mode` body field (Deciding table, refusals, `approval_decided` audit row) and `docs/architecture/playbooks.md` documents the enable-with-Live path (§Enabling and the `mode` bullet), each matching the code.
- [ ] AC8. Given the change, when `cd kernel && npm ci && npm test`, `cd app && npm run typecheck`, `cd app && npm test`, and `bash scripts/check-docs.sh` run, then all pass.

## Scope widening
- app/src/screens/approvals/EnableModeChoice.test.tsx
- app/src/screens/approvals/EnableModeChoice.tsx
- kernel/test/playbooks-enable-live.test.ts
- accepted: LP-SCOPE 2026-12-01
- owner note (verbatim, LP-SCOPE answer): "Keep Tony's decision binding: Draft is preselected, Live is only an explicit owner pick on the one enable card, and the dry run still runs before anything goes live. Pin each with a kernel test, and record the decision in docs/DECISIONS.md."

## Touched-file invariants

> Grounded at base `d5906bdedabcabc22e38b23d0214292f128bd72b`. Every worker re-checks the entries for the files in its lanes before hand-back.

- **`kernel/src/playbooks/enable.ts`** — keep: the tool's shape takes no mode: `enable_anyway: z.boolean().optional() }`; keep the check order in `enableApproved` ending with `throw new EnableRefused("no_dry_run"` … `charterGap` before the one write; keep the Draft applied sentence byte-identical: `The kernel enabled playbook`; reuse: the one write `enablePlaybook(store, { id: row.id, version: row.version, sessionId: p.sessionId, approvalId: approval.id }, p.now);` (extend its params with the owner's mode, never a second write path); mirror: `AppliedApproval` in `kernel/src/approvals/store.ts` (the owner's mode arrives on `ctx.approval`, never from the held input); fired by: `approvalApplierOf` in `kernel/src/tools/server.ts` (`const parsed = z.object(t.shape).safeParse(input ?? {});` strips unknown keys); pinned by: `kernel/test/approvals.test.ts`, `kernel/test/playbooks-foundation.test.ts`, `kernel/test/playbooks-target-repo.test.ts` (`The kernel enabled playbook`).
- **`kernel/src/playbooks/store.ts`** — keep: the code and prefix `"live_mode_owner_only: only the owner can set mode live` (only the parenthesised CLI hint is replaced); keep the owner's set path as is: `if (field === "mode" && value === "live" && !unchanged && row.status !== "enabled")` (option C rejected); keep `enablePlaybook`'s guarded update `AND status IN ('draft', 'disabled')` and its event `appendEvent(store, "playbook_enabled"`, and never call `writeVersion` from it (no new version); pinned by: `kernel/test/integrations-foundation.test.ts` (`live_mode_owner_only: /`), `kernel/test/phase-8-foundation.test.ts`, `kernel/test/playbooks-drafts-poll.test.ts`.
- **`kernel/src/approvals/routes.ts`** — keep: a malformed decision is `invalid_body`: `return decision === "once" || decision === "always" ? decision : undefined;`; reuse: the body-field reader idiom of `function ownerGrantOf(body: unknown)` and the approve-only read `const owner = approve ? ownerGrantOf(req.body) : {};` (deny reads no `mode`); mirror: the header comment's body line `owner_grant?: {kind: "jira" | "clickup", tools: [...]}` gains `mode?: "draft" | "live"`, and `app/src/api/contract.ts` `export interface ApproveBody {`.
- **`kernel/src/approvals/store.ts`** — keep: every body-field problem is checked before any write: `an owner_grant is checked before a single write`; the new owner-mode problem check runs inside the transaction right after the `approval_not_pending` check and BEFORE `if (decision === "always") {` (so `mode` + `always` is `invalid_approval`, 400), while `owner_grant`'s check keeps its place after it — to name the held tool there, move the read-only `const requested = requestedEvent(store, id);` / `railCallOf` reads above the `always` block (they write nothing), or check `decision !== "once"` before `always` and the tool after it; record the owner's field only when applied: `const granted = ownerGrant !== undefined && record !== undefined && "applied" in record`; reuse: `export const OWNER_GRANT_ACTIONS` as the pattern for a one-tool allow-list naming `"mcp__kernel__kernel_playbook_enable"`; depended on by: `kernel/src/brain/memory-propose.ts` (System Twin) — every new field on `DecisionInput` / `AppliedApproval` is optional, so its applier is unchanged.
- **`app/src/api/contract.ts`** — mirror: `export interface ApproveBody {` must match the route (AC6).
- **`app/src/screens/approvals/ApprovalsScreen.tsx`** — keep: the body built as `body: ownerGrant === undefined ? { decision } : { decision, owner_grant: ownerGrant }` stays exactly `{ decision }` for every approval but an enable with Live chosen; keep the decision keys `kbd="A" aria-keyshortcuts="A"` and the key handler's `if (isComposingKey(event) || isEditableTarget(event.target)) return;` unchanged (keys do nothing while a radio has focus, AC1); reuse: the per-approval state map + ref idiom `const ownerGrantsRef = useRef(ownerGrants);` for the chosen mode (reset to Draft per approval).

## Pin mutations

| Pin | Mutation (one line, applied to the code the pin protects) |
|-----|-------------------------------------------------------------|
| `kernel/test/playbooks-enable-live.test.ts` — Allow once with Live sets `mode` live, `mode_set_by` owner, same version | delete the `mode = ?` / `mode_set_by` update the change adds inside `enablePlaybook` in `kernel/src/playbooks/store.ts` |
| `kernel/test/playbooks-enable-live.test.ts` — Live with no done dry run is refused `no_dry_run` and mode stays draft | delete `if (latestDryRun(store, row.id, row.version) === null)` in `kernel/src/playbooks/enable.ts` |
| `kernel/test/playbooks-enable-live.test.ts` — Live on a version edited since the hold is refused `version_changed` and mode stays draft | delete `if (editedSince(store, row.id, approval.requestedEventId)) {` in `kernel/src/playbooks/enable.ts` |
| `kernel/test/playbooks-enable-live.test.ts` — `mode` with `decision: "always"` is `400 invalid_approval` (not 409), on a non-enable approval `invalid_approval`, nothing decided | delete the owner-mode problem check the change adds in `decideApproval` in `kernel/src/approvals/store.ts` |
| `kernel/test/playbooks-enable-live.test.ts` — route answers 400 `invalid_body` for `mode: "LIVE"` | flip the accepted mode values in the route's new `mode` reader to also accept any string |
| `kernel/test/playbooks-enable-live.test.ts` — `live_mode_owner_only` message names no `studio` command | flip the replaced hint back to `(studio playbooks set <id> mode live)` in `kernel/src/playbooks/store.ts` |
| `app/src/screens/approvals/EnableModeChoice.test.tsx` — Draft is preselected | flip the component's initial/checked value from `draft` to `live` in `app/src/screens/approvals/EnableModeChoice.tsx` |
| `app/src/screens/approvals/ApprovalsScreen.test.tsx` — (userEvent) choosing Live then clicking Allow once posts `{decision: "once", mode: "live"}` | delete the `mode` spread the change adds to the approve body in `app/src/screens/approvals/ApprovalsScreen.tsx` |
| `app/src/screens/approvals/ApprovalsScreen.test.tsx` — Allow once with Draft (default) posts exactly `{decision: "once"}` | flip the change's conditional `mode` spread to always spread the chosen mode (Draft then posts `mode: "draft"`) in `app/src/screens/approvals/ApprovalsScreen.tsx` |
| `app/src/screens/approvals/ApprovalsScreen.test.tsx` — pressing A while a Draft/Live radio has focus sends nothing | flip `if (isComposingKey(event) \|\| isEditableTarget(event.target)) return;` → `if (isComposingKey(event)) return;` in `app/src/screens/approvals/ApprovalsScreen.tsx` (mutation probe only; the file's line stays unedited) |
| `app/src/screens/approvals/ApprovalsScreen.test.tsx` — a held enable whose playbook is already `live` shows "already Live", no radio, and Allow once posts `{decision: "once"}` | delete the change's already-live branch in `ApprovalDetail` in `app/src/screens/approvals/ApprovalsScreen.tsx` |

## Subtask Structure

| # | Title | Acceptance Criteria Subset | Est. Files (modify/create) | Skills | Status |
|---|-------|---------------------------|---------------------------|--------|--------|
| 1 | Draft/Live on the enable card: route → decision → applier → enable write → card, docs and D50 | all | 10 modify, 3 create | `skills/unit-testing/SKILL.md`, `skills/frontend-ui/SKILL.md`, `skills/error-handling/SKILL.md` | LAUNCHABLE |

### File Impact Map

| Group | Files to Modify (lines at base) | Files to Create | Confidence |
|-------|----------------|-----------------|------------|
| kernel: decision carries the owner's mode | `kernel/src/approvals/routes.ts` (117) — parse `mode`; `kernel/src/approvals/store.ts` (912 — the single authority for a decision and its owner-only fields: `DecisionInput`/`AppliedApproval` gain an optional owner mode, a problem check beside `ownerGrantProblem`, recorded on `approval_decided` only when applied) | `kernel/test/playbooks-enable-live.test.ts` | HIGH |
| kernel: enable applies it | `kernel/src/playbooks/enable.ts` (656 — `applyOnApproval`/`enableApproved` are the one enable path; passes `ctx.approval`'s mode through, applied sentence, tool description); `kernel/src/playbooks/store.ts` (890 — `enablePlaybook` is the one enable write: sets `mode`/`mode_set_by` in its transaction, `playbook_enabled` gains `mode`; `live_mode_owner_only` text) | — | HIGH |
| app: card choice | `app/src/api/contract.ts` (2297 — the one API contract: `ApproveBody.mode`); `app/src/screens/approvals/ApprovalsScreen.tsx` (1127 — only the wiring: per-approval chosen mode state and the body spread; the control itself lives in the new module); `app/src/screens/approvals/ApprovalsScreen.test.tsx` (1536 — the body-sent cases need this file's screen + fetch harness, `describe("decisions"`) | `app/src/screens/approvals/EnableModeChoice.tsx`, `app/src/screens/approvals/EnableModeChoice.test.tsx` | HIGH |
| docs | `docs/DECISIONS.md` (55), `docs/architecture/approvals.md` (319), `docs/architecture/playbooks.md` (152) | — | HIGH |

> **Validator-owned surfaces:** `bash scripts/check-docs.sh` (AC8) scans relative links in `docs/`, duplicate `| D<n> |` numbers in `docs/DECISIONS.md` (the new row is `D50`; `D49` is the last at base) and CLAUDE.md's table paths — all within the docs group above.

### Blast-Radius / Impact Prediction

| Touched Subsystem | Depends On (`DEPENDS_ON`) | Depended-on-by — derived dependents (`DEPENDED_ON_BY`) | Source Contract | Incident History |
|-------------------|---------------------------|-------------------------------------------------------|-----------------|------------------|
| `kernel/src/approvals/store.ts` | — | `kernel/src/brain/memory-propose.ts` | — | — |

**Predicted ripple beyond directly-touched files:** `kernel/src/brain/memory-propose.ts` (another kernel-applied action's applier; unaffected while the new fields stay optional). Not modified, noted: the Chat inline approval card (`app/src/screens/chat/cards.tsx`) keeps sending `{ decision }`, so an enable allowed from Chat is Draft, as today.

## Subtask Contracts

```yaml
# Subtask 1
provides:
  - {kind: "file", path: "app/src/screens/approvals/EnableModeChoice.tsx"}
  - {kind: "symbol", path: "app/src/screens/approvals/EnableModeChoice.tsx", name: "EnableModeChoice"}
  - {kind: "file", path: "app/src/screens/approvals/EnableModeChoice.test.tsx"}
  - {kind: "file", path: "kernel/test/playbooks-enable-live.test.ts"}
  - {kind: "symbol", path: "app/src/api/contract.ts", name: "ApproveBody"}
  - {kind: "symbol", path: "kernel/src/approvals/store.ts", name: "AppliedApproval"}
  - {kind: "symbol", path: "kernel/src/playbooks/store.ts", name: "enablePlaybook"}
  - {kind: "symbol", path: "docs/DECISIONS.md", name: "D50"}
requires: []
lanes:
  - "kernel/src/playbooks/enable.ts"
  - "kernel/src/playbooks/store.ts"
  - "kernel/src/approvals/routes.ts"
  - "kernel/src/approvals/store.ts"
  - "kernel/test/playbooks-enable-live.test.ts"
  - "app/src/api/contract.ts"
  - "app/src/screens/approvals/ApprovalsScreen.tsx"
  - "app/src/screens/approvals/ApprovalsScreen.test.tsx"
  - "app/src/screens/approvals/EnableModeChoice.tsx"
  - "app/src/screens/approvals/EnableModeChoice.test.tsx"
  - "docs/DECISIONS.md"
  - "docs/architecture/approvals.md"
  - "docs/architecture/playbooks.md"
external_requires: []
```

## Parallelism Analysis

single-agent (no fan-out)

### Batch Plan
- **Recommended workers:** 1

## Skill References

| Subtask | Skills |
|---------|--------|
| 1 | `skills/unit-testing/SKILL.md`, `skills/frontend-ui/SKILL.md`, `skills/error-handling/SKILL.md` |

### Cited-line premise check

| ref | resolves | premise | deciding line | as of |
|-----|----------|---------|----------------|-------|
| `kernel/src/playbooks/store.ts:295` | yes | HOLDS | `if (value === "live" && !allowClear) throw new PlaybookError("live_mode_owner_only", "live_mode_owner_only: only the owner can set mode live (studio playbooks set <id> mode live); an agent proposes draft");` | tip 3 minutes ago, fetched <1h |
| `store.ts:801` | no | UNCLEAR | (three `store.ts` files in the repo; the requirement's `kernel/src/playbooks/store.ts:801` reads `if (field === "mode" && value === "live" && !unchanged && row.status !== "enabled") {`) | tip 3 minutes ago, fetched <1h |

## Risk Assessment

| Risk | Impact | Mitigation |
|------|--------|------------|
| Feasibility (Phase 2.5): the plan creates 3 files outside the requirement's `## Touches` (`kernel/test/playbooks-enable-live.test.ts`, `app/src/screens/approvals/EnableModeChoice.tsx`, `app/src/screens/approvals/EnableModeChoice.test.tsx`) | MEDIUM | Asked once at Launch Pad Phase 6 (`LP-SCOPE`); all three are new files no other item edits |
| The version snapshot (`playbook_versions.snapshot_json`) of the enabled version still says `mode: draft` after an enable with Live, because the item forbids a new version | MEDIUM | Do not rewrite history: leave the snapshot, record `mode: "live"` on `playbook_enabled`, and say so in `docs/architecture/playbooks.md` §Versions/§Enabling. Runtime reads `playbooks.mode` from the row (`kernel/src/sessions/manager.ts` `playbooks.mode`), never the snapshot (`kernel/src/playbooks/runs.ts` `readSnapshot` reads slug/intent/model/dedupe only) |
| A held version whose mode is already owner-set `live` (owner `set mode live` earlier) would show "Draft" preselected while Allow keeps it live, misleading the owner | MEDIUM | Draft means "no mode change" (AC2: as today). AC1's already-Live clause: the card shows it is already Live, no choice, and sends no `mode` (pinned in Pin mutations) |
| An "always" grant or a non-enable approval smuggles Live | HIGH | Kernel refuses `mode` unless `decision === "once"` and the held tool is `mcp__kernel__kernel_playbook_enable` with an applier (problem check before any write, AC4/AC6); the tool stays in `ALWAYS_HELD_TOOLS`; the held input's `mode` is stripped by the applier's `z.object(t.shape)` parse |
| A refused or erroring apply leaves `mode = live` | HIGH | Set `mode` only inside `enablePlaybook`'s transaction after its version/status guard; `applyHeld` runs the applier in a savepoint so a throw rolls it back; pin with an AC3 test per refusal class (at least `no_dry_run`, `version_changed`, `turned_off_by_owner`) |
| The radio group captures A / ⇧A / D or Enter and decides by accident | MEDIUM | Native radios move on arrow keys only, and the screen's handler already ignores keys whose target is an `input` (`isEditableTarget`), so keys decide nothing while a radio has focus (AC1). Test with userEvent: choosing sends nothing, A with a radio focused sends nothing, the Allow once button sends the chosen mode |
| An enable allowed from the Chat inline card (`app/src/screens/chat/cards.tsx`, sends `{ decision }`, not in Touches) is always Draft, with no Live choice there | LOW | Say so in `docs/architecture/approvals.md` (Live is chosen on the Approvals screen); a Chat-card choice is a follow-up |
| `docs/architecture/draft-mode.md` and `docs/ARCHITECTURE.md` describe Live only through the owner's `set` (still true) and are not in Touches | LOW | Not edited here (scope); their statements stay true. Note it in the PR as a doc follow-up |
| `kernel/src/playbooks/drafts.ts`'s tool description says "mode: draft only in phase 6 (live is refused)" (names no CLI, so AC5 holds) | LOW | Out of Touches; leave it, note as follow-up |

## Configuration
- **Workers:** 1
- **Mode:** single-agent
- **Estimated batches:** 1
- **Base Branch:** main

## Handoff
```
/supervisor job: .supervisor/jobs/pending/2026-12-01-live-mode-without-a-second-round.md
```

## Outcome
- **Status:** completed_with_escalation
- **Completed:** 2026-11-30T19:48:23Z
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/339
- **Branch:** feature/live-mode-without-a-second-round
- **Files changed:** 13
- **Heal loop ran:** true
- **Heal decision:** ESCALATED
- **Heal iterations:** 3
- **Heal reason:** max_iterations_reached
- **Heal remaining issues:** 1
- **Red team advisory:** disabled
- **Until-mergeable dispatched:** false
- **Test guard:** armed
- **Summary:** The enable approval card offers Draft/Live, with Draft preselected. Allow once with Live enables the playbook at the approved version with mode live, set by the owner, after every enable check. The route and kernel refuse misuse of mode before any write. D50 is recorded and the docs are updated. Heal rounds 1–3 fixed 4 findings: async listing state treated as Draft, focus dropping to body when the radio swaps, the ?all=1 doc claim, and the stale listing after a failed refetch. The round-3 fix (579f6e7f) was not re-reviewed because it came in the final heal iteration. Its fixer reports full app 3575/3575; the round-3 review reported kernel 5695 pass and app 3572 pass. CI required checks were green on each heal read. The dispatch was suppressed by config (.auto_review false), so no drain marker exists.

## Not verified
- **Arrow-key movement between the Draft/Live radios in a real browser/Electron** — native radio arrow navigation is not implemented by jsdom (subtask 1)
- **Electron app rendering of the enable card** — no local app runtime run (subtask 1)
- **docs/ARCHITECTURE.md:246 and docs/architecture/draft-mode.md:18** — out of lane; they describe only the owner's set path (still true) and were not updated (subtask 1)
