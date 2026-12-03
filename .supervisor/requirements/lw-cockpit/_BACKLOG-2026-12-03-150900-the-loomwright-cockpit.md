# The Loomwright cockpit — plan doc (index document, not an implementable item)

## Status: open

## Why now
On 2026-12-03 the owner asked for Studio to become the easy way to run all of Loomwright: knowing what to run when, a dedicated dashboard across projects (what's running, onboarding, pending setup, issues, backlog, janitor, cleanup), an action area with a manual way and an automated way that runs with the owner's permission, and keeping up as Loomwright changes.

What the code and the running system showed that day:
- Studio starts only 3 of Loomwright 18.3.0's 22 commands: `/automate`, `/review-pr` and `--merge-parked`.
- 18.3.0's `capabilities.json` is current, but its command entries carry only `name` and `description`, and no report is declared.
- On this repo, `backlog --json --offline` took 12 s (580 items: 351 follow-up drafts, 15 unknown, 2 stale runs) and `janitor-report.sh --json` took 73 s (29 rows, 10 actionable). Studio shows neither.
- The kernel already runs `janitor-report.sh` as a subprocess for "Discard attempt" (23s).

## Owner decisions
- 2026-12-03: the owner builds the Loomwright side (PR A: commands, reports, actions; PR B: setup status).
- 2026-12-03: Studio records the contract shape it reads. Fields are additive, and `contract_schema_version` stays 1 (the fork's review on PR #346).
- 2026-12-03: record D53. Reports run as kernel subprocesses. Every write runs as a kernel-launched session or as a declared guarded action.
- 2026-12-03: every action has a Manual, Ask or Auto mode, set per action and per project. Auto is allowed for every effect class. Fixed exceptions: no merge outside Loomwright's gate, no force-unlock, no protected files, single drain.
- 2026-12-03: merging is gated on the Loomwright release, starting is not. Everything runs on the pinned 18.3.0 fallback now.
- 2026-12-03: Loomwright updates reach the owner. New capabilities appear by themselves; changed defaults come as proposals the owner approves.
- 2026-12-03: merge the set into a few items. The first 9 items (lc-a to lc-i) are `abandoned`, each naming the item that replaces it.

## Order
| Item | Delivers | Depends on | Can run in parallel with |
|---|---|---|---|
| lc-1 | The contract fields, D53, a pinned 18.3.0 fallback, three tables, the console part, and the screen skeleton | none | — |
| lc-2 | Report runner (host-mode probe first), Manual / Ask / Auto actions with the fixed exceptions, and readiness checks | lc-1 | — |
| lc-3 | The Loomwright screen: overview, tabs, action area, Setup checklist, and readiness in Settings | lc-2 | lc-4 |
| lc-4 | Wright's Loomwright guide and its two tools; update notes, setup proposals and playbook update via Wright | lc-2 | lc-3 |

## Run
`/automate --backlog .supervisor/requirements/lw-cockpit/_BACKLOG-2026-12-03-150900-the-loomwright-cockpit.md --parallel 2`, safe mode, no new follow-up items.
- **Waves:** wave 1 = lc-1; wave 2 = lc-2; wave 3 = lc-3 and lc-4.
- **One drain at a time:** phase 8's 28-series is still open on this checkout. Start only when no `/automate` run holds the run lock.
- **Branch mode:** these files are on `loomwright-meta` (meta-publish) before `--parallel`.
- **Ship gate (not a Depends-on edge):** the checks that need contract fields (a `contract` source in lc-1; the `pinned` to `contract` note in lc-4) pass only after the owner's Loomwright PR A/B release is installed. Until then each item proves itself on the pinned 18.3.0 fallback.
- **After the set:** reinstall the kernel, then do each item's Running system check on the owner's install.

## Considered and not queued
- **A preinstalled "keep Loomwright tidy" playbook:** no playbooks ship preinstalled (invariant 1). Auto modes plus signals cover it.
- **Crew access to cockpit tools:** Wright only, for now.
- **Secret-valued setup inputs typed into Studio:** always manual. Studio says where to set them.
- **Installing or enabling Loomwright from Studio:** a manual readiness step.

## Revisit when
- **The owner's Loomwright PR A/B release is installed:** update `docs/architecture/loomwright-contract-v2.md` to the merged field names, re-run lc-1's and lc-4's checks on `contract` sources, and retire pinned entries the contract now declares.
- **Auto for outward actions has run for a while:** review its runs and refusals.
- **Crew members need Loomwright state:** decide a read-only crew grant of `kernel_loomwright_state`.

## Checklist
- [ ] .supervisor/requirements/lw-cockpit/2026-12-03-170000-lc-1-studio-reads-the-loomwright-cockpit-contract-and-has-its-seams.md
- [ ] .supervisor/requirements/lw-cockpit/2026-12-03-170100-lc-2-the-kernel-runs-loomwright-reports-actions-and-readiness-checks.md
- [ ] .supervisor/requirements/lw-cockpit/2026-12-03-170200-lc-3-the-loomwright-screen-with-its-action-area-and-onboarding.md
- [ ] .supervisor/requirements/lw-cockpit/2026-12-03-170300-lc-4-wright-uses-loomwright-and-loomwright-updates-reach-me-as-proposals.md
