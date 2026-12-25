# GitHub App setup

Part of [Phase 6 features](../ARCHITECTURE.md#phase-6-features) and the GitHub App connect ([D36](../decisions/D36.md)); the contract is in [integrations](integrations.md#github-app-connect). Built and documented by the **kernel setup item**: the setup window, the manifest page, the manifest conversion and the five routes, in the integrations feature's `github/app-setup.ts` and `github/app-routes.ts` parts (`kernel/src/integrations/github/`), over the unauthenticated-route mechanism in `kernel/src/features/contribution.ts` and `kernel/src/api/server.ts`. Tests: `kernel/test/integrations-github-app-setup.test.ts` (the flow), `kernel/test/api-unauthenticated-routes.test.ts` (the mechanism and the shipped route table) and `kernel/test/integrations-github-app-contract.test.ts` (the routes as the API serves them).

The setup leaves the owner two clicks on GitHub, Create and Install, and Studio receives and stores the App's key itself. The kernel stores nothing here: it drives a `GitHubAppPort` (`storeApp`, `recordInstallation`, `removeApp`), which the tokens item makes real. Tests use a fake port and a fake GitHub (an injected `fetch`), never the network.

## The flow

```text
app            POST /connectors/github/app/setup (API token)   -> {setup_url, expires_at}; opens the one window
app            opens setup_url in the system browser
browser        GET  /connectors/github/app/start?state=<start>  -> page that posts the manifest to github.com
GitHub         the owner clicks Create
browser        GET  /connectors/github/app/return?code=&state=<create>
                 -> convert the code, port.storeApp, 302 to the App's install page
GitHub         the owner picks repos and clicks Install
browser        GET  /connectors/github/app/installed?installation_id=&setup_action=&state=<install>
                 -> port.recordInstallation, "Done", the window closes
```

| Route | Token | Does |
|---|---|---|
| `POST /connectors/github/app/setup` | API token | Opens the one window (closing any other): `{setup_url, expires_at}`. `setup_url` is the start page on the API's own loopback origin; `expires_at` is the clock plus 10 minutes |
| `POST /connectors/github/app/setup/cancel` | API token | Closes the window: `{cancelled}`, true when one was open |
| `GET /connectors/github/app/start` | none | The page that posts the manifest. Calls nothing on GitHub or the port and writes nothing |
| `GET /connectors/github/app/return` | none | GitHub's `redirect_url`. Converts the `code`, hands the App to `port.storeApp`, redirects to the App's install page (`https://github.com/apps/<slug>/installations/new`) |
| `GET /connectors/github/app/installed` | none | GitHub's `setup_url`. Hands the installation to `port.recordInstallation`, shows "Done — return to Studio", closes the window. `setup_action` is not used |

The manifest is private, has **no `hook_attributes`** (GitHub refuses a loopback webhook URL even when inactive, probe p13), asks for exactly `GITHUB_APP_PERMISSIONS` ([below](#the-apps-permissions)), and has `redirect_url` and `setup_url` on the API's loopback origin. The origin is the one the API server is bound to (`ContributedRouteRequest.origin`, from its `address()`), never the request's `Host` header, which a caller controls. The App's name is `loomwright-studio-<6 hex>`, new on every load of the start page.

## The App's permissions

The manifest's `default_permissions` is the frozen constant `GITHUB_APP_PERMISSIONS` (`kernel/src/integrations/github/app-token.ts`): only the repository permissions Studio uses ([D185](../decisions/D185.md), which supersedes D39's "every repository permission"; D39 had already superseded D36's read-only App). The App's key can use everything the App holds on every repo it is installed on, and whoever installs it sees the whole list.

| Permission | Level | What needs it |
|---|---|---|
| `contents` | write | a session pushing a branch; `GET /repos/{o}/{r}/pulls/{n}` (GitHub lists Contents or Pull requests read) |
| `pull_requests` | write | a session opening a PR; the review-thread reply, PR comment and reviewer-request tools; every PR, diff, file, review and review-comment read |
| `issues` | write | the issue comment tool; a session's issue comments; `GET /repos/{o}/{r}/issues` and the issue comment reads |
| `checks` | write | read: `GET /repos/{o}/{r}/commits/{sha}/check-runs`. Write: only because the session token asks for it (D39); nothing in the kernel writes a check |
| `administration` | read | `GET /repos/{o}/{r}/branches/{branch}/protection` (repo policy detection) |
| `statuses` | read | `GET /repos/{o}/{r}/commits/{sha}/status` (GitHub's page calls it Commit statuses) |
| `metadata` | read | `GET /repos/{o}/{r}`, `GET /repos/{o}/{r}/collaborators?permission=push`, `GET /installation/repositories`; GitHub grants it with any other permission |

The reads use the holder's installation token, which carries all the App holds; the four write tools and a session's token are down-scoped mints. Calls made with the App's own JWT (`GET /app`, `/app/installations`, `/repos/{o}/{r}/installation`, the token mint) and the unauthenticated ones (`GET /apps/{slug}`, the manifest conversion) need no repository permission. Pushing a change to a file under `.github/workflows` needs `workflows`, which a session's token never held (D39), so that is unchanged.

**Source.** The endpoint levels are GitHub's own data behind its "Permissions required for GitHub Apps" page (`github/docs`, `src/github-apps/data/fpt-2022-11-28/server-to-server-permissions.json`), read on 2026-12-24. The names are the `app-permissions` schema of GitHub's REST API description (API version 2022-11-28), which is also what an installation token reports. Organisation, user and enterprise permissions are not asked for. A kernel test pins the whole list, and an app test pins the app's copy of it to the kernel's.

**Adding one later** is a change to the constant, this table and the pinning tests. The owner then adds it on the App's permissions page and each account the App is installed on accepts it; until then the row reads `needs_permissions`.

**An App that holds more** (one made or raised while D39 asked for everything) works and reads `connected`. Its card says it holds more than Studio needs, with a link to the App on GitHub ([app](app.md)). GitHub documents that each account must approve an *added* permission; it does not say what happens for a *removed* one, so whether a cut needs accepting on the installation is **NEEDS VERIFICATION** (probe p16 in [open questions](../OPEN_QUESTIONS.md)).

**An install short of the list** (one created read-only, for example) is read `needs_permissions` and the upgrade route answers the App's permissions page; see [integrations](integrations.md#the-apps-permissions-and-needs_permissions) for the state, the two github.com steps (edit the App's permissions, then accept them on the installation; NEEDS VERIFICATION until the live run, tracked as probe p16 in [open questions](../OPEN_QUESTIONS.md)), the down-scoped `mintSessionToken` and that the token path stays read-only. The manifest flow posts to `github.com/settings/apps/new`, so the App is always the user's own and the address is always `https://github.com/settings/apps/{app_slug}/permissions`.

## The window

In memory only: a kernel restart loses it, and the owner starts again.

- **At most one open.** Opening a new window closes the old one, and the old one's `state`s are refused afterwards (`state_mismatch`). Cancel closes it (`setup_not_open` afterwards).
- **10 minutes** from the clock when it opens (`GITHUB_APP_SETUP_WINDOW_MS`). Past that every browser route answers `setup_expired`; the expired window stays until a new one opens or cancel, so a reload says the same thing.
- **Phases.** *Awaiting create*: the start page may be loaded, and each load mints a fresh create `state` for GitHub's `?state=`, replacing the previous one. The return spends the create `state` and, in the same step, moves the window to *converting* (the conversion and the storing are in flight): a start-page load is refused `state_mismatch` then, so no second create `state` exists and the key is written once. When the App is stored the return mints a single-use install `state`: *awaiting install*. A failure while converting closes the window. The installed route spends it and the window is closed.
- **Every `state` is at least 128 random bits** (256, `node:crypto`) and compared in constant time (both sides hashed first, so the length leaks nothing). Every `state` GitHub carries, the create one and the install one, is single-use: spent on its first use, before anything is awaited, so a replay is `state_mismatch`.
- **A wrong `state` leaves the window as it was.** A local process that guesses cannot end a setup. A terminal failure (a failed conversion, a port failure, an installation id that is not a number) closes the window; the owner uses Set up again.
- **A window cancelled, replaced or expired while the conversion is in flight** stores nothing: the answer is `setup_not_open` or `setup_expired`.
- **A window cancelled, replaced or expired while `port.storeApp` is running** answers `setup_not_open` or `setup_expired`, not the redirect to the install page. The App that call stored is left for the next setup or disconnect: it is not removed, because the key store holds one App and removing it could remove a replacement window's App. A replacement window's `storeApp` can run alongside the old one's; the last to finish wins the key.
- **A window gone while `port.recordInstallation` is running** does not change the answer (the installation is recorded). On `token_write_scoped` (which the real port no longer answers) the App is removed unless a replacement window has moved past *awaiting create* meanwhile, since the stored App may then be the replacement's.

**Recorded deviation from the requirement.** Its scope says the window has "a single-use random `state`". Here the **start** `state` (the one in `setup_url`) can be reused for start-page reloads until the return arrives, because the app's "Open GitHub again" ([DESIGN](../DESIGN.md#github-app-connect)) reopens the same `setup_url`. It only opens the start page; it is never what GitHub carries. Every `state` that GitHub carries (create and install) is single-use. From the moment the return arrives (including while its conversion is in flight), the start `state` opens nothing.

## Why the three browser routes are unauthenticated

GitHub's returns are the owner's browser navigating to a URL: they cannot carry the API token. So exactly three routes are served without it, and every other route, and every WebSocket upgrade, keeps the token check as before. What bounds them:

1. **GET only.** A POST or HEAD to a browser path without the token is 401. The merge refuses an unauthenticated route that is not a `GET`, and the server checks the method itself too, so a hand-built route cannot open a POST.
2. **A fixed path allowlist.** `UNAUTHENTICATED_ROUTE_PATHS` is frozen and holds the three paths. The merge refuses any other path (the kernel refuses to start), and the server checks the list itself. `kernel/test/api-unauthenticated-routes.test.ts` pins that the shipped route table has exactly these three unauthenticated routes and that every other route answers 401 without the token.
3. **The open window.** With no window open a browser route is refused `setup_not_open`, calling nothing.
4. **The single-use `state`** (above), which also appears in the browser's address bar and history, which is why it is spent on first use.
5. **The 10-minute life.**
6. **Fixed responses.** Each page is a fixed text per reason; the request's query string, the `code`, a `state`, a token and every secret are never echoed. Every browser answer carries `Cache-Control: no-store` and `Referrer-Policy: no-referrer` (the `state` is in the URL).
7. **No body is read.** An unauthenticated request's body is drained, never read or parsed, and the handler sees `body` `undefined`.

The residual risk is a local process that can reach the loopback port: it can make a refusal event per request (a `connector_status` event, which posts a card to the owner's thread). It cannot complete a setup without a `state`, and it cannot read the `state`s, which only the owner's browser sees. Rate-limiting refusal events is a possible follow-up.

## The refusals

Each refusal is one fixed page and one `connector_status` event `{connector_id, kind: "github", status, refused}`: `connector_id` and `status` from the GitHub row when one exists, else `null`. The event is the only write: no connector row, port call or Keychain write. A failed event write never changes the answer. The reasons are the closed list `GITHUB_APP_SETUP_REFUSALS` ([integrations](integrations.md#the-setup-refusal-reasons)); `GITHUB_APP_SETUP_STATUS` is the mapping to HTTP statuses.

| Reason | HTTP status | When |
|---|---|---|
| `setup_not_open` | 400 | no window is open: never opened, cancelled, replaced or finished |
| `state_mismatch` | 400 | the `state` is missing, wrong, from another window, the wrong step's, or already spent |
| `setup_expired` | 400 | the window is past its 10 minutes |
| `conversion_failed` | 502 | the `code` is not a short `[A-Za-z0-9_-]` string, or GitHub's conversion did not answer a usable App |
| `install_failed` | 502 | the installation id is not a positive integer, or the port could not record the App or the installation; a port answering `not_implemented` is shown as `install_failed` |
| `token_write_scoped` | 422 | stays in the closed set, and the page and status stay, but the real port no longer answers it: the App may write ([D39](../decisions/D39.md)), so an installation token reporting a write permission is accepted. A port that did answer it would end the setup and have `removeApp` called once |

Success is a `200` for the start page and for "Done", and a `302` for the return's hand-off to GitHub's install page. A port failure whose reason is one of the six is shown with that reason; its `message` is never shown or logged.

## The conversion

`POST https://api.github.com/app-manifests/{code}/conversions`, with no credential and no body, through an injected `fetch` (default the global; redirects are never followed; 15 second timeout). The host (`GITHUB_APP_CONVERSION_HOST`), method and path shape (`githubAppConversionPath`) are constants in `app-setup.ts`, and the `code` is validated as a short `[A-Za-z0-9_-]` string **before** any call, so an invalid one sends nothing. It is the only non-GET call this item makes.

The answer must be a `201` whose body, bounded to 256 KB, has the fields below; it is parsed field by field into `GitHubAppConversion` (`app_id`, `slug`, `name`, `owner_login`, `html_url`, `client_id`) and the `pem`. `client_secret` and `webhook_secret` are **dropped at parse time**: never stored, logged, returned or passed on. The `pem` is passed to `port.storeApp` and goes to the Keychain there; this file never keeps it.

**Recorded deviation, for the owner to confirm.** [D36](../decisions/D36.md) and [integrations](integrations.md#the-two-non-get-calls) put this call inside the GitHub client's allowlist. `client.ts` belongs to the tokens item, so this item sends the conversion from a second call site, `app-setup.ts`. It is that one call site, with the fixed host, method and path shape above. The follow-up is to route the call through the tokens item's client once both lanes have merged.

## The secrets

No page, event, route answer or log line on any path carries the `pem`, `client_secret`, `webhook_secret`, the `code` or a token, and a refusal does not echo a `state` or the query string. The test checks each secret string on the happy path, the conversion failures and every port failure. The one place a `state` is written to a page is the start page's form (the create `state`, which GitHub must carry) and the return's redirect (the install `state`).

## Reconnecting the App a Disconnect left (D176)

Each setup creates a new App (`loomwright-studio-<suffix>`), and Disconnect only deletes the App's Keychain items, so the App stays on GitHub. Disconnecting an App connection keeps its slug and id as `connectors.previous_app_slug` / `previous_app_id` (migration 47; neither is a secret), and the disconnect confirm names the App and links its page, where the owner deletes it. A landed install (a reconnect or a new App) clears both.

`POST /connectors/github/app/reconnect` (`kernel/src/integrations/github/app-reconnect.ts`, owner route, body `{key}`) reuses that App instead of creating another. GitHub never hands back an existing key, so the owner generates a new private key on the App's page and chooses the downloaded file in the Connect sheet; the app reads it once and sends it through the main process, like a pasted token. The kernel signs an App JWT with it for `previous_app_id`, checks that `GET /app` names the same id and slug, picks the installation from `GET /app/installations` (the previous account's, else the App owner's, else the only one), then stores the App and records the installation through the same port the setup uses. Both GitHub calls are GETs, so D36's two allowlisted non-GET calls are unchanged. Refusals are fixed sentences: `no_previous_app`, `already_connected` (409), `key_invalid`, `key_rejected`, `key_mismatch`, `app_not_installed` (422), `github_unreachable`, `install_failed` (502). A failed record removes the App's items again and keeps the previous App recorded. The key and the JWT are never echoed, logged or stored outside the Keychain.

## The App's name, and a rename on GitHub (D176)

The manifest names the App `lw-studio-<github-login>` (`githubAppName` in `app-setup.ts`): the connector's known `account_login`, lowercased, cut to 34 characters, with no trailing hyphen and no random suffix, or the bare `lw-studio` when no login is known. The start page says that if GitHub calls the name taken, the owner changes it on GitHub's page before clicking Create. An owner who renames the App later keeps the connection, because minting needs only the id, installation and key. The connector's Refresh repos and a repo's Read again (its merge rule, D205) both call `GET /app` with the App JWT (`getAppIdentity`, a GET, so it is outside D36's non-GET allowlist), and a changed slug replaces the Keychain slug item and `connectors.app_slug`.

## One connection, every installation (D177)

The connection stores one installation, the owner's (`GITHUB_APP_INSTALLATION_SERVICE`). The App can also be installed on other accounts (an org such as `vendsy`, once the App is public), and Studio uses those installations without a second connection. The holder (`app-token.ts`) keeps one token per installation. A call about a repo (`repoOfPath` in `client.ts` reads it from `/repos/{owner}/{repo}/…`) first uses the stored installation's token, or the installation already known to hold that repo. If GitHub answers 404 or 403, the client asks the holder to `reroute`: one `GET /repos/{owner}/{repo}/installation` with the App JWT, kept for ten minutes, then a token for that installation and one retry. A scoped session mint (`mintScoped`, D39) does the same on a 422 or 404. Only the stored installation's mint failures set `lastMintFailure`, so another account removing the App never marks the connection broken. A Refresh unions the repositories of every installation in `GET /app/installations`, falling back to the stored installation's list if any part fails. The same Refresh, and a Read again, record whether the App is public in `connectors.app_public` (migration 48) from an unauthenticated `GET /apps/{slug}`: 200 is public, 404 private, anything else keeps the old value.
