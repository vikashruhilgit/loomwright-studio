# What is using this Mac (D227, part 3)

The list that replaced "Heaviest processes", in the built app against the fixture kernel (`app/e2e/system-health.spec.ts`). The names and numbers follow the approved mockup: one Claude session with 32 test runs, a lane's tests, and two leftovers. Each is in light and dark, at window widths of 1280 (`wide`) and 800 (`narrow`).

| Files `system-health-list-…` | What it shows |
|---|---|
| `page-wide-*` | The page: the dials, then the list, above Pausing and holding |
| `crowd-*` | The crowd as one line, with its count, its totals and the session that started it |
| `crowd-open-*` | The same line open: its facts, five processes and "Show 35 more" |
| `leftover-open-*` | A line with leftovers open. Each leftover has its own Kill…; the line has none |

## What it costs

The list asks for `GET /health/groups` every 10 seconds, only while System health is open and its window is on screen. The kernel answers at once with its last reading and takes a newer one, so the page asks once more 2 seconds later to show it. That second ask starts no reading. It comes to about one reading every 12 seconds. The Dock and the machine watch never ask.

Measured on the owner's Mac on 2026-12-27 (12 cores, about 750 processes), the tools it starts included:

| | Time | CPU |
|---|---|---|
| One reading | 0.05 s | 0.05 s |
| One with a fresh memory figure for each process (`top`), at most every 30 s | 0.57 s | 0.57 s |

That works out to about 2% of one core while the page is open, most of it `top`, and nothing when it is closed or hidden. The app's own cost of drawing the list was not measured.

## On the real Mac

One live reading (2026-12-27) with 20 harmless sleeping processes named like Vitest workers, started from a Claude session: one line, "20 test runs", with that session's title and folder, although they used 0% CPU. The picture isn't here because it holds the owner's own session titles.

Not proven on a real Mac:

- A crowd of real, busy test runs.
- A lane's line, a Studio session's line and a leftover's Kill… (fixtures only).
- The list inside the installed Studio, with its kernel answering over time.

## Regenerate

```bash
cd app && npm run build && HEALTH_LIST_SHOTS="$(cd .. && pwd)/docs/evidence/system-health/list" npx playwright test e2e/system-health.spec.ts -g "What is using this Mac" --workers=1
```
