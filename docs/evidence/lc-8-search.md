# lc-8 evidence: search on every Loomwright list

Requirement: `.supervisor/requirements/lw-cockpit/2026-12-04-190000-lc-8-search-on-every-loomwright-list.md` (on `loomwright-meta`). Built directly in a session on 2026-12-04, on top of lc-7 (#369). No step spent Claude tokens or touched a `vendsy/*` repo.

## Validation 1: static

- `cd kernel && npm test`: 182 files passed, 1 skipped; 6128 tests passed, 27 skipped.
  - It includes the route's `?q=` test: matches by run id, item path, owner's reason and PR number, every term required, `total` counting matches across pages, blank text as no search, and over 200 characters refused `400`.
- `cd app && npm test`: 129 files, 3786 tests passed.
  - It includes `Search.test.tsx` (7 tests): the match rule, then Backlog (filters, opens Done, counts "N of M", Escape clears), the text kept across tabs with each tab's no-match line, Cleanup, Setup and Actions filters, a fresh box on another workspace, the Automate runs debounce (no kernel read before 250 ms, then one with `q`), and the overview filter.
- Both typechecks clean. `scripts/check-docs.sh`: OK.

## Validation 2: the running system

The kernel was built from this branch and the service reinstalled. The installed build's reader, on Studio's real clones:
- loomwright-studio, `lc-3` → 2 runs: `automate-2026-12-03-162227` and its lane `…-L3`. Both are found from the meta branch, among 202 runs.
- loomwright-studio, `#357` → 2 runs: lc-4's lane `…-L4` and the coordinator. That's a PR number search.
- Loomwright, `generic claim` → 0 runs. That backlog has never run (see the lc-7 evidence).

**Not walked in the app.** The tab's search box was not typed into in the installed app. Studio's freshly relaunched window takes no background clicks until it has been focused (this happened twice in lc-7's walk). The filtering is covered by the app tests above.

## Limits

- A tab other than Automate runs searches what it already holds. The Backlog tab searches the backlog report's items, not files the report didn't read.
- Insights searches each report's row (name, status, reason), not the report body's free text.
- The search box's text is kept per workspace page, not in the URL, so a deep link opens with an empty box.
