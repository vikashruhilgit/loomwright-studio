# Conformance sweep and MCP OAuth window load flakes — plan doc (index document, not an implementable item)

## Status: done (index document — nothing to implement)

## Why now
Dispatched on 2026-11-29 (orca task `task_5e0138559582`), run 4: Tony approved the two load-only kernel failures that test-health 060000 (PR #331) recorded but left out of scope. Each needs a loaded reproduction first and a fix at the cause.

## Order
| # | Item | Depends on |
|---|---|---|
| 1 | test-health 080000 — the conformance "de-admitting any element" sweep passes under full-suite load (timed out in 32/32 loaded runs) | none |
| 2 | test-health 080100 — the integrations-mcp-oauth "window expires" test passes under full-suite load (3/20 and 1/12 loaded failures) | none |

## Run
`/loomwright:automate --backlog .supervisor/requirements/_BACKLOG-2026-11-29-090000-conformance-sweep-and-mcp-oauth-window-load-flakes.md --limit 2`, safe mode: no `--auto-merge`, no `--parallel`. Every PR parks `awaiting_merge`; the owner merges.

## Considered and not queued
- The uncovered git fixtures listed in `docs/evidence/kernel-load-flakes.md` (probe envs, `STUDIO_LIVE` probes, `makeCheckout`): not approved for this run.

## Checklist
- [ ] .supervisor/requirements/test-health/2026-11-29-080000-the-conformance-de-admission-sweep-passes-under-full-suite-load.md
- [ ] .supervisor/requirements/test-health/2026-11-29-080100-the-mcp-oauth-window-expiry-test-passes-under-full-suite-load.md
