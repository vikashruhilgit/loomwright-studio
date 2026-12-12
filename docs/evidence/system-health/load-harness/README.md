# System health under load: the hang and the fix (2026-12-12)

## 1. The hang, reproduced read-only against the live kernel

`live-probe.sh` sends `GET /health` and `GET /health/summary` with the kernel's own token and counts `machine-health.sh` processes every second. It modifies nothing. The live kernel was the installed build (pid 22202) and Loomwright was 18.16.1, at load 15–20 on 12 cores.

- `GET /health` took **10.3 to 13.3 s** on every try (`live-probe-2026-12-12.log`). That is past the app's 10 s request deadline, and well past the page's 5 s poll, which dropped any answer slower than itself.
- Up to **5** `machine-health.sh` ran at once (`live-probe-2026-12-12-script-count.txt`). This probe's own reads added to that.
- The script alone took 3.8 to 4.3 s at load 17.

## 2. The same polling against `main`'s sampler and the branch's

`harness.mjs` loads a built kernel's `HealthSampler` (from `node scripts/build.mjs --out-dir <scratch>`, not an install). It points it at the real Loomwright 18.16.1 `machine-health.sh` and polls the way the shipped app did: the page every 5 s without waiting, the Dock every 15 s, and the machine watch every 10 s, for 120 s. Every second it counts the scripts this process has in flight. `summarize.py` prints:

```
main-sampler:   load1 79-109;  scripts-in-flight max=3 hist={2: 39, 3: 72}; page n=23 p50=11.6s max=20.3s over10s=23; dock n=8 p50=10.6s max=15.2s over10s=8; watch n=11 p50=11.5s max=18.6s over10s=11; fallback-readings=42
branch-sampler: load1 74-126;  scripts-in-flight max=1 hist={0: 57, 1: 54}; page n=23 p50=0.0s max=36.9s over10s=5; dock n=8 p50=0.0s max=36.9s over10s=2; watch n=11 p50=0.0s max=25.5s over10s=2; fallback-readings=31
```

- **`main`:** two or three scripts were always running. Every read took over 10 s, so every one would have failed at the app's 10 s deadline, and most were the kernel's fallback after `machine-health.sh` hit its 10 s timeout. This is the hang.
- **Branch:** never more than one script. The reads that started before the first reading existed waited for it, and the longest wait was 36.9 s: the 30 s script timeout at load ~120, then the kernel's own fallback. Those reads are the `over10s` ones, and all fit the new 60 s first-read deadline. Every later read answered at once (0.0 s) with its age and `refreshing`. While machine-health.sh kept failing, the kernel's fallback was served, and the first good Loomwright reading replaced it.

The load came mostly from other sessions' CI and test runs on this Mac. It was higher than the 2026-12-11 hang (load ~36).
