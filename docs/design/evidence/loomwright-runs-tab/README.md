# The one Runs tab (D188)

Screenshots of the built app against the fixture kernel (`app/e2e/fixtures/runs.ts`: made-up names, one live run on five lanes, 94 finished runs). `Update Loomwright: … 404` in the header is a route the fixture kernel does not answer, and the grey sidebar in dark is a capture artefact.

| State | Light | Dark |
|---|---|---|
| Before: Runs | [light](before-runs-light.png) | [dark](before-runs-dark.png) |
| Before: Automate runs (first 1,900px) | [light](before-automate-runs-light.png) | [dark](before-automate-runs-dark.png) |
| After: a live parallel run, 1280px | [light](after-live-wide-light.png) | [dark](after-live-wide-dark.png) |
| After: the same, 820px | [light](after-live-narrow-light.png) | [dark](after-live-narrow-dark.png) |
| After: a parked run | [light](after-parked-light.png) | [dark](after-parked-dark.png) |
| After: a failed read, 820px | [light](after-failed-narrow-light.png) | [dark](after-failed-narrow-dark.png) |

`app/e2e/loomwright-runs.spec.ts` takes the same states plus every filter, with and without a search: `RUNS_SHOTS=<dir> npx playwright test e2e/loomwright-runs.spec.ts`.
