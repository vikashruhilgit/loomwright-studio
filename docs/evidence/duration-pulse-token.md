# Evidence: the `duration-pulse` token is removed, because the app no longer draws it

`docs/design/tokens.json` carried `{ "name": "duration-pulse", "value": "1600ms", "usage": "The working status dot's breathing loop. Removed under prefers-reduced-motion." }`. PR #324 (`08c9b15c`) replaced the breathing dot with the two-ring working mark, which runs on its own literal 2.4s cycle. This file records the check that decided what to do with the token, the change, and the checks run afterwards.

Recorded 2026-11-29 on macOS (Darwin 25.6.0), Node v24.11.1. Base commit `d4a8a587`.

## The choice: removed

The rule: remove the entry unless something under `app/src/` other than its own generated definition reads it. In that case, re-describe it instead.

Before the change, from the repo root:

```
$ grep -rn "duration-pulse" app/src
app/src/styles/tokens.css:118:  --duration-pulse: 1600ms;
```

The only hit is the definition that `app/scripts/tokens.mjs` generates from `tokens.json`. Nothing in the app reads `var(--duration-pulse)`, so the entry was **removed**.

After the change:

```
$ grep -rn "duration-pulse" app/src
$ echo $?
1
```

There is no output (exit 1 means grep found no match).

## The change

- `docs/design/tokens.json`: the `duration-pulse` entry is gone from `duration.tokens`. `duration-slow` is now the last item, so it lost only its trailing comma. `"version": 1` and the `duration` section's `note` are unchanged.
- `app/src/styles/tokens.css`: regenerated with `cd app && npm run tokens`, not edited by hand. Its diff is one removed line, `  --duration-pulse: 1600ms;`.
- `docs/design/design-system/components/StreamingLog/preview.html`: the header `.dot` rule is now `.dot{width:8px;height:8px;border-radius:50%;background:var(--working)}`. It lost `;animation:p var(--duration-pulse) ease-in-out infinite`. The `@keyframes p{…}` line and the `@media (prefers-reduced-motion:reduce){.dot{animation:none}}` line, which only that animation used, are deleted. The card now shows a still `working` dot as a stand-in for the StatusDot slot. The StatusDot card owns the two-ring mark.

What still mentions the token under `docs/design`, outside the mockups and their evidence:

```
$ git grep -n "duration-pulse" -- docs/design ':!docs/design/mockups' ':!docs/design/evidence'
docs/design/design-system/components/StatusDot/README.md:20:The SVG (the `.status-dot[data-state="working"]` element) alone carries the animations: it animates two registered custom properties, `--status-ring-x` and `--status-ring-mix` (both `@property … inherits: true`, so the circles see the animated values), and the rings only read them. The cycle is written as a literal 2.4s; `duration-pulse` is not used here.
```

That sentence is still true and is unchanged.

## Left as they are

The mockups under `docs/design/mockups/`, the files under `docs/design/evidence/`, and the mockup evidence READMEs (`docs/evidence/gui-v2-mockup/README.md`, `docs/evidence/phase-6-integrations-mockup/README.md`, `docs/evidence/phase-8-mockup/README.md`) still name `--duration-pulse`. They record the designs as they were approved, and the app doesn't read them, so this change doesn't touch them. A mockup that embeds its own copy of the token keeps working, because it doesn't load `app/src/styles/tokens.css`.

## Checks

Each command exited 0:

| Command | Result |
|---|---|
| `cd app && npm run tokens` | wrote `tokens.css`; `git diff` shows only the removed `--duration-pulse` line |
| `cd app && npx vitest run scripts/tokens.test.ts` | 1 file, 2 tests passed (`tokens.test.ts` itself unchanged) |
| `cd app && npm ci` | installed |
| `cd app && npm run typecheck` | no errors |
| `cd app && npm test` | 113 files, 3516 tests passed |
| `cd app && npm run build` | built (only the existing chunk-size warning) |
| `bash scripts/check-docs.sh` | `check-docs: OK` |
