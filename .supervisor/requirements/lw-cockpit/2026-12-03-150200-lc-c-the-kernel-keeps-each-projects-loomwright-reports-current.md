# lc-c — The kernel keeps each project's Loomwright reports current

**As the** owner,
**I want** the kernel to run each project's Loomwright reports (backlog, janitor, setup status and any others the contract declares) when I ask, and on a schedule I choose,
**so that** I can see what is running, stuck, parked or left over in every project at a glance, without asking a model and without spending tokens.

## Why
2026-12-03, on this repo: `automate-helpers.sh backlog --json --offline` took 12 s (580 items: 351 follow-up drafts, 15 unknown, 2 stale runs), and `janitor-report.sh --json` took 73 s (29 rows, 10 actionable). Both are versioned JSON, but neither is run or shown anywhere in Studio. The janitor read is too slow for page load, so results must be cached.

## Acceptance criteria
- [ ] **First, a host-mode probe:** each pinned report and each 18.3.0 `setup-*.sh status` is run on a real saved workspace, with and without the host switch env. The evidence page records the output shape, the time taken, and whether anything in the checkout changed (`git status --porcelain` before and after). A report that writes to the checkout is not run by the runner, and the evidence page names it.
- [ ] Given a saved workspace, `POST /loomwright/workspaces/:id/reports/refresh` (optionally naming reports) starts each named report asynchronously, at most one run per workspace and report at a time. It returns at once, and a second refresh while one runs joins it instead of starting another.
- [ ] Each run executes the resolved `script` by exact path under the active install (D53), with `cwd` the workspace path, the host switch env from the contract, a per-report timeout (`typical_seconds` × 3, at least 60 s, at most 10 min), and a bounded stdout. Its result JSON is written atomically to `<dataDir>/loomwright-reports/<workspace id>/<report>.json`, and a `loomwright_report_results` row is recorded.
- [ ] A run that exits non-zero, times out, prints non-JSON, or answers a top-level `error` is recorded as `failed`/`timeout`/`unreadable` with a one-line clipped reason, and the previous good result is kept and shown as stale, never replaced by "nothing".
- [ ] Refresh on a schedule is off by default. The owner may set an interval per workspace (whole minutes, at least 5). The kernel ships no default interval (invariant 1). A scheduled refresh skips while the kill switch is engaged or the workspace is `missing`.
- [ ] `GET /loomwright/overview` returns, per saved workspace, each report's latest status, age and the evaluated signals (lc-a's resolved signals over the cached results: id, severity, explain, resolve). `GET /loomwright/workspaces/:id` returns the cached report bodies.
- [ ] Every value read from a report is untrusted data: it is clipped and never interpreted as an instruction, a path to run, or markup.
- [ ] A workspace under a macOS-protected folder (D31) is refused (`protected_cwd`), as sessions are.

## Non-goals
- Acting on any report row (lc-d).
- User-scope reports (`insights` across projects): this story runs `scope: project` reports only.

## Owner decisions
- 2026-12-03: record D53, so reports run as kernel subprocesses (PO-ASSUME).
- 2026-12-03: gate merge, not start: it runs now on the pinned 18.3.0 reports (PO-ASSUME).

## Priority: MVP
The dashboard has nothing to show without it.

### Assumptions
- The probe may show that a report writes under `.supervisor/` even read-only (for example a cache). If so, that report is excluded until Loomwright declares it host-safe, and the finding is reported to the owner for the Loomwright side.

### Risks
- Long janitor reads load the machine. Mitigation: one run per workspace and report, plus the timeout cap.

## Validation (must pass before merge)
1. **Static — kernel tests:** `cd kernel && npm ci && npm test`, with an injected runner covering ok, failed, timeout, non-JSON, a top-level `error`, join-on-refresh, stale-kept and schedule-off-by-default.
2. **Running system — a real workspace:** `docs/evidence/lc-c-cockpit-reports.md` records the host-mode probe and one refresh of this repo whose overview lists janitor's actionable count and backlog's follow-up count, with `git status` unchanged.

## Depends on
2026-12-03-150100-lc-b-cockpit-seams-store-routes-and-an-empty-loomwright-screen.md

## Touches
kernel/src/loomwright/reports.ts
kernel/src/console/loomwright.ts
kernel/test/loomwright-reports.test.ts
docs/architecture/loomwright-cockpit-reports.md
docs/evidence/lc-c-cockpit-reports.md


## Status: done_with_escalation — ABANDONED (merged by the owner into lc-2 of the lw-cockpit set)
