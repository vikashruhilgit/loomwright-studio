# Copy and paste: live evidence

Taken on 2026-12-11 at 17:25 against the owner's live kernel (pid 42282, Loomwright 18.16.1). The app was the dev build of this branch, `electron .` from `app/` and not installed over Studio, driven by Playwright. It only read: page reads, the search field, the palette field and Copy. No action, Kill or Hold was taken. The native menu is the real main-process menu; only its popup is captured instead of shown, and each item's role is carried out through the window, as macOS does when you click it. The owner's clipboard was restored afterwards. Each step was checked in the app and its result logged:

**Automate runs** (vikashruhilgit/loomwright, 169 live runs, 50 shown)
- `live-1-run-id-selected-*.png`: a triple-click selects the run id `automate-2026-12-09-005520-L4`. The right-click menu is `Copy (on) · Select All (on)`, and right-click → Copy puts exactly that run id on the clipboard.
- `live-2-pasted-into-search-*.png`: right-click in the empty search field gives `Undo, Redo, Cut, Copy (off) · Paste (on) · Select All (off)`. Right-click → Paste fills it with the run id, and the tab now reads "1 run match".
- `live-3-full-commit-copied-*.png`: the line "Includes runs read from loomwright-meta at 515eb242" shows 8 characters. Its Copy control ("Copy full commit") copies all 40: `515eb2429cdd935be711ecc65142c8dcfb7f8d6d`.
- `live-4-row-copy-control-*.png`: a hovered run row's quiet Copy control copies that row's run id (`automate-2026-12-09-005520-L3`).

**System health → Heaviest processes** (18 live process rows)
- `live-5-health-command-selected-*.png`: row 1's command (pid 42282) is cut off at 341 px of 925 px. A triple-click selects the whole 128-character command, and right-click → Copy puts the full command on the clipboard.
- `live-6-health-command-pasted-*.png`: right-click → Paste into the palette field gives the full command.
- `live-7-health-copy-control-*.png`: the row's Copy command control shows the check after copying the full command, not the visible part.

**`/health` didn't answer at first.** From 16:55 to 17:10 the live `GET /health` didn't answer in three tries: 30 s, 150 s and 330 s. Meanwhile the Dock's summary read load 36 on 12 cores and swap 2.5 GB. A 2-minute probe of the kernel's child processes showed it starting Loomwright 18.16.1's `machine-health.sh --json` two at a time, each running 5–10 s, with a new pair about every 10 s, and never answering. At 17:25 it answered in 3 s at load 2.6. That hang is the kernel's or Loomwright's and is tracked separately; this PR doesn't touch it.
