# Loomwright settings: one row pattern (D139)

The owner's verdict on the "This machine" group after D130 (2026-12-18): "not looking good, and it's not consistent".
Four rows had four layouts, a disabled grey Save sat next to an outlined Turn on, explanations and a CLI flag were still
inline, and each status line repeated its control. These shots are of the same fixture kernel in the owner's state
that day: 2 runs at once, no lane limit with 3 lanes running, nobody watching the machine, Stuck lanes on its default.

| View | Before | After |
|---|---|---|
| This machine | [light](before-machine-light.png) · [dark](before-machine-dark.png) | [light](after-machine-light.png) · [dark](after-machine-dark.png) |
| This machine, Runs at once edited and Watch's About open | | [light](after-machine-editing-light.png) · [dark](after-machine-editing-dark.png) |
| This machine in a narrow window, an out-of-range lane limit | | [light](after-machine-narrow-light.png) · [dark](after-machine-narrow-dark.png) |
| A project's Run settings | [light](before-run-settings-light.png) · [dark](before-run-settings-dark.png) | [light](after-run-settings-light.png) · [dark](after-run-settings-dark.png) |
| System health's machine cards, Disk free | [light](before-disk-card-light.png) · [dark](before-disk-card-dark.png) | [light](after-disk-card-light.png) · [dark](after-disk-card-dark.png) |
| Disk free with About open | | [light](after-disk-card-about-light.png) · [dark](after-disk-card-about-dark.png) |

## The row pattern

Every setting is one `SettingRow` (`app/src/screens/loomwright/parts.tsx`) in three columns:

1. **Title, About, status.** About is a small button beside the title. Its text opens under the row, unchanged. The
   status is one short line saying what the control doesn't: whether the value is set or a default, and live facts
   ("3 lanes are running now", "None running now, 3 waiting to start"). It never repeats the control's value and never
   names a flag.
2. **The control**, in a column 20rem wide on every row, so every control starts at the same x. A number is 7.5rem, with
   a placeholder that says what empty means ("One at a time", "No limit"). A select fills the column and names each
   choice shortly. Its full words are in the option's tooltip and in About.
3. **One action slot**, 5.5rem, that keeps its width when empty. Its primary button (Save, Turn on, Change, Remove)
   shows only while the control holds a change that can be saved. Enter in a number field saves too.

A setting that isn't one value (Questions, Standing answers, the Manager's answers) sits on the same surface as a panel.

## What moved where

| Before | After |
|---|---|
| "2 runs at once, across every project." beside a box showing 2 | "None running now." (the box shows 2; the header says every project) |
| "Not set: no limit on lanes across runs; each run keeps its own --parallel. 3 lanes are running now." | "No limit. 3 lanes are running now." (--parallel stays in About's text, unchanged) |
| Hints "1 to 32; empty is one at a time." under each box | The box's placeholder, the error on a bad value, and a line in About |
| Watch this machine: a crew picker plus Turn on, a separate Turn off, and the no-rule paragraph inline | One picker, "Off: nobody watches" first. Turn on, Change or Turn off appears on a change, then the same confirm step. Status: "No hold rule is set." The full rule paragraph and the tool are in About |
| Stuck lanes: uppercase MINUTES / THEN labels, a full-width select repeating the status | `[20] min [Wake, then ask me]` in the control column. Status: "Not set, so the default runs." or "Set by you. Use the default". Each action's full words are in About |
| Run settings: Manager, Wave PR, Merging and merge overlaps as stacked forms with grey "Save … setting" buttons | Four rows in a "This project" list: the same pattern, the repo named in About |

## The Disk free card (System health)

The owner, on the same day, of D133's card: "what is this big button, here it should be a detail button with an info
icon for the detail description". The card had a full-width link button, "/" and "/System/Volumes/Data" listed twice
with the same numbers (one APFS container), the raw temp path inline, and the low-disk warning text always shown.

| Before | After |
|---|---|
| A full-width "What is using the space, and what is safe to clean ›" button | A compact "Details ›" link in the card's header (same route, `#/health/disk`); the sentence is its tooltip and the first line of About |
| Two rows, "62.8 GB free of 460 GB" for "/" and again for the Data volume | One figure, "62.8 GB free", a bar like Memory's, and one line: "of 460 GB · / and Data volume · your home and temp files". Volumes that read different numbers get a line each |
| "holds /Users/…, /var/folders/…/T/" inline | "your home and temp files"; every volume with its full paths (home as `~`) is in About |
| The low-disk warning explanation, always shown | In About, word for word |

The card now has the CPU, Memory and Swap cards' shape: a label, a big figure, a quiet line. The four sit in one row
(two below 900px, one below 560px).

## Regenerate

```bash
cd app && npm run build && SETTINGS_ROWS_SHOTS=../docs/design/evidence/loomwright-settings-rows npx playwright test e2e/loomwright-settings-rows.spec.ts --workers=1
```

That writes `<view>-<theme>.png`. Rename them with an `after-` prefix. The `before` set came from `aa0c37f8` (main,
after D130) with the first two tests of the same spec.

The Disk free shots come from `e2e/system-health.spec.ts` ("System health's Disk free card…") with
`HEALTH_SHOTS=<dir>`, which writes `system-health-disk-card[-about]-<theme>.png`; rename with an `after-` prefix. The
`before` pair came from the first screenshot of that test, run against `11e8b741`'s Health screen.
