# Requirements and Runs show one list (D193)

Pictures of the built app against the fixture kernel (made-up project, `app/e2e/fixtures/runs.ts`). `before` is `main` at 4eaa117b and `after` is this change, both on the same data.

| | Before | After |
|---|---|---|
| Requirements | [light](before-requirements-light.png), [dark](before-requirements-dark.png) | [light](after-requirements-light.png), [dark](after-requirements-dark.png) |
| Runs | [light](before-runs-light.png), [dark](before-runs-dark.png) | [light](after-runs-light.png), [dark](after-runs-dark.png) |

`app/e2e/loomwright-runs.spec.ts` ("Requirements and Runs show the same items") checks the counts of both tabs on this data.

## A copy of a real project

Run on 2026-12-24 on a copy of the owner's largest project (the project itself was only read): the kernel's own requirements and runs reads, then both tabs rendered from them.

| | Requirements | Runs |
|---|---|---|
| Files, each once | 640 | |
| Ready to start | 18 | 18 |
| Can't start yet | 1 | 1 |
| In the live run | 8 | 8 |
| Drafts, parked, done or abandoned, plans and notes | 113, 4, 418, 78 | |

27 + 113 + 4 + 418 + 78 = 640. The counts were the same with the saved board (a day old) and with no board at all. Three open items looked already built, each named by a merged PR: 1254, 1258 and 1174.
