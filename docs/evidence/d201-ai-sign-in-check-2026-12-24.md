# D201 live check: the sign-in check as the installed kernel runs it (2026-12-24)

**Why.** The kernel is a launchd service: its environment and PATH are smaller than the owner's shell, and its working folder is `/`. A check that works by hand can fail there.

**What ran.** A one-shot launchd job in the owner's login session, with the installed service's own node, PATH and process type, loaded from a scratch folder and removed after. It started the built kernel's real composition (`startKernel`), its real detector and its real routes, with a throwaway data folder. No prompt was sent to any AI.

**What stood in.** An in-memory keychain and a stand-in auth provider, and only the `gui` feature, so no messaging gateway, playbook or Loomwright run could start beside the owner's kernel. The installed app, its data and its running lanes were not touched.

**Environment names it had:** `HOME`, `LOGNAME`, `PATH`, `SHELL`, `SSH_AUTH_SOCK`, `TMPDIR`, `USER`, and launchd's own. No API key.

| Call | Status | Time | Grok | Cursor |
|---|---|---|---|---|
| `GET /detect/sign-ins`, first | 200 | 3.9 s | signed in, with an account, 4 models | signed in, 398 models |
| the same, again | 200 | 2 ms | from the cache | from the cache |
| `POST /detect/sign-ins/refresh` | 200 | 4.4 s | as the first | as the first |

- The answer holds the six fields of the contract per tool and no `@`: Cursor's own answer holds the owner's name and email, and neither is in it.
- No Grok or Cursor process of the check was left running after it.
- A first run listed 394 of Cursor's 398 models: four names end in zero-width characters. They are stripped now, and a test pins it.

**Signed out** was checked by hand with an empty scratch home folder, so the owner's logins were not touched: Grok says "You are not authenticated.", Cursor `isAuthenticated: false`, and both exit 0. Tests hold both answers.

**Cursor's key variable** was checked on 2026-12-25: `cursor-agent --help` (version 2026.11.22) says of `--api-key`: "API key for authentication (can also use CURSOR_API_KEY env var)".

**Only a key set** was checked on 2026-12-25 (Grok 1.0.97, Cursor 2026.11.22), with an empty scratch home folder and made-up keys:

- Grok, with `XAI_API_KEY` set: `grok models` says "You are using XAI_API_KEY." and lists models. The key was not real, so the sentence says a key is set, never that xAI accepts it. Studio reads it as "not known".
- Cursor, with `CURSOR_API_KEY` set: `cursor-agent status --format json` answers `isAuthenticated: false`. So "signed out" doesn't settle it when a key is set, and Studio reads "not known" then.

**Not checked.** The installed app itself with this build; a real tool that hangs (a script that ignores a polite stop, and its child, stand in for it in the tests); a sign-in with a real, accepted API key, for either tool; a Grok deployment key (its sentence was read from the tool's own text, not seen on screen, and reads "not known"); other versions of either tool, whose words may change: an unfamiliar answer reads "not known".
