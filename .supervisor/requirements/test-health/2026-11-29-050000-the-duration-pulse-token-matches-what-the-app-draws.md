# The `duration-pulse` design token says what the app draws now

## Status: done
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/330

**As** the owner of Loomwright Studio,
**I want** `docs/design/tokens.json` to describe only motion the app still draws,
**so that** the design tokens stay the true source for the app's CSS and nobody builds on a breathing dot that no longer exists.

## Why

Found 2026-11-29 after Chat 1 (PR #324, merged `08c9b15c`) replaced the breathing working dot with the two-ring working mark.

- `docs/design/tokens.json:134` still reads `{ "name": "duration-pulse", "value": "1600ms", "usage": "The working status dot's breathing loop. Removed under prefers-reduced-motion." }`.
- On main, nothing under `app/src/` reads `--duration-pulse`. The only hit is its own definition in the generated `app/src/styles/tokens.css:118` (made by `app/scripts/tokens.mjs` from `tokens.json`, and pinned byte for byte by `app/scripts/tokens.test.ts`).
- The new mark runs on its own literal 2.4s cycle. `docs/design/design-system/components/StatusDot/README.md:20` says "`duration-pulse` is not used here", and `docs/design/brand-book.md:82` describes the 2.4s two-ring cycle.
- The approved mockups (`docs/design/mockups/*.html`) carry their own embedded copy of the token block and still use `--duration-pulse` for their `.dot.working` breathing dot and their `.spin` spinner. They are self-contained design records, and nothing reads their copy into the app.

## Acceptance Criteria

- [ ] AC1. `duration-pulse` is either **removed** from `tokens.json` (the default when, as on main today, nothing under `app/src/` reads `--duration-pulse`) or **re-described** to name a real consumer under `app/src/`, if the PR finds one. The PR says which and quotes the `grep -rn "duration-pulse" app/src` output that decided it.
- [ ] AC2. `app/src/styles/tokens.css` is regenerated with `npm run tokens` (never hand-edited), and `app/scripts/tokens.test.ts` passes unchanged or with only the change that follows from AC1.
- [ ] AC3. No other token, value or app style changes. The approved mockups under `docs/design/mockups/` and their evidence READMEs are not edited (their embedded token copies are records of the design as approved).
- [ ] AC4. Any doc under `docs/design/` (outside the mockups and their evidence) that names `duration-pulse` as a live token for the app is brought in line with AC1. `docs/design/design-system/components/StatusDot/README.md` stays correct.

## Non-goals
- Changing the two-ring working mark or its 2.4s cycle.
- Editing or regenerating any mockup or mockup screenshot.
- Any kernel change.

## Priority: Low
**Rationale:** a stale token is drift between the design source and the app; it misleads the next person who reaches for it.

## Validation (must pass before merge)
1. **Static:** `cd app && npm ci && npm run typecheck && npm test && npm run build`, and `bash scripts/check-docs.sh`.

## Depends on
none

## Touches
docs/design/tokens.json
app/src/styles/tokens.css
app/scripts/tokens.test.ts

<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-11-29T02:15:46Z
- **Brief:** .supervisor/jobs/done/2026-11-29-duration-pulse-token-matches-app.md
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/330
