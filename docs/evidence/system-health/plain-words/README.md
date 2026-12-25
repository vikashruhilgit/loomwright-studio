# System health's cards in plain words (D204)

The machine's cards in the built app against the fixture kernel (`app/e2e/system-health.spec.ts`), on a 12-core machine where Loomwright's limits are 24 (busy) and 36 (overloaded). Each state is in light and dark, at window widths of 1280 (`wide`) and 800 (`narrow`).

| Files `system-health-cpu-…` | Load (1, 5, 15 min) | The CPU card's headline |
|---|---|---|
| `normal-*` | 5.2 · 5.6 · 6.1 | Room to spare |
| `in-use-*` | 13 · 11 · 12, the owner's screenshot | All 12 cores in use |
| `busy-*` | 27 · 20 · 14 | Busy: things will feel slower |
| `overloaded-*` | 44 · 39 · 27 | Overloaded: Loomwright is holding new lanes |
| `about-wide-*` | 13 · 11 · 12 | The same as in use, with CPU's and Memory's About open |

To regenerate:

```bash
cd app && npm run build && HEALTH_CPU_SHOTS="$(cd .. && pwd)/docs/evidence/system-health/plain-words" npx playwright test e2e/system-health.spec.ts -g "CPU card" --workers=1
```
