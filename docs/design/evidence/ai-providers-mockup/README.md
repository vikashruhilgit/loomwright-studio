# AI providers mockup: checks, structure and build plan

Status: approved by the owner on 2026-12-24 with all three recommendations (D201). Step 1 of the build plan is built; the page is not. Mockup: `docs/design/mockups/ai-providers.html` (one file; its token block is the output of `node app/scripts/tokens.mjs`). It fills D143 ruling (1). Pictures are beside this file.

## What was checked (2026-12-24, this Mac, Loomwright 19.1.0)

No prompt was sent to any AI, and no credential was read or printed.

| Tool | Free sign-in check | Signed in | Signed out (empty scratch HOME) | Time |
|---|---|---|---|---|
| Grok 1.0.97 | first line of `grok models` | "You are logged in with grok.com." | "You are not authenticated." | 2.7 s |
| Cursor 2026.11.22 | `cursor-agent status --format json`, field `isAuthenticated` | `true` | `false` | 1.1 s |
| Codex, Gemini, Copilot, Ollama | not installed, so not probed | | | |

- **Both exit 0 when signed out.** The exit code proves nothing; only the known words or the field count, and anything else is "not known".
- **`grok models` lists models even when signed out** (a shorter list), so a list is not proof of a login.
- **Cursor's JSON also holds the owner's name and email.** The kernel must keep only `isAuthenticated`, and must not log the rest.
- **Signed in is not usable.** `setup-providers.sh check --no-smoke` (no model call) reports Cursor as `not_logged_in_isolated (ok in your shell)`: the login is in the Keychain and does not reach the clean HOME a routed step gets. It also reports Cursor `unpinnable`, so no edit steps. Grok's login file is passed (`PROVIDER_LOGIN_FILES`), but its row is `not graded`: only the full check, which sends a prompt, proves a run can use it. That was not run.
- **Codex, Gemini and Copilot declare no login files and no variables** in their `provider-<name>.sh` (each says "NOT PROBED"), so installing them would not help a run yet.
- `loomwright`: Grok is granted for reading and for the three edit steps; `loomwright-studio`: for reading. In both, all 17 steps are on Claude (`setup-routing.sh status --json`).
- `grok` and `cursor-agent` are both found on the PATH of the installed service, so ruling (7) is not in the way on this Mac today.

Examples in the mockup, not read: the subscription token's state, the crew menu's model names, and every situation except "Your Mac today".

## Rules the build keeps

- **Four answers stay apart, each with its own test:** not installed, not signed in, signed in, not known. When `shell_ok` is false, `machine.ts` gives every CLI `found: false`; the page must read `shell_ok` first and never say "not installed" then.
- "Signed in" and "runs can use it" are two facts. The second comes only from Loomwright.
- Only this page asks for the sign-in checks, on open (cached ten minutes) or on "Check again". `GET /detect` as Team and the AI steps use it stays as cheap as today.
- Both billing choices keep their routes, refusals and words (`ProviderChoice.tsx`, `RunsProviderChoice.tsx`), with the pending and "started with a flag" notes. The subscription token's terminal steps move under its row.
- "Open Terminal" opens the app and types nothing. Studio takes no part in the sign-in.
- Kernel unreachable: the last known values, marked so, as today. Loading uses the loader of D192.
- Other AIs never run as crew (D143 ruling 3). Bedrock, Vertex and Foundry are not listed.

## Build plan

1. **Kernel:** sign-in checks for Grok and Cursor and their model lists, asked for only by this page (`kernel/src/detect/catalog.ts`, `machine.ts`, `detector.ts`, `kernel/src/gui/detect.ts`).
2. **App:** the AI providers pane replaces Account (`app/src/screens/settings/`); `#/settings/account` still opens it. Project links go to the `ai-routing` address, which the approved project Settings design keeps. The decision record.
3. **App:** the sign-in steps with Copy and Open Terminal; the line under the crew's Model menu (`team/NewCrewMember.tsx`, `Inspector.tsx`).
4. **Loomwright, its own PR:** declare the free check as a JSON report, with whether a sign-in reaches a run; use `grok models` as Grok's sign-in check.
5. **App:** show that answer. Until then Cursor reads "Signed in. Not known yet if runs can use it."

Separate, only if wanted: passing Cursor's, Codex's, Gemini's and Copilot's sign-ins to a run is Loomwright work.
