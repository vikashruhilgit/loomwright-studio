# Honest errors in the real window (D240)

Written by `STUDIO_EVIDENCE=1 npx playwright test e2e/honest-errors.spec.ts` in `app/`, on a fixture kernel. The actual error is open in each.

| Picture | What it shows |
|---|---|
| `kill-switch-left-a-lane-light.png`, `kill-switch-left-a-lane-dark.png` | The kill switch is on, but one lane could not be confirmed stopped: the line in the menu, its details, and the toast |
| `setting-not-saved-light.png`, `setting-not-saved-dark.png` | Settings, This Mac: a theme that could not be written to disk, said under its row |
| `voice-not-saved-light.png`, `voice-not-saved-dark.png` | Settings, Talk: a voice that could not be saved. The page shows the voice that is kept |
| `talk-refused-light.png`, `talk-refused-dark.png` | A talk that ended because the kernel refused the words. One try, so it no longer says three |
| `connect-no-answer-light.png`, `connect-no-answer-dark.png` | Connecting ClickUp when the kernel takes too long to answer |
| `github-setup-not-started-light.png`, `github-setup-not-started-dark.png` | The GitHub App setup when the kernel failed before GitHub was asked, so GitHub is not blamed |
