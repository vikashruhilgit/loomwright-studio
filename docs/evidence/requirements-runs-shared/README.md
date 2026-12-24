# Requirements and Runs show one list (D193)

Pictures of the built app against the fixture kernel (made-up project, `app/e2e/fixtures/runs.ts`). `before` is `main` at 4eaa117b and `after` is this change, both on the same data.

| | Before | After |
|---|---|---|
| Requirements | [light](before-requirements-light.png), [dark](before-requirements-dark.png) | [light](after-requirements-light.png), [dark](after-requirements-dark.png) |
| Runs | [light](before-runs-light.png), [dark](before-runs-dark.png) | [light](after-runs-light.png), [dark](after-runs-dark.png) |

`app/e2e/loomwright-runs.spec.ts` ("Requirements and Runs show the same items") checks the counts of both tabs on this data.

## While it loads (D192)

| | Light | Dark |
|---|---|---|
| Requirements, first read: no group and no count yet | [light](requirements-first-load-light.png) | [dark](requirements-first-load-dark.png) |
| Back on Requirements while it is read again: the earlier list, and its time | [light](requirements-return-light.png) | [dark](requirements-return-dark.png) |
| Runs, the run read but its items not yet: Ready to start gives no count | [light](runs-items-loading-light.png) | [dark](runs-items-loading-dark.png) |

`app/e2e/loading-system.spec.ts` takes these. The Runs tab's own first read and return are in [the loading system's evidence](../../design/evidence/loading-system/README.md).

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
