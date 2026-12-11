# Queue rows own only their own run; Automate runs: In progress, then Done, lanes nested (2026-12-11)

Live case: run `automate-2026-12-09-005520` (`--parallel 3`, 42 items from many plans) in the owner's checkout
`~/studio-work/loomwright`. Before this change, four other plans' rows claimed the run (or its lane file `-L5`) with
Stranded/Resume or "Reading its run", the run's own plan fell through to Start, and the Automate runs list mixed lane
rows with the parent and finished runs by start time.

## How this evidence was read (read only)

- This branch's kernel read functions (`readAutomateHistory`, `listPausedRuns`) ran over the live checkout through a
  vitest harness ([`live-reads.harness.ts.txt`](queue-run-ownership/live-reads.harness.ts.txt)). Nothing was written in
  the checkout; no kernel or app was rebuilt, installed or restarted.
- `listPausedRuns` read a copy of `~/.loomwright-studio/studio.db` taken with `sqlite3 -readonly … ".backup"`.
- The screenshots are the built app (this branch) against the e2e fixture kernel serving those two JSON answers:
  `LIVE_AUTOMATE_RUNS=… LIVE_PAUSED_RUNS=… QUEUE_ROWS_SHOTS=… npx playwright test e2e/loomwright-queue-rows.spec.ts -g "span several plans|card for that run"`.

## The kernel's answers

```
automate-runs page: total 94 rows (lane files nested); first rows:
  automate-2026-12-09-005520  running  lanes: L1 done, L2 done, L3 done, L4 paused/awaiting_merge, L5 paused/awaiting_merge
  automate-2026-12-08-223227  done  lanes: -
  automate-2026-12-05-155414  done  lanes: -
  automate-2026-12-03-052437  done  lanes: L1 done, L2 done, L3 done, L4 done, L5 done, L6 done, L7 done
plans listing the run (own, shared_items):
  own=true  shared=42  All open items, one parallel run — plan doc (index document, not an im
  own=false shared= 5  Trusted merge and hands-off close-out — plan doc (index document, not 
  own=false shared= 2  Right-sized /automate routing — plan doc (index document, not an imple
  own=false shared= 2  Generic PR claim and usage budget — plan doc (index document, not an i
  own=false shared= 5  Host contract for Studio's action area — plan doc (index document, not
  own=false shared= 3  Selvedge app-aware checks: response reads, read-only and ready, and a 
  own=false shared= 3  Lane resume and close-out gaps (#964) — plan doc (index document, not 
  own=false shared= 5  Plain language to the owner — plan doc (index document, not an impleme
  own=false shared=15  archive-approved
lane run files under any plan: 0
waves: {"current": 2, "built": [{"wave": 1, "round": 2, "pr": 1148, "merged": true}], "closed_out": 3}
paused-runs for the checkout: [('automate-2026-12-09-005520', 'stranded', 'manager_not_assigned')]
```

## Screenshots

| | Light | Dark |
|---|---|---|
| Automate runs, Backlogs: only "All open items" carries the run (Stranded, wave progress); the others say they share items and keep Start | ![](queue-run-ownership/live-backlogs-light.png) | ![](queue-run-ownership/live-backlogs-dark.png) |
| Automate runs, In progress: the parent with its lanes nested (`L1–L3 done · L4, L5 waiting for merge`), expanded | ![](queue-run-ownership/live-runs-in-progress-light.png) | ![](queue-run-ownership/live-runs-in-progress-dark.png) |
| Queue: the run's card, Stranded, Resume, wave progress; no card for a lane | ![](queue-run-ownership/live-queue-light.png) | ![](queue-run-ownership/live-queue-dark.png) |

## Seen, not changed here

Resume on the run's Queue card is disabled: "Its project no longer has this Manager". That is the kernel's
`paused-runs` answer on the db snapshot (`blocked: manager_not_assigned`, from `pageRunRefusal` in
`kernel/src/gui/paused-runs.ts`), unchanged by this branch. Whether the live kernel says the same was not checked.
