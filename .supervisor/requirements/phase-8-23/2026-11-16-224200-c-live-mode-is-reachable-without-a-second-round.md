# 23c — Live mode without a second dry run, approval and wrong advice

## Status: ready

**Observed live (2026-11-16, walk step 1).** For each ticket playbook (17, 18): Wright cannot create a playbook in live mode ("only the owner can set that"); the app only offers Live once the playbook is on ("Live can only be chosen on a playbook that is on"); setting Live writes a new draft version that needs its own dry run and enable approval. So each live playbook took two dry runs (about 126k–190k tokens each, on Sonnet) and two enable approvals (47+48, 49+50). Wright also told the owner twice to set live with the CLI (`studio playbooks set 17 mode live`), "the card shows the mode but doesn't edit it", while the playbook page has a Draft/Live control with a confirm (`app/src/screens/playbooks/PlaybookEdit.tsx`).

**Ask.** One owner decision reaches a live, enabled playbook (for example the enable card carries the mode the owner chooses, or Wright may propose live in the draft the owner approves), with one dry run; Wright's guidance names the app's control, never a CLI command (see memory: the owner never handles kernel internals).

## Owner decision (2026-11-30) — binding

Tony chose **option A**: the owner picks **Draft or Live on the one enable approval card**, with **Draft preselected**, and the playbook's **dry run still runs before anything goes live** (the enable's existing done-dry-run check is unchanged). Rejected: (B) Wright proposing `mode: live` in the draft; (C) setting Live on an enabled playbook without a new version. Record this as a new entry in `docs/DECISIONS.md` in this item's PR (the repo's way: a new row, superseding nothing it does not name).

## State on main (triage, 2026-11-30, `86a787d7`)

- `kernel/src/playbooks/store.ts:295` refuses an agent's `mode: live` (`live_mode_owner_only`) and its message tells the agent to use `studio playbooks set <id> mode live`, a CLI command the owner should never be handed.
- `store.ts:801` lets the owner set Live only on an `enabled` playbook, and stores it as the next version, back to `draft`: a second dry run and a second enable approval.
- The enable approval (`kernel/src/playbooks/enable.ts`, `kernel_playbook_enable`, always held, kernel-applied) shows `mode` but cannot change it.

## Acceptance criteria

- [ ] AC1. The enable approval card for `kernel_playbook_enable` shows a Draft / Live choice, Draft preselected; Live is chosen only by the owner's own click, and the card says what Live means (the playbook acts for real) before it is chosen. Keyboard reachable.
- [ ] AC2. Allowing once with Live enables the playbook at the version the owner saw and sets `mode` live in the same transaction, recorded as set by the owner (`mode_set_by`), with no new version, so no second dry run and no second enable approval. Allowing with Draft (the default) behaves exactly as today.
- [ ] AC3. Every existing enable check still applies before anything goes live: a `done` dry run of the current version, version unchanged since the hold, not turned off by the owner, repo policy, target repo, charter fit. A refused enable sets no mode.
- [ ] AC4. An agent still cannot set Live: `live_mode_owner_only` stays for an agent's create or update, and the enable tool's input accepts no mode; the choice exists only in the owner's decision. An "always" grant cannot carry Live (the tool stays always held).
- [ ] AC5. No refusal or guidance text an agent sees names a `studio` CLI command for Live; it points to the enable card's Live choice or the playbook page's Draft/Live control.
- [ ] AC6. The decision API carries the choice in a typed, validated field (the contract in `app/src/api/contract.ts` and the kernel route agree); an unknown value is refused 400 and nothing is enabled.
- [ ] AC7. `docs/DECISIONS.md` has the new entry; `docs/architecture/approvals.md` and `docs/architecture/playbooks.md` say what the code now does.
- [ ] AC8. `cd kernel && npm ci && npm test`, `cd app && npm run typecheck` and the app's unit suite, and `bash scripts/check-docs.sh` pass.

## Owed (not in this item)

- A live check: enable a ticket playbook with Live from the card, owner-watched (no app window is opened in this item).

## Depends on
none

## Touches
kernel/src/playbooks/enable.ts
kernel/src/playbooks/store.ts
kernel/src/approvals/routes.ts
kernel/src/approvals/store.ts
app/src/api/contract.ts
app/src/screens/approvals/ApprovalsScreen.tsx
app/src/screens/approvals/ApprovalsScreen.test.tsx
docs/DECISIONS.md
docs/architecture/approvals.md
docs/architecture/playbooks.md

<!-- loomwright:requirement-closeout -->
## Status: done_with_escalation
- **Completed:** 2026-11-30T19:53:46Z
- **Brief:** .supervisor/jobs/done/2026-12-01-live-mode-without-a-second-round.md
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/339
- **Owed:** live check: enable a ticket playbook with Live from the one enable approval card, owner-watched; confirm Draft is preselected, the dry run was required first, and the playbook runs live at the approved version with no second dry run or approval
