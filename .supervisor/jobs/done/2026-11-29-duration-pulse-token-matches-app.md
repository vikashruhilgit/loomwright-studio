# Supervisor Job: The `duration-pulse` design token says what the app draws now

## Environment
- **Project:** ~/orca/workspaces/loomwright-studio/starfish-clone
- **CLAUDE.md:** ✓ Found (fresh)
- **Git:** clean (0 files), branch: main
- **GitHub CLI:** ✓ Authenticated
- **Blockers:** 0 | **Warnings:** 0
- **Source requirement:** .supervisor/requirements/test-health/2026-11-29-050000-the-duration-pulse-token-matches-what-the-app-draws.md
- **Base commit:** d4a8a5876d0bca0e27896f914de0506bc77a94ba

## Feasibility

| # | Check | Verdict | Detail |
|---|-------|---------|--------|
| 1 | Tech Stack Compatibility | GO | A data edit to `docs/design/tokens.json` plus a regeneration by the existing `app/scripts/tokens.mjs` (`npm run tokens`). |
| 2 | Dependency Availability | GO | No new dependency. |
| 3 | Architecture Fit | GO | `tokens.json` is the single source; `tokens.css` is generated from it and pinned byte for byte by `app/scripts/tokens.test.ts`. |
| 4 | Scope vs Supervisor Capability | GO | 3 modified files plus 1 evidence file, a few changed lines: single agent. |
| 5 | Hard Blockers | GO | None. |

**Overall Verdict:** GO

## Task
**Goal:** Remove the stale `duration-pulse` token from `docs/design/tokens.json` (nothing under `app/src/` reads it), regenerate `app/src/styles/tokens.css`, and bring the one non-mockup design doc that still animates with it in line.

**Problem Statement:**
The owner of Loomwright Studio needs `docs/design/tokens.json` to describe only motion the app still draws, because the tokens are the source for the app's CSS.
Currently, `tokens.json` still carries `{ "name": "duration-pulse", "value": "1600ms", "usage": "The working status dot's breathing loop. …" }`, but PR #324 replaced the breathing dot with the two-ring working mark on its own literal 2.4s cycle. On main the only `--duration-pulse` hit under `app/src/` is its own generated definition, `app/src/styles/tokens.css` (`  --duration-pulse: 1600ms;`). Outside the mockups and their evidence, the one doc under `docs/design/` that still consumes it is `docs/design/design-system/components/StreamingLog/preview.html`, whose header `.dot` breathes with `animation:p var(--duration-pulse) ease-in-out infinite`. This misleads the next person who reaches for the token.
Success looks like: no `duration-pulse` in `tokens.json` or the generated `tokens.css`, the StreamingLog preview no longer animating with the removed token, and every app check green.

## Acceptance Criteria
- [ ] AC1. Given base `d4a8a587`, where `grep -rn "duration-pulse" app/src` prints only `app/src/styles/tokens.css:118:  --duration-pulse: 1600ms;`, when the worker runs that grep before editing, then it **removes** the `duration-pulse` entry from the `duration.tokens` list in `docs/design/tokens.json`. It re-describes the entry instead only if the grep shows a real consumer under `app/src/` other than the generated definition. A committed evidence file `docs/evidence/duration-pulse-token.md` records which of the two it chose and quotes the `grep -rn "duration-pulse" app/src` output that decided it, both before the change and after it (expected after: no output). The PR body links to that file.
- [ ] AC2. Given the edited `tokens.json`, when the worker runs `cd app && npm run tokens` (never a hand edit), then `app/src/styles/tokens.css` changes only by losing the line `  --duration-pulse: 1600ms;`, `app/scripts/tokens.test.ts` is unchanged, and `cd app && npx vitest run scripts/tokens.test.ts` passes.
- [ ] AC3. Given the change, when the diff is inspected, then no other token, value or app style changes: `tokens.json` keeps `"version": 1` and every other entry byte for byte (the `duration-slow` entry loses only its trailing comma, which the JSON needs once it is the last item), nothing under `app/src/` changes except `tokens.css`, and no file under `docs/design/mockups/`, `docs/design/evidence/`, or the mockup evidence READMEs under `docs/evidence/*-mockup/` is touched.
- [ ] AC4. Given `docs/design/design-system/components/StreamingLog/preview.html` (a design-system card under `docs/design/`, outside the mockups and their evidence) uses `var(--duration-pulse)` for its header dot, when the worker edits it, then the `.dot` rule keeps `width:8px;height:8px;border-radius:50%;background:var(--working)` but loses `;animation:p var(--duration-pulse) ease-in-out infinite`, and the now-unused `@keyframes p{…}` line and the `@media (prefers-reduced-motion:reduce){.dot{animation:none}}` line are deleted. The result is a still `working` dot, as a stand-in for the StatusDot slot (the StatusDot card owns the two-ring mark). Nothing else in that file changes. `docs/design/design-system/components/StatusDot/README.md` is unchanged; its sentence "The cycle is written as a literal 2.4s; `duration-pulse` is not used here." stays true. After the change, `git grep -n "duration-pulse" -- docs/design ':!docs/design/mockups' ':!docs/design/evidence'` prints only that StatusDot README line.
- [ ] AC5. Given the finished change, when the requirement's static validation runs, then `cd app && npm ci && npm run typecheck && npm test && npm run build` and `bash scripts/check-docs.sh` all exit 0.

## Scope widening
- docs/design/design-system/components/StreamingLog/preview.html
- docs/evidence/duration-pulse-token.md
- accepted: LP-SCOPE 2026-11-29

## File Impact Map

| Group | Files to Modify (lines at base) | Files to Create | Confidence |
|-------|----------------|-----------------|------------|
| tokens | `docs/design/tokens.json` (146), `app/src/styles/tokens.css` (195, regenerated by `npm run tokens`) | — | HIGH |
| design-doc | `docs/design/design-system/components/StreamingLog/preview.html` (40) | — | HIGH |
| evidence | — | `docs/evidence/duration-pulse-token.md` | HIGH |

Verify-only (must stay unchanged): `app/scripts/tokens.test.ts` (42), `app/scripts/tokens.mjs` (120), `docs/design/design-system/components/StatusDot/README.md`.

**Module layout:** every MODIFY path is under the 500-line threshold. The change adds no new responsibility (it removes one token, one generated line and one animation). The only CREATE is the evidence doc.

> **Validator-owned surfaces:** `app/scripts/tokens.test.ts` pins `tokens.css` to the generator's output (folded in as `tokens.css` regenerated, not hand-edited). `scripts/check-docs.sh` greps `docs/design/design-system/components/*/preview.html` for status-hue misuse (`HUES=\{…`, `hue:'(ok|attention|danger|parked)'`). The preview edit adds neither pattern.

### Cited-line premise check

| ref | resolves | premise | deciding line | as of |
|-----|----------|---------|----------------|-------|
| `docs/design/tokens.json:134` | yes | HOLDS | `{ "name": "duration-pulse", "value": "1600ms", "usage": "The working status dot's breathing loop. …" }` | tip 4 minutes ago, fetched <1h |
| `app/src/styles/tokens.css:118` | yes | HOLDS | `  --duration-pulse: 1600ms;` | tip 4 minutes ago, fetched <1h |
| `docs/design/design-system/components/StatusDot/README.md:20` | yes | HOLDS | `The cycle is written as a literal 2.4s; \`duration-pulse\` is not used here.` | tip 4 minutes ago, fetched <1h |
| `docs/design/brand-book.md:82` | yes | HOLDS | `The \`working\` mark is two rings sliding through each other and back on one 2.4s cycle …` | tip 4 minutes ago, fetched <1h |

## Touched-file invariants

> Grounded at base `d4a8a5876d0bca0e27896f914de0506bc77a94ba`. Every worker re-checks the entries for the files in its lanes before hand-back.

- **`docs/design/tokens.json`**: keep valid JSON, read by `app/scripts/tokens.mjs` (`const TOKENS_JSON = fileURLToPath(new URL("../../docs/design/tokens.json", import.meta.url));`) and by `app/scripts/brand-kit.py` (`TOKENS = json.load(open(os.path.join(ROOT, "docs", "design", "tokens.json")))`). With `duration-pulse` gone, `duration-slow` becomes the last list item, so `{ "name": "duration-slow", "value": "240ms"` must end without a trailing comma. Keep `"version": 1`; the generator writes it into the `tokens.css` header (`version ${json.version}`), so changing it would change the CSS beyond AC2. Keep the `"duration"` section's `"note"` unchanged.
- **`app/src/styles/tokens.css`**: generated only, never hand-edited (header: `Do not edit: run \`npm run tokens\`.`). Pinned by `app/scripts/tokens.test.ts` (`expect(checkedIn.equals(generated)).toBe(true);`). Reuse `npm run tokens` (`"tokens": "node scripts/tokens.mjs --write"` in `app/package.json`).
- **`docs/design/design-system/components/StreamingLog/preview.html`**: keep the card header comment `<!-- @dsCard group="Code"` and the `<span class="dot" aria-hidden="true"></span>` markup. Keep the `.dot` base declarations `.dot{width:8px;height:8px;border-radius:50%;background:var(--working)`. Scanned by `scripts/check-docs.sh` (`docs/design/design-system/components/*/preview.html`).

## Subtask Structure

| # | Title | Acceptance Criteria Subset | Est. Files (modify/create) | Skills | Status |
|---|-------|---------------------------|---------------------------|--------|--------|
| 1 | Remove `duration-pulse`, regenerate tokens.css, still the StreamingLog preview dot, record evidence | all | 3 modify, 1 create | `skills/quality-checklist/SKILL.md` | LAUNCHABLE |

### Subtask Contracts

```yaml
# Subtask 1
provides:
  - {kind: "file", path: "docs/evidence/duration-pulse-token.md"}
  - {kind: "symbol", path: "docs/design/tokens.json", name: "duration-slow"}
  - {kind: "symbol", path: "app/src/styles/tokens.css", name: "--duration-slow"}
  - {kind: "file", path: "docs/design/design-system/components/StreamingLog/preview.html"}
requires: []
lanes:
  - "docs/design/tokens.json"
  - "app/src/styles/tokens.css"
  - "docs/design/design-system/components/StreamingLog/preview.html"
  - "docs/evidence/duration-pulse-token.md"
external_requires: []
```

## Parallelism Analysis

single-agent (no fan-out)

### Batch Plan
- **Recommended workers:** 1

## Skill References

| Subtask | Skills |
|---------|--------|
| 1 | `skills/quality-checklist/SKILL.md` |

## Risk Assessment

| Risk | Impact | Mitigation |
|------|--------|------------|
| A trailing comma left after `duration-slow` breaks `tokens.json` parsing (`tokens.mjs`, `brand-kit.py`) | MEDIUM | `npm run tokens` fails fast on invalid JSON, and `tokens.test.ts` runs the generator. Run both before hand-back. |
| A hand edit of `tokens.css` drifts from the generator | LOW | Only `npm run tokens` writes it. AC2 checks that the diff is exactly one removed line. |
| Editing a mockup's embedded `--duration-pulse` copy or a mockup evidence README (AC3 forbids it) | MEDIUM | Lanes exclude `docs/design/mockups/`, `docs/design/evidence/` and `docs/evidence/*-mockup/`. They are design records as approved, and nothing reads them into the app. |
| After the change the StreamingLog preview shows a still dot rather than the two-ring mark | LOW | That is intended and minimal. The card's dot stands in for the StatusDot slot, and redrawing the mark is a non-goal ("Changing the two-ring working mark"). |

## Configuration
- **Workers:** 1
- **Mode:** single-agent
- **Estimated batches:** 1
- **Base Branch:** main

## Handoff
```
/supervisor job: .supervisor/jobs/pending/2026-11-29-duration-pulse-token-matches-app.md
```

## Outcome
- **Status:** completed
- **Completed:** 2026-11-29T02:09:04Z
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/330
- **Branch:** feature/duration-pulse-token-matches-app
- **Files changed:** 4
- **Heal loop ran:** true
- **Heal decision:** PASS
- **Heal iterations:** 0
- **Red team advisory:** disabled
- **Until-mergeable dispatched:** false
- **Test guard:** armed
- **Summary:** Removed the stale duration-pulse token from docs/design/tokens.json, regenerated app/src/styles/tokens.css via npm run tokens (one line removed), stilled the StreamingLog preview dot, and committed docs/evidence/duration-pulse-token.md. Phase 4.5 review PASS on round 1; 1 pre-existing LOW dismissed; required CI green.

## Not verified
- **StreamingLog/preview.html rendered card** — not opened in a browser; checked by diff only (subtask 1)
