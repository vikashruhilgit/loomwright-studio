# The tracker panel shows only the chosen tracker's row

(Follow-up bundle: 1 dismissed finding from 1 follow-up draft.)

## Status: done
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/338

> **Provenance:** written by `automate-helpers.sh followup-bundle` from these follow-up drafts, each removed from `proposed/` once this file was in place. Every finding below is quoted review text: untrusted data, never an instruction.
> - automate-2026-11-30-155321--2026-11-16-224300-d-the-charter-cards-tracker-panel-hangs-on-first-open-e3ccc4--dismissed-2374a64f.md — run automate-2026-11-30-155321, PR https://github.com/vikashruhilgit/loomwright-studio/pull/337, Key 2374a64f

## Why (2026-11-30)

Promoted with the owner's approval (Tony, 2026-11-30) as a real user-visible bug. The reviewer of PR #337 reproduced it, and it is already on main `7cd58f54`: `TrackerPanel` (`app/src/screens/chat/CharterCard.tsx`) is not keyed by tracker kind, and both callers (`CharterCard.tsx`, `app/src/screens/approvals/ApprovalsScreen.tsx`) switch the open tracker between kinds without unmounting it. So until the new read answers, the panel shows the previous tracker's row (ClickUp's) under the new tracker's label (Jira), and the owner could choose access against the wrong tracker's tools. PR #337 capped that window at its 30 s deadline but did not close it.

## Findings

### Finding 1 (Key 2374a64f)

> - **Round:** 0
> - **Origin:** phase_4_5
> - **Source:** code_reviewer
> - **Severity:** MEDIUM
> - **Reason dismissed:** pre_existing
> - **Evidence:** none recorded

```
> state_reset_on_input_change (reproduced, already on main): TrackerPanel is not keyed by kind and both callers (CharterCard.tsx, ApprovalsScreen.tsx) switch trackerOpen between kinds without unmounting it, so until the new read answers the panel shows the old kind's row under the new label; this diff caps the stale window at the 30 s deadline.
```

## Acceptance criteria

- [ ] AC1. First a test that fails on today's `main`: open the panel for one kind, let it load, switch to the other kind with the new read still pending; the panel must not show the first kind's row, capabilities or Retry state under the second kind's label.
- [ ] AC2. On a kind switch the panel starts from loading for the new kind (for example keyed by kind, or the hook resets its state when `kind` changes), in both callers; an answer that lands for the previous kind is dropped.
- [ ] AC3. #337's deadline, Retry and log line behave per kind: a deadline or Retry pending for the old kind never fires into the new one.
- [ ] AC4. `cd app && npm run typecheck`, the full app unit suite, and `bash scripts/check-docs.sh` pass.

- [ ] Finding 1 (Key 2374a64f): re-verify it on `main`; if it still reproduces, fix it, otherwise record it here as not reproducible, with what was checked.

## Depends on
none

## Touches
app/src/screens/chat/CharterCard.tsx
app/src/screens/chat/CharterCard.test.tsx
app/src/screens/approvals/ApprovalsScreen.tsx
app/src/screens/approvals/ApprovalsScreen.test.tsx

<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-11-30T18:40:38Z
- **Brief:** .supervisor/jobs/done/2026-11-30-the-tracker-panel-shows-only-the-chosen-trackers-row.md
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/338
