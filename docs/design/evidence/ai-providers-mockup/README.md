# AI providers mockup: checks, structure and build plan

Status: approved by the owner on 2026-12-24 with all three recommendations (D201). Steps 1 and 2 of the build plan are built ([pictures](../ai-providers/README.md)). **Revised the same day** after the owner read “Which account pays” as covering every AI: see “Who pays”; the three choices are unchanged, and the owner then approved the revision (“Yes, build it”). Mockup: `docs/design/mockups/ai-providers.html` (one file; its token block is the output of `node app/scripts/tokens.mjs`). It fills D143 ruling (1). Pictures are beside this file.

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

## Who pays (the revision)

- **The Claude choice sits inside Claude's row**, as “How Claude is paid for”. A section of its own, above or below, can still be read as covering the AIs next to it. It stays visible while the page is looking or the look failed, because it doesn't depend on the look.
- **Every AI's row has a “Paid by” line**, and says only what is read: Grok's own sentence names grok.com, never a plan; Cursor's answer gives only signed in or not.
- **A routed Grok step pays with Grok's sign-in first.** Loomwright copies `~/.grok/auth.json` into the step's clean home and also passes `XAI_API_KEY` if the run has it (`provider-grok.sh`, `launch-provider-cli.sh`). Grok's own guide (`~/.grok/docs/user-guide/02-authentication.md`, "Auth Precedence") uses that key only when no session is active. Read, not tried: no run was made with both, and whether a key set only in the owner's shell reaches a run that Studio starts is not known. A key named in Grok's own `config.toml` would win, but that file isn't copied.
- **The run around a Grok step stays on Claude,** paid as set in Claude's row. Saving a step makes Loomwright send each installed tool one short test prompt (D148).
- **When Grok can't do a step** (Loomwright 19.1.0, `docs/PROVIDER_ROUTING.md`, `agents/worker.md`): missing from the Mac when the step's AI is chosen → Claude, or a stop under Strict; a read step that fails, signed out included → Claude; **the worker step that fails while writing code → one more try, then that step fails, never Claude**. A fix step falls back to Claude, or stops under Strict. The first version of the mockup said Claude always takes over; it was wrong for the worker step.
- **“Use Grok” is one path in three steps** (install, sign in, choose a step in a project), done ones ticked. When a check gave no answer, its place is Check again.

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
3. **App:** Open Terminal in the “Use Grok” path (the path itself, with Copy, came with step 2); the line under the crew's Model menu, at the end of the shared `ModelFields` fieldset (`team/charter-fields.tsx`), after the Edit PR (D198) lands.
4. **Loomwright, its own PR:** declare the free check as a JSON report, with whether a sign-in reaches a run; use `grok models` as Grok's sign-in check.
5. **App:** show that answer. Until then Cursor reads "Signed in. Not known yet if runs can use it."

Separate, only if wanted: passing Cursor's, Codex's, Gemini's and Copilot's sign-ins to a run is Loomwright work.
