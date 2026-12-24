# The Tasks board while the Loomwright runs are not known (D196)

Screenshots of the built app against the fixture kernel (made-up names). Made with
`TASKS_RUNS_EVIDENCE=1 npx playwright test e2e/tasks-runs-unknown.spec.ts --workers=1` in `app/`.

| State | Light | Dark |
|---|---|---|
| The runs are being read for the first time | [light](reading-light.png) | [dark](reading-dark.png) |
| They were read: one run, two lanes working | [light](known-light.png) | [dark](known-dark.png) |
| Back on Tasks while the new read is slow: the earlier reading, with its time | [light](earlier-light.png) | [dark](earlier-dark.png) |
| The read failed | [light](failed-light.png) | [dark](failed-dark.png) |
| The kernel could not read one project | [light](one-project-light.png) | [dark](one-project-dark.png) |
