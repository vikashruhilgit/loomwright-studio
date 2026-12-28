# System health page (D70)

The System health page and the Dock link from D70, in the built app against the fixture kernel (`app/e2e/system-health.spec.ts`).

The CPU, Memory and Swap cards were reworded on 2026-12-25 (D204); their pictures are in [plain-words](plain-words/README.md). CPU and Memory became dials on 2026-12-26 (D227); those pictures are in [dials](dials/README.md). The Memory dial's figure is the kernel's own since D228; that and the kernel's grouped reading are in [groups](groups/README.md). The list of processes became "What is using this Mac" on 2026-12-27 (D227); its pictures are in [list](list/README.md). The page on Windows is in [windows](windows/README.md). The pictures below show the wording before that.

| File | What it shows |
|---|---|
| `system-health-page-light.png` | The page in the light theme, with the Dock's System health tooltip open (`System health · idle · load 44/12, swap 2.8 GB`). |
| `system-health-page-dark.png` | The same in the dark theme. |
| `system-health-actions-light.png` | The actions: a leftover's **Kill…** pressed (card #42 waiting in Approvals), the kills asked for, **Hold run** on a linked run (this fixture's Loomwright has `automate-hold.sh`), and the Optimise list after **Measure storage**. |
| `system-health-actions-dark.png` | The same in the dark theme. |
| `system-health-memory-light.png` | The Memory card on Loomwright 18.16.1's reading: "16 GB of 24 GB used", the OS's pressure level, "8 GB available · 4.1 GB compressed", and the used-of-total bar in plain ink. |
| `system-health-memory-dark.png` | The same in the dark theme. |
| `system-health-refreshing-light.png` | **A busy machine (the 2026-12-11 hang).** The kernel served its last good reading at once while it took a newer one, so the page shows the numbers stamped "Read 14 s ago (19:23:00), refreshing…" instead of an endless "Reading the machine…". |
| `system-health-refreshing-dark.png` | The same in the dark theme. |
| `system-health-memory-live-light.png` | **The live case.** The Memory card alone, rendered from the reading this branch's kernel `readHealth` took on the owner's Mac on 2026-12-11 from Loomwright 18.16.1's own `machine-health.sh --json` (read-only): `total_mb 24576, available_mb 7754, compressed_mb 5869, free_mb 1518, pressure normal`. It says "16.4 GB of 24 GB used" (24576 − 7754 = 16822 MB) with a plain-ink bar. Only the card is captured, so the machine's process list stays out of the evidence. |
| `system-health-memory-live-dark.png` | The same in the dark theme. |

The fixture reproduces the 2026-12-10 evidence: load 44 on 12 cores, 2.8 GB of 4 GB swap, two leaked `vitest` workers about 21 h old in a Studio worktree (marked **leftover**), the owner's own app (report-only), a lane's live session and a Studio session.

What the screenshots show:

- **No verdict colours.** No threshold ships (invariant 1), so every number is plain ink. Memory pressure is the OS's own level, labelled as such. The Memory card's used-of-total bar is plain ink too: D70 shows raw numbers with no colour judgement until the owner's rule exists, so the pressure level is said in words beside it, not as a colour.
- **Memory used is total minus available.** Used comes from Loomwright's `available_mb`. When it isn't reported (the kernel's own macOS reading, as in the page screenshots) the card says "Used: not reported" and draws no bar: macOS free memory is not available memory, so used is never guessed from it.
- **Loomwright's admission is Loomwright's.** "Loomwright is holding new lanes: overloaded (its defaults: busy at load 24, overloaded at 36)", with a note that it's Loomwright's behaviour, not a Studio setting.
- **A low-disk warning is Loomwright's.** D70 ruling 2's default disk warning is Loomwright's level. This install has no `machine-health.sh`, so the disk card says Studio shows the numbers only; when Loomwright raises a warning it shows as "Loomwright warns".
- **Which pause pauses what.** Pause all pauses Studio's own sessions; Hold run pauses Loomwright's lanes. This install (18.13.1) has no `automate-hold.sh`, so the page says Studio can't hold a run yet.
- **Owners.** Each process has one: a worktree, a lane, a Studio session, a Claude Code session, Loomwright, or "Not Studio's or Loomwright's". The kernel's reason is shown under it. Only a leftover offers **Kill…**.

What the actions screenshots show:

- **Kill… only asks.** It sends the process's identity (pid, start time, command hash); the kernel re-checks it and holds one approval card naming PID, command, owner, working directory, age, CPU/memory, what is lost and how it is signalled. Nothing is signalled until the owner approves that card in Approvals, and the kernel re-checks again before TERM (then KILL after 5 s).
- **Optimise is facts with who may act.** Leftovers point at their row's Kill…. Storage is measured only on **Measure storage**; each row says who can clear it. Loomwright's lanes link to the project's Cleanup tab (janitor's guarded rows); old plugin versions stay report-only until the installed janitor reports a storage group, and the active version is never removable. No button on the page deletes anything.
- **Hold only where Loomwright has it.** Hold run / Release call Loomwright's `automate-hold.sh` through the kernel, per run Studio linked; with no `automate-hold.sh` the controls are not shown (the page screenshots).

To regenerate:

```bash
cd app && npm run build && HEALTH_SHOTS="$(cd .. && pwd)/docs/evidence/system-health" npx playwright test e2e/system-health.spec.ts --workers=1
```

The live Memory card: save a reading from `readHealth` (the kernel's `kernel/src/health/sample.ts`, given the active install's path) as JSON, then run the same command with `HEALTH_LIVE_READING=<that file>`; the test is skipped without it.
