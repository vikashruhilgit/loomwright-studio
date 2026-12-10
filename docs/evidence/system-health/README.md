# System health page (D70, read-only slice)

The System health page and the Dock link from D70, in the built app against the fixture kernel (`app/e2e/system-health.spec.ts`).

| File | What it shows |
|---|---|
| `system-health-page-light.png` | The page in the light theme, with the Dock's System health tooltip open (`System health · idle · load 44/12, swap 2.8 GB`). |
| `system-health-page-dark.png` | The same in the dark theme. |

The fixture reproduces the 2026-12-10 evidence: load 44 on 12 cores, 2.8 GB of 4 GB swap, two leaked `vitest` workers about 21 h old in a Studio worktree (marked **leftover**), the owner's own app (report-only), a lane's live session and a Studio session.

What the screenshots show:

- **No verdict colours.** No threshold ships (invariant 1), so every number is plain ink. Memory pressure is the OS's own level, labelled as such.
- **Loomwright's admission is Loomwright's.** "Loomwright is holding new lanes: overloaded (its defaults: busy at load 24, overloaded at 36)", with a note that it's Loomwright's behaviour, not a Studio setting.
- **A low-disk warning is Loomwright's.** D70 ruling 2's default disk warning is Loomwright's level. This install has no `machine-health.sh`, so the disk card says Studio shows the numbers only; when Loomwright raises a warning it shows as "Loomwright warns".
- **Which pause pauses what.** Pause all pauses Studio's own sessions; Hold run pauses Loomwright's lanes. This install (18.13.1) has no `automate-hold.sh`, so the page says Studio can't hold a run yet.
- **Owners.** Each process has one: a worktree, a lane, a Studio session, a Claude Code session, Loomwright, or "Not Studio's or Loomwright's". The kernel's reason is shown under it. A leftover is labelled; this slice offers no kill.

To regenerate:

```bash
cd app && npm run build && HEALTH_SHOTS="$(cd .. && pwd)/docs/evidence/system-health" npx playwright test e2e/system-health.spec.ts --workers=1
```
