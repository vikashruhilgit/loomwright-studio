# The key fence

Part of [the architecture](../ARCHITECTURE.md). Decision: [D235](../decisions/D235.md). Code: `kernel/src/fence/`, `kernel/src/sessions/session-fence.ts`, `kernel/src/sessions/credential-pipe.ts`, `kernel/src/console/fence.ts`.

A session that can run commands runs inside a fence held by macOS. It covers the CLI, its hooks, every command and everything those start.

## Which sessions

`canRunCommands` (`session-fence.ts`) reads the session's policy: any Bash prefix, `Bash` or `Monitor` means yes. `#protect` in the session manager's one spawn then decides, for a start and for every resume:

| Session | What happens |
|---|---|
| Wright or a crew member that can run commands | fenced |
| One that can't run commands | no fence |
| A Loomwright run | no fence yet; a `session_unfenced` event with `loomwright_run` |
| The owner turned the fence off | no fence; a `session_unfenced` event with `owner_off` |
| The fence can't hold, or the session would sign in from the Keychain | it does not start: `fence_unavailable`, and a notification |

## What a fenced session can do

| | Open | Closed |
|---|---|---|
| Read | the Mac's files | Studio's data folder and app folder, the Keychains; inside the data folder, only its own folders |
| Write | its workspace and that workspace's git folder, its own temporary folder, the CLI's record of this conversation | everything else, and git's hooks and settings |
| Network | the internet, and local servers | Studio's API port, and other programs' sockets |
| Other programs | those it started | the rest |
| macOS services | what command-line tools need | the Keychain, opening apps, Apple events, background jobs, the clipboard |

A workspace that is the home folder, holds it, or is one of its hidden folders or Library gets no write access.

## What works differently inside

- **Git signs in with the session's own GitHub token,** not the owner's login in the Keychain.
- **A new branch doesn't record which remote branch it follows,** because that is written in git's settings. The kernel turns that off for the session, so `git checkout -b x origin/main` and `git push -u` succeed.
- **`git config` can't write, and `git worktree remove` can't finish.** Adding a worktree works.
- **`ps`, `sudo` and a terminal inside a terminal don't start.** Plain `mktemp` fails; with a path under `$TMPDIR` it works.

## The key

`credentialByPipe` takes the key or token out of the environment of every session the kernel starts, except a Loomwright run's. The spawner writes it to a pipe the CLI reads once.

## What the owner sees

- **In the app: Settings, Kernel, Saved keys,** one switch (`FenceSection.tsx`). Turning it off asks first. The notifications name that place.
- `studio fence` says whether it is on. `studio fence off` and `studio fence on` change it. The API is `GET /fence` and `PUT /fence {sessions}`; a session's own write gets 403 `session_refused`. The setting is `config/fence.json`; anything but a plain "off" means on.
- After a session, `session_fence_refused` lists what was refused, by program, in plain words. A refusal that looks like a try at a secret also sends a notification. The CLI looks in the Keychain itself at every start, so that one is only written down.

## The interface

`Fence` (`types.ts`) has three parts: `check` tries the fence on a made-up secret, `wrap` puts it around a command, `listen` reports refusals. `platformFence()` picks one. Only macOS has one; elsewhere `check` fails, and the table above says what follows.

## Tests

`fence-attacks.test.ts` tries each way in twice with made-up secrets: without the fence it must get through, with it it must not. `fence-cli.test.ts` runs a session on the real CLI with a stand-in for the model. Both need a Mac and run in CI's `fence-macos` job. The Keychain try needs `STUDIO_LIVE=1` and uses a throwaway Keychain file.

What the fence does not cover is in [D235](../decisions/D235.md#what-it-does-not-cover).
