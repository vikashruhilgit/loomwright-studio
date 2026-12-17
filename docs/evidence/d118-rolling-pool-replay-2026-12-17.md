# D118: the rolling lane pool replayed on copies of the live run (2026-12-17)

The live run `automate-2026-12-09-005520` is a wave run, so it cannot show per-PR mode by itself. This replay ran the
D118 kernel on copies of it, as a wave run and as a per-PR run, and changed nothing live.

## What was copied, and how

| Copy | How | Live source (read only) |
|---|---|---|
| `data/studio.db` | `sqlite3 -readonly ~/.loomwright-studio/studio.db ".backup <scratch>/data/studio.db"` | the live store |
| `wave/` | `cp` of the run's `.supervisor/automate/<run>*` files (not its logs) and `.supervisor/requirements/` | `~/studio-work/loomwright` |
| `perpr/` | the same, plus one line in the copy's `## Run Config`: `- wave_mode: off (source: profile)` | the same |

Loomwright's own reads ran against the copies only:

- `wave-status.json`: active install 18.24.2, `automate-lanes.sh lane-status <run file> --json`. It was run without
  `--refresh`, so it writes nothing.
- `perpr-status.json`: the rolling-pool item 3 tree (`lw-lane-fill-reasons`, not yet released). It ran
  `lane-fill <run file> --write` first, which writes `<run>.fill.json` into the copy, then `lane-status --json`.

The test is `kernel/test/d118-live-replay.test.ts`. It runs only when `D118_LIVE_DIR` is set, and it refuses a path under
the live data dir or the live checkout. The lane script is a stub that answers the captured documents. Every `fire` is
recorded and never run.

## Results (3 of 3 pass)

1. **The wave run reads as it does today.**
   - Mode is `wave` and `fill` is null.
   - L21 (`awaiting_input`) and L22 (`running`) are in wave 8, which is working. Their next steps are "You: answer its
     question" and "The lane: it is working".
   - L19 (`removed`) is "Nobody: the lane is finished".
2. **The same run as a per-PR run shows Loomwright's real fill.** Mode is `per_pr`. The fill reads running 1 of 3:
   - slot 1 is `owner_card`, on L21: "L21 (…) waits on the owner's card toolu_… (AUT-DISMISS)", which you can fix by
     answering it;
   - slot 2 is `same_files`, held by L21: an item that shares `changelog.d` with L21.

   The kernel passes both slots through with their kind, lane and fix. It adds nothing of its own.
3. **Merges.**
   - In the wave run, L21 reading `merged` fires nothing for the lane, because the lane belongs to wave 8. D69's
     wave route is unchanged.
   - In the per-PR run, the same merge fires Loomwright's resumer exactly once, under its claim:
     `fire <run file> --trigger wave_closed --pr https://github.com/vikashruhilgit/loomwright/pull/1221`.
   - A second pass fires nothing new.

## What this does not show

- Loomwright's merge watcher racing the kernel for the claim on a real per-PR merge. That needs a live per-PR run. D118
  records the residual case and the LW follow-up.
- The fill on the released LW. The `fill` field comes from the unreleased item 3 tree. Against 18.24.2, `fill` is null
  and the Lanes tab shows no fill line.
