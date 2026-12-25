# Connectors: one GitHub reach for the GitHub card and Repo policy

History: since D205 there is one pane, with the repos and their merge rules together, so the spec now takes `before-install` and
`after-install` there. The `repo-policy` pictures below are of the pane it replaced.

Before and after screenshots of the Integrations screen, from the built app against the fixture kernel
(`app/e2e/integrations-reach.spec.ts`). The fixture keeps the kernel's real behaviour: the stored reach changes only on
`GET /connectors/github/repos?refresh=1`, and `GET /repos/policy` answers from that stored reach.

Regenerate (macOS): `cd app && npm run build && REACH_EVIDENCE=../docs/evidence/connectors-reach npx playwright test e2e/integrations-reach.spec.ts --workers=1`
(the spec writes the shots without the `before-` / `after-` prefix).

| Shot | What it shows |
|---|---|
| `before-github-card-repos.png` | The repo list's Refresh is a low-contrast ghost icon link at the far right; the installation actions are only on Repo policy. |
| `after-github-card-repos.png` | Refresh is a secondary button, like Studio's other Refresh buttons. "Open the App's installation" and "Install on another account" (the latter only for a public App) sit under the list they change. |
| `before-repo-policy-before-install.png` | The pane header has no Refresh and no read time. |
| `after-repo-policy-after-install.png` | The owner added `studio-fixture/studio` on GitHub through the pane's link and came back to the window: the pane re-read the reach and shows three repos, with its own Refresh and the read time. |
| `after-repo-policy-after-install-reach.png` | The same pane scrolled down: only the other account's repo is still listed as unreached. |
| `before-github-card-access-token-light.png`, `-dark.png` | An App connection that works, with "Access token: expires 9 Nov 19:37" weeks after that date (seen live on 2026-12-24). |
| `after-github-card-access-token-light.png`, `-dark.png` | The same row: "lasts about an hour, renews automatically", with no date. |

On the code before the change, the spec's second test fails at that step: after the install and the window coming back,
`studio-fixture/studio` never appears as a reached repo, because nothing re-read the reach.
