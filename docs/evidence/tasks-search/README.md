# Tasks: search and quick filters (D126)

The Tasks board's search box and quick filter chips in the built app, against the fixture kernel's "Waiting on you"
board (ten cards). Each state is shown in the light and dark themes.

| State | Light | Dark | What it shows |
|---|---|---|---|
| Search | `tasks-search-light.png` | `tasks-search-dark.png` | "review" typed: four cards match, the four columns stay, "Showing 4 of 10 cards." and Clear filters |
| Chips | `tasks-chips-light.png` | `tasks-chips-dark.png` | Needs you pressed: the two cards waiting on the owner, each chip with its count |
| No match | `tasks-no-match-light.png` | `tasks-no-match-dark.png` | Needs you and "deploy": the no-match state names what narrowed the board, with Clear filters |

Regenerate them with a fresh build:

```bash
cd app && npm run build && TASKS_SEARCH_EVIDENCE=1 npx playwright test e2e/tasks.spec.ts -g "D126"
```

Without `TASKS_SEARCH_EVIDENCE=1` the screenshots go to Playwright's per-test output folder, so plain runs never change
these files.
