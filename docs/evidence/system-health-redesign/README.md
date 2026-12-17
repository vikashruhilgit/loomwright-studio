# System health page redesign, and Studio's own processes (D133 PR)

The owner, on 2026-12-17: the System health page "UI for this not looking good". Worst was the Heaviest processes
table: a paragraph above it, full command paths wrapping over several lines, a stray "/" in the Owner column, and
"Not Studio's or Loomwright's" said twice per row. The same screenshot showed a misclassification: Studio's own kernel
(pid 27833, `~/.loomwright-studio/app/0.0.0/dist/daemon.js --launchd`) and the installed app's Electron helpers
(pids 2456 and 2458, `…/Loomwright Studio.app/Contents/Frameworks/Loomwright Studio Helper…`) read as not Studio's.

Screenshots are Playwright's (`app/e2e/system-health.spec.ts`) over the same fixture, light and dark. The fixture's
three live rows carry those command lines. `before/` shows the page before this change, with the rows as the old
classifier labelled them; `after/` shows the redesign, with the rows as the fixed classifier labels them.

## What changed

- **Processes:** each row leads with a short name (`node daemon.js`, `Xcode`, `Loomwright Studio Helper (Renderer)`)
  and its PID. The full command is the name's tooltip and sits in the row's details. Owner is one compact badge, with
  the full owner line as its tooltip. CPU, memory and age are right-aligned tabular numbers, and Kill… stays on a
  leftover's row. The chevron opens the details: full command (copyable), PID, folder (the old stray "/"), owner, and
  the kernel's reason or advice, said once. The explanation is one "About this list" disclosure.
- **Disk free** is a full-width card under the three stats: free space with a plain-ink bar, each volume, where a
  low-disk warning comes from, and the way in to the disk detail page.
- **Pausing and holding** is a label-and-text list (Pause all, Hold a run, New lanes); every sentence and control stays.
- **About these numbers** holds the page's honest limits, closed by default.
- **Studio's own processes** read `Studio kernel` / `Studio app`, with no Kill… (`row-open` shows the kernel's details).

## The classifier fix

`kernel/src/health/attribute.ts` `studioPartOf` checks first, before a session or a working directory. The kernel is
the reading kernel's own pid, or a node running `<data dir>/app/<version>/dist/daemon.js`. The app is a program
inside `Loomwright Studio.app` (its main binary and helpers). A dev kernel built in a checkout is not Studio's live
kernel and keeps the checkout rule. Loomwright's `machine-health.sh` reading goes through the same check, so an
`other` or `checkout_orphan` owner from Loomwright can't make Studio killable. The test built from the three live
command lines (`kernel/test/health.test.ts`, "live case: pids 27833, 2456, 2458") fails on the old code.
