# Evidence: the MCP OAuth "window expires" test did not fail in 20 loaded full-suite runs at `969cfd5a`, so it is not changed

The test is `kernel/test/integrations-mcp-oauth.test.ts`: "the loopback listener (AC6) > closes the listener when the window expires, and the outcome says so" (base line 259). It opens a window with `oauth({ windowMs: 40 })`. Earlier loaded runs recorded it failing with `Error: open refused: window_expired` at `openOk` (`test/integrations-mcp-oauth.test.ts:91:25`):

| Where | Tree | Failed / loaded full-suite runs |
|---|---|---|
| [kernel-load-flakes.md](kernel-load-flakes.md), round 1 | `48131571` | 3 / 20 |
| [kernel-load-flakes.md](kernel-load-flakes.md), round 1 | round 1's fix (`maintenance.auto false` in `run-confinement.test.ts`) | 0 / 20 |
| [kernel-load-flakes.md](kernel-load-flakes.md), round 2 | round 2's fix | 1 / 12 (run 10) |
| [kernel-conformance-sweep-load.md](kernel-conformance-sweep-load.md), measurement at base (AC1) | `48be488d` | 0 / 10 (run 1's other failure was a different test in the same file) |
| [kernel-conformance-sweep-load.md](kernel-conformance-sweep-load.md), the earlier round of 10, before its memo test | PR #333 without the memo test | 2 / 10 (runs 2 and 7) |
| [kernel-conformance-sweep-load.md](kernel-conformance-sweep-load.md), its final round (AC4) | `70591517` (PR #333 before review iteration 1; differs from `969cfd5a` only by 12 lines in `loomwright-conformance.test.ts`) | 0 / 10 |

This file records the reproduction attempt (AC1) at base `969cfd5a`. **The failure did not reproduce in 20 loaded full-suite runs.** By AC1's own branch, nothing else changes: the test file is unchanged, and AC2 (timing the cause), AC3 (the fix) and AC4 (the loaded runs after a fix) were not attempted.

## Machine

All runs were on 2026-11-29 on one machine: an Apple M4 Pro with 12 logical CPUs (`sysctl -n hw.ncpu`) and 24 GiB of memory, macOS 26.6.2 (Darwin 25.6.0), Node v24.11.1 and vitest 5.0.3 (`npx vitest --version`). CI runs on `ubuntu-latest`. The local load simulates contention; it is not CI.

## Reproduction attempt (AC1)

Base: `969cfd5a`, with no change to any file (`git status --short` empty before the loop).

Load: 24 `yes > /dev/null` processes (twice the CPU count), started before the loop. Their PIDs were recorded and killed by PID in an `EXIT` trap. After the loop, `kill -0` on each of the 24 recorded PIDs found none alive, and `ps aux | grep -c "[y]es$"` printed 0.

```sh
RUNS=$(mktemp -d)   # outside the repo; the reports and logs are not committed
pids=()
cleanup() { for p in "${pids[@]}"; do kill "$p"; done; }   # then kill -0 on each PID, and ps
trap cleanup EXIT
for i in $(seq 1 24); do yes > /dev/null & pids+=($!); done
cd kernel
for i in $(seq 1 20); do
  npm test -- --reporter=default --reporter=json --outputFile.json="$RUNS/run-$i.json" > "$RUNS/run-$i.txt" 2>&1
  echo "run $i rc=$?"
done
```

The test's status and duration in each run are read from the JSON report. Each run's duration covers the whole test: the fake server's start, `open()`, the 40 ms window and the closed-port check. So it does not measure `open()` against the window.

| Run | This test | Its duration | Full suite (exit status) | Other failing tests |
|---|---|---|---|---|
| 1 | passed | 52 ms | exit 0 (5663 passed, 23 skipped, 0 failed) | none |
| 2 | passed | 126 ms | exit 0 | none |
| 3 | passed | 182 ms | exit 0 | none |
| 4 | passed | 148 ms | exit 0 | none |
| 5 | passed | 111 ms | exit 0 | none |
| 6 | passed | 212 ms | exit 0 | none |
| 7 | passed | 50 ms | exit 0 | none |
| 8 | passed | 53 ms | exit 0 | none |
| 9 | passed | 123 ms | exit 0 | none |
| 10 | passed | 74 ms | exit 0 | none |
| 11 | passed | 54 ms | exit 0 | none |
| 12 | passed | 62 ms | exit 0 | none |
| 13 | passed | 80 ms | exit 0 | none |
| 14 | passed | 120 ms | exit 0 | none |
| 15 | passed | 57 ms | exit 0 | none |
| 16 | passed | 52 ms | exit 0 | none |
| 17 | passed | 71 ms | exit 0 | none |
| 18 | passed | 128 ms | exit 0 | none |
| 19 | passed | 55 ms | exit 0 | none |
| 20 | passed | 129 ms | exit 0 | none |

**This test passed 20 / 20.** Every run had the same counts (5663 passed, 23 skipped, 0 failed of 5686). Each loaded run took 70 to 75 s. No test failed in any run, so there is no failing output to record.

## What this does and does not show

On this exact `kernel/` tree, the test has passed these 20 loaded full-suite runs. The 10 in the final round of [kernel-conformance-sweep-load.md](kernel-conformance-sweep-load.md) ran `70591517`, whose `kernel/` tree differs from this one only by the 12 lines review iteration 1 added to `loomwright-conformance.test.ts` (`git diff --stat 70591517 969cfd5a -- kernel/`); `oauth.ts` and the OAuth test are the same. Counting those, it has passed 30 in a row. A clean stretch is not new, though, and twice it was followed by failures on the next tree: round 1's fixed tree passed 20 / 20 in [kernel-load-flakes.md](kernel-load-flakes.md), then the failure came back on round 2's tree (1 / 12); and `48be488d` passed 10 / 10 in the base measurement of [kernel-conformance-sweep-load.md](kernel-conformance-sweep-load.md), then it came back on PR #333's tree without the memo test (2 / 10). At the earlier observed rates, 20 clean runs by chance would have a probability of about 0.18 at 1 / 12, 0.04 at 3 / 20 and 0.01 at 2 / 10, and 30 of about 0.07, 0.008 and 0.001. Pooled over every earlier tree (6 failures in 72 runs, the 0 / 20 and 0 / 10 included), the rate is 1 / 12, so again about 0.18 for 20 runs and 0.07 for 30. So the clean runs (20 on this exact tree, 30 with the near-identical one) are weak evidence, not proof, that the failure rate on this tree is lower than on the earlier trees, at least on this machine.

That does not show the race is gone. The test and `kernel/src/integrations/mcp/oauth.ts` are unchanged, and the candidate mechanism can be read in the source. I did not time it, so it is neither confirmed nor refuted here. `open()` arms the window's real-time timer, `win.timer = setTimeout(…, windowMs)` (`oauth.ts:305`), before it awaits the listener bind, discovery and registration. The comment at `oauth.ts:303` explains why the slot is taken that early (`current = win;` at `:304`): a second connect finds the window. The comment at `oauth.ts:297` and `unlessGone` (`oauth.ts:302`) show that an expiry during an in-flight network step is meant to end the open at once. With the production window (`MCP_WINDOW_MS`, 10 minutes), that is the intended behaviour. With the test's 40 ms window, if the timer fires while one of those three awaits is still pending, `open()` returns `window_expired`, and `openOk` throws. After registration, `open()` runs synchronously to its return. I did not measure what changed between the trees that might have lowered the rate.

## Not done (AC2 to AC4)

Not attempted, because AC1 did not reproduce the failure: timing `open()`'s steps (AC2), changing the test (AC3) and the loaded runs after a fix (AC4). No file under `kernel/src/` or `kernel/test/` changes (AC5). The PR says so.

## Validation

- Unloaded, `cd kernel && npm test` exited 0 on this tree (5663 passed, 23 skipped, 0 failed). This test passed in 72 ms.
- `bash scripts/check-docs.sh` printed `check-docs: OK` and exited 0.
