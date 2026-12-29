# Tasks: one field, and headings for empty columns (D126, D264)

The Tasks board in the built app, against the fixture kernel. Every card is made up. Each state is shown in the light
and dark themes, 1440 wide unless it says narrow (900, the narrowest window).

| State | Light | Dark | What it shows |
|---|---|---|---|
| Quiet | `tasks-quiet-light.png` | `tasks-quiet-dark.png` | Twelve finished cards: the three empty columns are headings beside the field, and Done today has the whole width |
| Quiet, narrow | `tasks-quiet-narrow-light.png` | `tasks-quiet-narrow-dark.png` | The same at 900: the field's words are whole, and the headings stay on one line |
| Busy | `tasks-busy-light.png` | `tasks-busy-dark.png` | Eleven cards in all four columns, one of them a Loomwright run: the title bar, the band and the headings count the same cards |
| Busy, narrow | `tasks-busy-narrow-light.png` | `tasks-busy-narrow-dark.png` | The same at 900: four columns, nothing cut, nothing to scroll sideways |
| List | `tasks-list-light.png` | `tasks-list-dark.png` | The field clicked: what the board holds, each with its count and never a zero |
| Picked | `tasks-picked-light.png` | `tasks-picked-dark.png` | Sessions picked: a tag with × in the field, "4 of 11 cards" and Clear in the title bar, no column moved |
| Column | `tasks-column-light.png` | `tasks-column-dark.png` | The Done today heading pressed: that column alone, the others beside the field with their counts |
| No match | `tasks-no-match-light.png` | `tasks-no-match-dark.png` | Sessions and "deploy": the no-match state names what narrowed the board |

The rows of chips this replaces are in the history, in this folder at commit `7948ca5b`.

Regenerate them with a fresh build:

```bash
cd app && npm run build && TASKS_SEARCH_EVIDENCE=1 npx playwright test e2e/tasks.spec.ts -g "D126"
```

These were taken from the built page in a headless browser instead of Studio's own window, by the same test. Without
`TASKS_SEARCH_EVIDENCE=1` the screenshots go to Playwright's per-test output folder, so plain runs never change these files.
