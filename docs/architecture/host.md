# The host

Part of [the architecture](../ARCHITECTURE.md). Code: `kernel/src/host/`. Tests: `kernel/test/host.test.ts`, `kernel/test/host-mac-programs.test.ts`.

The host is the one place the kernel asks for what only the computer can do. Today there is one, the Mac's.

| Part of `Host` | What it does | On the Mac |
|---|---|---|
| `secrets` | reads, adds and deletes a saved key | `/usr/bin/security` (`auth/keychain.ts`) |
| `notices` | says what a post would use, and posts once | `terminal-notifier` or `osascript` (`notifications/notifier.ts`) |
| `awake` | makes a "stay awake" request | `caffeinate` (`health/keep-awake.ts`) |
| `power` | power, battery and sleep | `ioreg`, `pmset`, `sysctl` (`health/power.ts`, `loop/system-wake.ts`) |
| `machine` | what System health reads through | `vm_stat`, `sysctl`, `top`, `ps`, `lsof`, `df` (`health/sample.ts`, `health/groups.ts`) |
| `computerName` | the name Loomwright's scripts see, which a run's claim is matched by | `os.hostname()` |

## How it is picked

- `daemon.ts` and `startKernel` call `startHost()` first, before the data folder is touched. The `studio` command calls it when it first needs a key.
- It is picked once. Every default reads it through `host()` in `host/current.ts`. That file imports no host, so any module may import it.
- The shipped parts are built when their file loads, before the pick. So they ask for the host when they use it, not when they are built.
- A host set with `useHost()` before the start is used as it is, on any system.
- **A computer with no host stops the start** (`NoHostError`) with one line, and nothing is written. Under launchd it is not tried again. There is no fallback, and never a plain file for keys.

## What it does not cover

- Process groups, `ps` for a session's tree and `bash`: Linux and the Mac share that code.
- The fence ([the key fence](key-fence.md)) and the launchd service, which pick by system themselves.
- The app, which reads the API token from the Keychain itself.
- `machine` still hands out a way to run programs, and `health/` chooses which by `os.platform`. A host that sends finished figures needs its own shape there.

## In tests

The run-wide guard (`kernel/test/notifier-guard.ts`) puts a stand-in in use on every system (`kernel/test/host-stand-in.ts`). It starts no program. Its keys and notices are still the shipped ones, which the guard refuses, so a test that reaches a default fails with its name. A test that starts a built kernel as its own process sets a host there (`kernel/test/fixtures/daemon-preload.mjs`, `crash-harness.mjs`).
