# Turning drafts into requirements (D195)

Pictures of the built app against the fixture kernel (made-up projects, `app/e2e/fixtures/runs.ts` and `app/e2e/loomwright-requirements.spec.ts`). Before this change drafts had no ticks and could only be discussed one at a time; see [the page as D193 left it](../requirements-runs-shared/after-requirements-light.png).

| | Light | Dark |
|---|---|---|
| Two drafts ticked: "Turn into requirements" | [light](ticked-light.png) | [dark](ticked-dark.png) |
| The requirement is published: the conversation offers to close the three drafts it covers | [light](covered-light.png) | [dark](covered-dark.png) |
| Two closed, one closed here but not published: "Publish again" | [light](partly-light.png) | [dark](partly-dark.png) |

`kernel/test/d195-drafts-into-requirements.test.ts` covers what the kernel accepts, refuses and closes. The run against Loomwright 19.1.0 and 19.2.0 is in `docs/OPEN_QUESTIONS.md` (D195).
