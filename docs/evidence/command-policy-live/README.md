# #432 live evidence: command policy resolved from the owner's real Loomwright (2026-12-11)

These results come from running #432's kernel code read-only against the owner's real setup:

- **Install:** `~/.claude/plugins/cache/atelier/loomwright/18.16.1`.
- **Data dir:** `~/.loomwright-studio`, for the saved Catch-up adoption (read only).
- **Checkout:** `~/studio-work/loomwright` (saved workspace 3), for the run state (read only).
- **Live modes:** read with `sqlite3 -readonly` from `studio.db`: `automate: ask`, `launch-pad: manual`.

The second scenario is Loomwright #1162's branch head `ce8295e8`. #1162 merged as `9b275405`, and a re-run against `9b275405` gave an identical resolution: its `capabilities.json` is byte-identical, and only a Loomwright test script changed. 9b275405 is not yet a released, installed version. Its plugin tree was extracted with `git archive` into a scratch folder and used as a would-be install.

Nothing was installed or restarted, and nothing was written in `~/studio-work/`. The kernel calls are the ones the live kernel makes:

1. `readLoomwrightContract`
2. `resolveInstallCockpit`, with the real data dir
3. `cockpitActionsOf` and `cockpitCatalogueOf`
4. `cockpitStartPolicy`, per start
5. `loomwrightScriptPaths`, which admits each script by its exact path

The full output is in [`resolution.json`](resolution.json).

## Reports, actions, signals

| | 18.16.1 as installed | #1162 at ce8295e8 |
|---|---|---|
| cockpit_status | `pinned` (the owner's Catch-up adoption) | `declared` |
| reports | feature-scorecard, curation-status, machine-load, loop-evidence | backlog, janitor, feature-scorecard, curation-status, machine-load, loop-evidence, machine-health |
| Backlog / Cleanup / Insights | **empty / empty / 4 reports**: backlog and janitor were not adopted | **non-empty / non-empty / 5 reports** |
| actions | none | janitor-act, automate-hold, automate-release |
| signals | none | janitor-actionable, backlog-stale-runs, backlog-unknown, backlog-follow-up |

Backlog and Cleanup on the live install fill only once #1162 ships, or once Catch-up adopts those two reports.

## Per-command starts

| install | start | declared effect | start effect | policy | scripts from | admitted scripts | held steps (approval card) | blocks the start | forced Manual |
|---|---|---|---|---|---|---|---|---|---|
| 18.16.1 | setup base-branch main | outward | **local-write** | local-write | pinned fallback | 32, all on disk | | | none |
| 18.16.1 | janitor | local-write | local-write | local-write | pinned fallback | 32 | | janitor-report.sh, proc-registry.sh | policy_blocked (handled by janitor-act) |
| 18.16.1 | dreaming | outward | outward | outward run policy | pinned fallback | 48 | | | none |
| 18.16.1 | rules | local-write | local-write | local-write | pinned fallback | 32 | | | none |
| 18.16.1 | review-pr | outward | outward | outward run policy | pinned fallback | 18 | | | none |
| #1162 | setup base-branch main | outward | **local-write** | local-write | declaration | 7: the 6 read-only helpers + setup-base-branch.sh | | | none |
| #1162 | janitor | outward | outward | outward run policy | declaration | 48 | | janitor-report.sh | policy_blocked (handled by janitor-act) |
| #1162 | dreaming | outward | outward | outward run policy | declaration | 57 | add-orientation, prove-rule-check, write-agent-memory, write-project-memory, adapters/providers/lens-run | | none |
| #1162 | rules | local-write | local-write | local-write | declaration | 10 | prove-rule-check, rules-check | | none |
| #1162 | review-pr | outward | outward | outward run policy | declaration | 19 | send-webhook, review-heal-next-step | | none |

Across the whole catalogue, only `janitor` is forced Manual on 18.16.1. On #1162 it is `janitor` plus the three guarded actions, which are owner-only by design.

## What the live run changed in #432

A declared read or local-write start now runs exactly its declared scripts, over a floor of the 6 read-only helpers. That floor keeps the run-state guard and checkout confinement on. Before the review of e99cf152, the class's whole pinned list was added too: `setup base-branch` admitted 32 scripts and now admits 7.

An undeclared outward command keeps exactly its pre-#432 run policy's scripts, with no widening. Before the review of 1079f87b, the fallback also added every local writer: on 18.16.1 `dreaming` admitted 71 scripts and now admits 48, and `review-pr` admitted 47 and now admits 18.


The first live run against #1162 forced `automate`, `autonomous`, `supervisor` and `review-pr` to Manual. Their declarations name `dispatch-pr-review.sh` or the 28q budget check, and Studio never admits either.

Today's live runs already have those calls refused, and they still finish. So a never-admitted script now blocks a start only when it is the command's own engine: `janitor-report.sh` and `proc-registry.sh`. Any other such script is refused per call. Tests pin this.

## Open: an owner decision

**Studio's default in #432: a card on every driver call.** It follows the declaration as written, and stays until the owner decides.

#1162 flags the drivers (`automate-next-step.sh`, `review-heal-next-step.sh`, and for `automate` also `automate-lanes.sh` and `automate-auto-resume.sh`) on every call.

Loomwright's session confirmed this is the honest declaration. The drivers take only flags, in any order, and the run file's state decides what one `--result` call does: the merge gate, a meta-branch push and trail PR, `gh pr comment`, a webhook, or a detached postmortem. So no `except` list would be true.

With #432 as built, a `/review-pr` cockpit start therefore raises an approval card on each driver call, several per round. The page `/automate` run is unaffected, because it runs under the kernel's own launch policy.

The alternative is host-side. One approval at start ("this run may push, post and notify for PR X") would cover the drivers' calls, as the launch policy does for the page run. That relaxes "flagged steps get a card" for drivers, so it is left to the owner.

#1162 also declares `janitor` as outward on purpose: a picked `run-finalize` row pushes that run's trail. 18.16.1's local-write was an under-declaration.

## Screenshots

The action cards were rendered by the built app from the live-resolved catalogue, served through the e2e fixture kernel, in light and dark. `setup` is shown with the base-branch module picked and the value `main`.

| | 18.16.1 | #1162 |
|---|---|---|
| setup | ![](installed-18.16.1-setup-light.png) | ![](lw1162-ce8295e8-setup-light.png) |
| janitor | ![](installed-18.16.1-janitor-light.png) | ![](lw1162-ce8295e8-janitor-light.png) |
| dreaming | ![](installed-18.16.1-dreaming-light.png) | ![](lw1162-ce8295e8-dreaming-light.png) |
| rules | ![](installed-18.16.1-rules-light.png) | ![](lw1162-ce8295e8-rules-light.png) |
| review-pr | ![](installed-18.16.1-review-pr-light.png) | ![](lw1162-ce8295e8-review-pr-light.png) |

The dark versions are the `*-dark.png` files beside these.
