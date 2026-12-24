# The Backlog tab merged into Requirements (D187): pictures

Taken 2026-12-24 in the built app against the e2e fixture kernel, so the lines above the tabs that read "404 · not_found"
are routes the fixture does not serve, not faults of the page.

**Real data.** The before and after pictures use a read-only copy of workspace 3 (`vikashruhilgit/loomwright`): its saved
`/backlog` report (read 2026-12-23, 524 items) and the requirement list the kernel's own code built from a copy of its meta
mirror and the checkout. The conversations and the previewed text are made up. The 524 board rows all have a file, 78
listed files have no board row, and the tab lists 602 rows, each once.

| Picture | Shows |
|---|---|
| [before: Backlog](before-backlog-light.png), [before: Requirements](before-requirements-light.png) | the two tabs on `main` |
| [after, light](after-wide-light.png), [dark](after-wide-dark.png) | the merged tab at 1280 px |
| [narrow, light](after-narrow-light.png), [dark](after-narrow-dark.png) | the same at 720 px |
| [a row open](after-row-open-dark.png) | the "conflict" filter, the board's evidence and the two copies of a changed file |
| [no board, light](no-board-light.png), [dark](no-board-dark.png) | made-up data: a Loomwright version Studio has not checked |
| [conversation, light](conversation-light.png), [dark](conversation-dark.png) | made-up data: `?thread=3` |

The e2e specs that draw the made-up ones: `app/e2e/loomwright-requirement-items.spec.ts` and
`app/e2e/loomwright-requirements.spec.ts`.
