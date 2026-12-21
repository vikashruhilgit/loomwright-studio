# Tasks: search and quick filters (D126)

The Tasks board's search box and quick filter chips in the built app, against the fixture kernel's "Waiting on you"
board (ten cards). Each state is shown in the light and dark themes.

| State | Light | Dark | What it shows |
|---|---|---|---|
| Search | `tasks-search-light.png` | `tasks-search-dark.png` | "review" typed: four cards match, the four columns stay, "Showing 4 of 10 cards." and Clear filters |
| Chips | `tasks-chips-light.png` | `tasks-chips-dark.png` | Needs you pressed: the two cards waiting on the owner, each chip with its count |
| No match | `tasks-no-match-light.png` | `tasks-no-match-dark.png` | Needs you and "deploy": the no-match state names what narrowed the board, with Clear filters |
| Counts | `tasks-counts-light.png` | `tasks-counts-dark.png` | The same board with a Working Loomwright run card: the title bar reads "11 cards · 4 working", All and Any kind read 11, Working reads 4, the Working column's badge reads 4 |

## The header and filter bar, refined (2026-12-21)

From the owner's screenshot of the live board: the title bar read "36 cards · 0 working" while the chips read "All · 37"
and "Working · 1"; the two chip rows looked the same and carried no label; "Needs you · 0", "Parked · 0" and
"Failed · 0" stood at full weight while Needs you, with items, did not stand out; the search box stopped partway across
the page with the chips unaligned under it.

- **One count.** The line counted only the kernel's rows (`GET /tasks`); the chips and the column badges also count
  the run cards a Loomwright run draws (`GET /automate/paused-runs`). The line and the attention band now read
  `boardTally` (`app/src/screens/tasks/filter.ts`): the All, Working and Needs you chips' own counts with nothing
  narrowing the board. A run with a lane waiting on the owner now counts in the band, as it already did in Needs you.
- **Two labelled rows.** A label column ("Search tasks", "State", "Kind") in the field-label style. State chips are
  pills carrying their column's dot (the mark the column head shows, plus `danger` for Failed); Kind chips have square
  corners and no dot.
- **Empty steps back.** A chip that would show nothing loses its fill and its dot and drops to `ink-tertiary`
  (5.9:1 light, 5.3:1 dark on the page), keeping its 3:1 edge and staying pressable. Needs you, while it holds a card,
  wears `attention` on `attention-soft`, the band's and the Waiting on you column's tone.
- **One edge.** The search box and both chip rows start on the control column's edge; the box runs to the board's
  right edge. Below 720px the labels stack above their controls.

Tokens only; no new token. The before state is the previous commit's copy of these files (`git show e5b44d40:docs/evidence/tasks-search/tasks-chips-dark.png`).

Regenerate them with a fresh build:

```bash
cd app && npm run build && TASKS_SEARCH_EVIDENCE=1 npx playwright test e2e/tasks.spec.ts -g "D126"
```

Without `TASKS_SEARCH_EVIDENCE=1` the screenshots go to Playwright's per-test output folder, so plain runs never change
these files.
