# Wright's page of the Browser screen

The built page (D230, D263), light and dark. Every name and address is made up; no site was opened.

| Picture | What it shows |
|---|---|
| `off` | Nobody on the team may use the browser yet. Both buttons only lead to Team |
| `idle` | Somebody may, and there was no task yet |
| `working` | A task at work: the row, the entry in the sidebar, what it did so far, the sign on the bottom bar |
| `done` | Finished: the answer is in Chat |
| `stopped` | Stopped by the owner |
| `lost` | Cut off when Studio stopped |
| `again` | After one press of "Start again": the owner's message was sent once more |
| `folded`, `narrow` | At work with the sidebar folded, and in the smallest window (900 × 560) |

These are the app's own build in a headless browser with stand-in answers from `app/e2e/fixtures/browser-page.ts`, so no window opened. The Mac's window buttons, which sit over the empty top left corner, are missing for that reason. `app/e2e/browser-page.spec.ts` drives the same scenes in the real window on GitHub.

The page Wright reads isn't shown yet, so the list of what it did stands in its place.
