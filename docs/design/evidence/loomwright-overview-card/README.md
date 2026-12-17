# Loomwright overview: the workspace card (D131)

The overview's per-workspace card, before and after, in light and dark. Both sets come from the same fixture kernel
and the same spec (`app/e2e/loomwright-overview-card.spec.ts`): the owner's own case (a live `/automate` run, two
attention signals from backlog, nine reports of which seven found nothing, readiness never checked, a catch-up pending
on the installed 18.28.0), a quiet workspace, and one whose Loomwright does not resolve.

| State | Before | After |
|---|---|---|
| Cards, reports folded | [light](before-overview-card-light.png) · [dark](before-overview-card-dark.png) | [light](after-overview-card-light.png) · [dark](after-overview-card-dark.png) |
| Reports opened (keyboard: focus the summary, Enter) | (no fold before) | [light](after-overview-card-reports-open-light.png) · [dark](after-overview-card-reports-open-dark.png) |

## What changed

- **What runs leads.** A tinted "Running now" panel with the working mark: each run is a link to its Automate runs
  entry, titled in words ("Automate run", started 20:22, 17 Dec) with its id beside it; lanes link to their block on
  the Lanes page; kernel sessions are lines. With nothing running the panel is gone and the status line says so; a
  parked run links to the Queue tab.
- **What needs the owner comes next.** "Needs you" (or "Signals" when only info ones hold) with the count once,
  then one row per signal: a severity mark (named for screen readers), the explain line, and "Open backlog →" at
  the right. The old "Attention: 2 attention" and its per-row "attention" badges are gone.
- **State is one line.** Loomwright version (or why none resolves), the last refresh, readiness, and "Nothing
  running" / "No signals" when they hold, in place of the four-column grid.
- **Reports fold.** A disclosure counts what it holds ("9 · 1 with signals · 1 with no result yet · 7 found
  nothing"). Inside, signals, failures, stale bodies and running reports get a line; never-run ones follow; the ones
  that found nothing fold into one line per age as plain names. The kernel name and the full line are each name's
  tooltip. It opens by itself when a report failed or is stale.
- **Catch-up** is the secondary "Refresh reports on 18.28.0" with a tooltip that says it installs nothing (D130's
  wording).
- **The folder** is the path alone: the repo is already the heading.

## Regenerate

```bash
cd app && npm run build && OVERVIEW_CARD_SHOTS=../docs/design/evidence/loomwright-overview-card npx playwright test e2e/loomwright-overview-card.spec.ts --workers=1
```

That writes `overview-card-<theme>.png` and `overview-card-reports-open-<theme>.png`; rename them with an `after-`
prefix. The `before` set was taken from `origin/main` at a12c6922 with the same spec, without its D131 assertions.
Times are rendered in the machine's local zone, so the run's start and the refresh time come from different clocks
in the fixture.
