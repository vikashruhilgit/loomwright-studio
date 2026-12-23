# Lane `end` fixture (D179)

`lane-status-202218.json` is the live run automate-2026-12-17-202218's `automate-lanes.sh lane-status <parent> --json`,
lanes L15 to L21 only, as Loomwright e3133318 (loomwright#1293, the first to emit `end`) printed it on 2026-12-23
(`generated_at` 2026-12-23T11:06:19Z). It ran in a scratch clone holding a copy of the run's `.supervisor/automate/`
files, so the live checkout was only read. Each kept lane keeps the keys `parseLaneStatusDetail` reads, plus `outcome`
and `end`; the run-level `waves`, `next_wave` and `fill` are emptied. Machine paths are scrubbed to `{{CHECKOUT}}` and
`{{LANES_ROOT}}`; every other value is verbatim, one line, as Loomwright prints it.

What it holds: L15 (#1284) and L17 (#1286) landed (`end: null`); L16 was deferred after a no-PR stop and its item was
done by L17 in #1286; L18 to L21 were each deferred over a clash with L15, cleared since, and requeued — retried as
L21, which itself waits for a retry.
