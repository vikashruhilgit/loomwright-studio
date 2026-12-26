# System health's two dials (D227, part 1)

The machine's cards in the built app against the fixture kernel (`app/e2e/system-health.spec.ts`), on a 12-core machine with 24 GB, where Loomwright's limits are 24 (busy) and 36 (overloaded). The numbers are the approved mockup's. Each state is in light and dark, at window widths of 1280 (`wide`) and 800 (`narrow`).

| Files `system-health-dials-…` | CPU | Memory |
|---|---|---|
| `quiet-*` | 2.1, room to spare | 11.2 GB, fine |
| `busy-*` | 27.4, busy | 20.9 GB, still fine: the amount doesn't decide |
| `overloaded-*` | 120, past the end of the scale, so the needle stops there | 22.6 GB, getting tight |
| `old-*` | 27.4, read 4 minutes ago | 20.9 GB, read 4 minutes ago |
| `missing-*` | No reading | No reading |

In every state the spec also checks that nothing on a dial prints over its number and that no card is wider than its box.

## What the dials cost in CPU

Measured with [cpu.spec.ts.txt](cpu.spec.ts.txt) on the owner's Mac (12 cores, load 2 to 7), the new build against `main` at the branch point. CPU time is Electron's own figure for all of the app's processes, as a share of one core. The window was hidden, as in every spec, with throttling off; it drew about 120 frames a second.

| | Before | With the dials |
|---|---|---|
| Page open, same numbers every 5 s, 120 s in all | 1.15% | 1.22% |
| The same, in three earlier 30 s rounds | 0.56, 0.54, 0.58% | 0.51, 0.93, 1.15% |
| One reading with the same numbers | 13, 15, 17 ms | 15, 21, 29 ms |
| One reading that swings both needles most of the way | 15, 16, 18 ms | 45, 73, 102 ms |

- Between readings nothing runs: no animation is left running once a needle has turned.
- The two idle rows disagree. In the first, both builds ran twice in swapped order, and they match. In the second, the old build always ran first. The gap there didn't repeat.
- The swing costs 30 to 84 ms more. At one reading every 5 seconds that was at most 1.7% of one core in these runs, only while the page is open and the numbers keep swinging that far.
- A hidden window may cost less than one on screen. That was not measured.

To regenerate the pictures:

```bash
cd app && npm run build && HEALTH_DIAL_SHOTS="$(cd .. && pwd)/docs/evidence/system-health/dials" npx playwright test e2e/system-health.spec.ts -g "dials" --workers=1
```
