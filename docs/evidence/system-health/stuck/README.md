# A process that looks stuck (D303)

Pictures of the stuck line in System health and of its setting, in light and dark. They come from a headless browser against the test kernel: the process in them is made up.

| Picture | What it shows |
|---|---|
| `system-health-stuck-wide-*.png` | The card above the list, in a wide window |
| `system-health-stuck-narrow-*.png` | The same in a narrow window |
| `system-health-stuck-about-*.png` | "About" open, with the rule in words |
| `system-health-stuck-settings-*.png` | Settings, This Mac: where the owner changes the minutes |

The wide and narrow pictures can be drawn again on a machine that may open test windows:

```bash
cd app && npm run build && HEALTH_STUCK_SHOTS=/some/folder npx playwright test e2e/system-health.spec.ts -g "looks stuck" --workers=1
```

The other two came from a temporary script that is not kept.

## One read-only check on a real Mac (2026-12-30)

The rule, at 10 minutes, watched a real process list for about 12 minutes. One harmless busy `node` was started for it, left without its starter, and stopped by its id at the end. Nothing else was touched.

| After | Processes | Starter has ended | Busy now, any starter | Looks stuck |
|---|---|---|---|---|
| 1 s | 665 | 5 | 0 | 0 |
| 122 s | 686 | 5 | 2 | 0 |
| 364 s | 614 | 4 | 2 | 0 |
| 591 s | 599 | 4 | 2 | 0 |
| 607 s | 604 | 4 | 3 | 1: `node`, the one started for this |
| 733 s | 592 | 4 | 2 | 1: the same `node` |

- It was marked once it had been watched busy for 606 s, with 589 s of CPU time. No other process was marked.
- Cost per reading: 0.03 ms to compare the list and 1.7 ms to read how long the Mac has slept. There is no new timer.
- After this check one guard was added, for two readings that overlap. A unit test covers it; the 12 minutes were not run again.

## Not shown here

- The installed Studio, and a process that got stuck by itself.
- A real sleep and wake during the count: unit tests only.
- A real Windows computer.
