# Honest errors in the real window (D240)

Written by `STUDIO_EVIDENCE=1 npx playwright test e2e/honest-errors.spec.ts` in `app/`, on a fixture kernel. The actual error is open in each, except where the row says so.

| Picture | What it shows |
|---|---|
| `kill-switch-left-a-lane-light.png`, `kill-switch-left-a-lane-dark.png` | The kill switch is on, but one lane could not be confirmed stopped: the line in the menu, its details, and the toast |
| `setting-not-saved-light.png`, `setting-not-saved-dark.png` | Settings, This Mac: a theme that could not be written to disk, said under its row |
| `voice-not-saved-light.png`, `voice-not-saved-dark.png` | Settings, Talk: a voice that could not be saved. The page shows the voice that is kept |
| `talk-refused-light.png`, `talk-refused-dark.png` | A talk that ended because the kernel refused the words. One try, so it no longer says three |
| `connect-no-answer-light.png`, `connect-no-answer-dark.png` | Connecting ClickUp when the kernel takes too long to answer |
| `github-setup-not-started-light.png`, `github-setup-not-started-dark.png` | The GitHub App setup when the kernel failed before GitHub was asked, so GitHub is not blamed |
| `runs-not-read-light.png`, `runs-not-read-dark.png` | A project's runs that couldn't be read, in the kernel's own words. The update line above it failed too |
| `project-settings-not-read-light.png`, `project-settings-not-read-dark.png` | A project's settings that couldn't be read: each says what is not known |
| `machine-settings-not-read-light.png`, `machine-settings-not-read-dark.png` | The machine's Loomwright settings that couldn't be read, with the details closed |
| `tasks-not-read-light.png`, `tasks-not-read-dark.png` | Tasks when the kernel failed inside. The other screens' cards say it the same way |
| `health-not-read-light.png`, `health-not-read-dark.png` | System health on the Mac, refused in the kernel's own words |
| `thread-not-read-light.png`, `thread-not-read-dark.png` | A chat thread that couldn't be read |
| `tasks-not-read-narrow-light.png`, `tasks-not-read-narrow-dark.png` | The same in the narrowest window: where the sentence wraps, the icon follows its last word |
| `team-not-read-light.png`, `team-not-read-dark.png` | Team when it couldn't be read |
| `integrations-not-read-light.png`, `integrations-not-read-dark.png` | Integrations: the icon and the details are in the red box |
| `band-kernel-error-light.png`, `band-kernel-error-dark.png` | The window's band when the kernel answered its check with an error |
| `one-connection-dropped-light.png`, `one-connection-dropped-dark.png` | One read whose connection broke off while the kernel was there: no band, and the actual error opens |
| `menubar-not-read-light.png`, `menubar-not-read-dark.png` | The menu bar panel when the kernel's state couldn't be read |
