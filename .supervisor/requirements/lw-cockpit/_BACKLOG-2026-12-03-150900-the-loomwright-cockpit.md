# The Loomwright cockpit — plan doc (index document, not an implementable item)

## Status: open

## Why now
On 2026-12-03 the owner asked for Studio to become the easy way to run all of Loomwright. Studio should know what to run when, have a dedicated Loomwright dashboard across projects (what's running, onboarding, pending setup, issues, backlog, janitor, cleanup), have an action area with a manual way and an automated one that runs with the owner's permission, and keep up as Loomwright changes.

What the code and the running system showed that day:
- Studio starts only 3 of Loomwright 18.3.0's 22 commands: `/automate`, `/review-pr` and `--merge-parked`, each a kernel launch under D44/D45. The other 19 can't be run from Studio.
- 18.3.0's `capabilities.json` is current, but each command entry has only `name` and `description`. It doesn't say how a command runs, what it changes, which reports exist, or how to check setup.
- On this repo, `backlog --json --offline` took 12 s (580 items: 351 follow-up drafts, 15 unknown, 2 stale runs), and `janitor-report.sh --json` took 73 s (29 rows, 10 actionable). Neither is shown anywhere in Studio.
- The kernel already runs `janitor-report.sh` as a subprocess for "Discard attempt" (23s), so running a report outside a session has prior art.

## Owner decisions
- 2026-12-03: the owner builds the Loomwright side, and Studio specs the contract shape it reads (`docs/architecture/loomwright-contract-v2.md`, lc-a).
- 2026-12-03: record D53. Reports run as kernel subprocesses, and every write runs as a kernel-launched session or a declared guarded action.
- 2026-12-03: Manual / Ask / Auto per action and per project, with Auto for every effect class. The fixed exceptions stay: no merge outside Loomwright's gate, no force-unlock, no protected files, single drain.
- 2026-12-03: gate merge, not start. Every item runs now against the pinned 18.3.0 fallback. Items whose acceptance needs the v2 contract name the Loomwright release as a ship gate, with no Depends-on edge.
- 2026-12-03: Loomwright updates reach the owner. New capabilities appear by themselves, and changed defaults come as proposals the owner approves.

## Order
| Item | Delivers | Depends on | Can run in parallel with |
|---|---|---|---|
| lc-a | Contract v2 spec, D53, the adapter reads v2 fields with a pinned 18.3.0 fallback | none | — |
| lc-b | Seams: 3 tables, the `loomwright` console part, route types, the screen skeleton and deep links | lc-a | — |
| lc-c | Report runner: host-mode probe, refresh, cache, owner-set schedule, overview and signals | lc-b | lc-d |
| lc-d | Action catalogue, Manual / Ask / Auto, guarded scripts and kernel-launched commands, fixed exceptions | lc-b | lc-c |
| lc-e | Loomwright screen: overview, Backlog, Runs, Cleanup and Insights tabs | lc-c | lc-g, lc-i |
| lc-g | Onboarding readiness checklist, the Setup tab, and readiness in Settings → Workspaces | lc-c, lc-d | lc-e, lc-i |
| lc-i | Wright's Loomwright guide section, plus `kernel_loomwright_state` and `kernel_loomwright_action` | lc-c, lc-d | lc-e, lc-g |
| lc-f | The action area: cards, mode control, run, Cleanup row actions, palette | lc-d, lc-e | lc-h |
| lc-h | Version updates: diffing v2 fields, setup proposals per workspace, playbook update via Wright, Auto reset to Ask | lc-a, lc-d, lc-g | lc-f |

## Run
`/automate --backlog .supervisor/requirements/lw-cockpit/_BACKLOG-2026-12-03-150900-the-loomwright-cockpit.md --parallel 3`, safe mode, no new follow-up items.
- **Why `--parallel 3`:** wave 4 has three independent items.
- **The waves** (`plan-waves --max 4`): wave 1 = lc-a; wave 2 = lc-b; wave 3 = lc-c, lc-d; wave 4 = lc-e, lc-g, lc-i; wave 5 = lc-f, lc-h.
- **Serialisation:**
  - `app/src/screens/loomwright/commands.ts`, `loomwright.css` and `CleanupTab.tsx`: lc-e, then lc-f.
  - `docs/architecture/loomwright-cockpit-actions.md`: lc-d, then lc-i.
  - `docs/architecture/loomwright.md`: lc-a, then lc-h.
- **One drain at a time:** phase 8's 28-series is still open on this checkout (`fix/28f-backlog-relative-run-line` has uncommitted work). Start this set only after no `/automate` run holds the run lock.
- **Branch mode:** these requirement files are on `loomwright-meta` (meta-publish) before `--parallel`.
- **Ship gate (not a Depends-on edge):** the Running-system checks that need contract v2 (a `contract` source in lc-a, the `pinned`→`contract` note in lc-h) pass only after the owner's Loomwright release with v2 fields is installed. Until then each item proves itself on the pinned 18.3.0 fallback.
- **After the set:** reinstall the kernel, then do each item's Running system check on the owner's install.

## Considered and not queued
- **A preinstalled "keep Loomwright tidy" playbook:** no playbooks ship preinstalled (invariant 1). Auto modes plus signals cover it per project, by the owner's choice.
- **Crew access to cockpit tools:** Wright only, for now (lc-i non-goal).
- **Secret-valued setup inputs typed into Studio:** always manual (lc-d non-goal). Studio says where to set them.
- **User-scope reports (`insights` across projects, `dreaming`, `obsidian`):** the runner does project scope only. These are still available as actions.
- **Installing or enabling Loomwright from Studio:** a manual step (lc-g non-goal).

## Revisit when
- **The owner's Loomwright release with contract v2 is installed:** re-run lc-a's and lc-h's Running-system checks on `contract` sources, and retire the pinned table's entries the contract now declares.
- **Auto for outward actions has run for a while:** review its runs and refusals, and decide whether any outward action should return to Ask by default.
- **Crew members need Loomwright state:** decide a read-only crew grant of `kernel_loomwright_state`.

## Checklist
- [ ] .supervisor/requirements/lw-cockpit/2026-12-03-150000-lc-a-studio-reads-the-loomwright-cockpit-contract.md
- [ ] .supervisor/requirements/lw-cockpit/2026-12-03-150100-lc-b-cockpit-seams-store-routes-and-an-empty-loomwright-screen.md
- [ ] .supervisor/requirements/lw-cockpit/2026-12-03-150200-lc-c-the-kernel-keeps-each-projects-loomwright-reports-current.md
- [ ] .supervisor/requirements/lw-cockpit/2026-12-03-150300-lc-d-every-loomwright-action-runs-manual-ask-or-auto.md
- [ ] .supervisor/requirements/lw-cockpit/2026-12-03-150400-lc-e-the-loomwright-screen-shows-every-project-at-a-glance.md
- [ ] .supervisor/requirements/lw-cockpit/2026-12-03-150600-lc-g-a-new-project-is-onboarded-to-loomwright-step-by-step.md
- [ ] .supervisor/requirements/lw-cockpit/2026-12-03-150800-lc-i-wright-knows-how-to-use-loomwright.md
- [ ] .supervisor/requirements/lw-cockpit/2026-12-03-150500-lc-f-the-action-area-makes-every-loomwright-action-one-click-and-clear.md
- [ ] .supervisor/requirements/lw-cockpit/2026-12-03-150700-lc-h-loomwright-updates-reach-the-cockpit-and-my-setup-as-proposals.md
