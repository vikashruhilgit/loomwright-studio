# Ticking requirements to start them (D194)

Pictures of the built app against the fixture kernel (made-up project, `app/e2e/fixtures/runs.ts`). Before this change the page had no ticks; see [the page as D193 left it](../requirements-runs-shared/after-requirements-light.png).

| | Light | Dark |
|---|---|---|
| A folder ticked while a run is going: "Add to the current run", with the room its limit leaves | [light](folder-ticked-light.png) | [dark](folder-ticked-dark.png) |
| More ticked than the run's limit has room for | [light](past-the-limit-light.png) | [dark](past-the-limit-dark.png) |
| No run going: "Start a run", with Options | [light](no-run-light.png) | [dark](no-run-dark.png) |
| "Check it" on an item that looks already built: the question is written, and the owner sends it | [light](check-it-light.png) | [dark](check-it-dark.png) |

`app/e2e/loomwright-runs.spec.ts` ("D194: …") ticks a folder, adds it to a run and starts a new one on this data. `kernel/test/d194-start-picked-items.test.ts` covers what the kernel accepts, refuses, writes and removes.
