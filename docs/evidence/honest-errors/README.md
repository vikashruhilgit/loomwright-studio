# Honest errors, second part (D240)

Written by `STUDIO_EVIDENCE=1 npx playwright test e2e/honest-errors.spec.ts` in `app/`, on a fixture kernel. The actual error is open in each.

| Picture | What it shows |
|---|---|
| `kill-switch-left-a-lane-light.png`, `kill-switch-left-a-lane-dark.png` | The kill switch is on, but one lane could not be confirmed stopped: the line in the menu, its details, and the toast |
| `setting-not-saved-light.png`, `setting-not-saved-dark.png` | Settings, This Mac: a theme that could not be written to disk, said under its row |
