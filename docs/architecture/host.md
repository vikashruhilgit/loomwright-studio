# The host

Part of [the architecture](../ARCHITECTURE.md). Code: `kernel/src/host/`. Tests: `kernel/test/host.test.ts`, `kernel/test/host-words.test.ts`, `kernel/test/host-mac-programs.test.ts`, `kernel/test/host-pipe.test.ts`, `kernel/test/health-windows-host.test.ts`.

The host is the one place the kernel asks for what only the computer can do. There are two: the Mac's, and one at the other end of a pipe (below).

| Part of `Host` | What it does | On the Mac |
|---|---|---|
| `secrets` | reads, adds and deletes a saved key | `/usr/bin/security` (`auth/keychain.ts`) |
| `notices` | says what a post would use, and posts once | `terminal-notifier` or `osascript` (`notifications/notifier.ts`) |
| `awake` | makes a "stay awake" request | `caffeinate` (`health/keep-awake.ts`) |
| `power` | power, battery and sleep | `ioreg`, `pmset`, `sysctl` (`health/power.ts`, `loop/system-wake.ts`) |
| `machine` | what System health reads through | `vm_stat`, `sysctl`, `top`, `ps`, `lsof`, `df` (`health/sample.ts`, `health/groups.ts`) |
| `computer` | which computer the owner sits at: its words, and the rules that are only its own | `mac` |
| `computerName` | the name Loomwright's scripts see, which a run's claim is matched by | `os.hostname()` |

## How it is picked

- `daemon.ts` and `startKernel` call `startHost()` first, before the data folder is touched. The `studio` command calls it when it first needs a key.
- It is picked once. Every default reads it through `host()` in `host/current.ts`. That file imports no host, so any module may import it.
- The shipped parts are built when their file loads, before the pick. So they ask for the host when they use it, not when they are built.
- A host set with `useHost()` before the start is used as it is, on any system.
- **A computer with no host stops the start** (`NoHostError`) with one line, and nothing is written. Under launchd it is not tried again. There is no fallback, and never a plain file for keys.

## The computer's words and rules

The host at the end of the pipe is on Windows, so `computer` is `windows` there, though the kernel itself runs in Linux.

- **Words.** `host/words.ts` has the few words that differ: Mac or PC, macOS or Windows, Keychain or key store. A sentence is written once and asks for them when it is made, because the host is picked after the files load. The app has its own list with the same words. `host-words.test.ts` fails a sentence that names one by hand, and names the files it leaves out.
- **Protected folders** ([D31](../decisions/D31.md)) are the Mac's own. On Windows a project in `~/Documents` of Studio's Linux can be used.
- **Installed tools.** On Windows the kernel looks in its own Linux. It can't see Windows' apps, so it lists none instead of calling them missing.

## The host at the other end of a pipe

`daemon.js --host-pipe` (`host/pipe.ts`). The program that started the kernel is its host, over the kernel's own stdin and stdout. It is for Windows ([D238](../decisions/D238.md)), where the kernel runs in Studio's Linux. The Windows program is [the keeper](keeper.md). It starts the kernel through `/opt/studio/start` ([Studio's Linux](studios-linux.md)).

One JSON object a line, UTF-8, at most 1 MiB. The kernel opens no port for this.

| From the kernel | Meaning |
|---|---|
| `{type:"hello", version:1}` | send the keys now |
| `{type:"key-add", id, service, account, value}` | save this key |
| `{type:"key-delete", id, service}` | remove this key |
| `{type:"notice", id, title, body, link}` | show this |
| `{type:"awake", id, on}` | keep the computer awake, or let it sleep |
| `{type:"ready", port, pid}` | the kernel answers on `port` |
| `{type:"resting", running}` | the answer to `rest`: how many sessions run now |

| From the host | Meaning |
|---|---|
| `{type:"keys", keys:{service: value}}` | every saved key, once, within 30 seconds of the start |
| `{type:"done", id, ok}` | the answer to the message with that `id` |
| `{type:"power", lid_closed, plugged_in, battery_percent, charging, minutes_left, asleep_ms, slept_at, woke_at}` | the power, the battery and the sleep |
| `{type:"computer", cpu_percent, memory_total_mb, memory_free_mb, memory_low, disks:[{name, free_mb, total_mb}]}` | the whole computer's figures |
| `{type:"rest", on}` | start no new session for 30 seconds, or start them again |

- **`rest` is for an update of the kernel** ([updates on Windows](windows-updates.md)). New starts wait in the queue, as at a restart; running sessions go on. The host repeats it while it waits, so a host that is gone holds nothing back. A kernel from before there was a `rest` drops the line and doesn't answer.
- **Keys are in the kernel's memory only.** They are never in a file, an argument, an environment or a log. A session still gets the one key it runs on, as on the Mac.
- **A key change counts at once and is answered later.** The caller does not wait for `done`. If the host says no, the kernel goes back to the key the host holds and logs the key's name. So the owner can be told "saved" just before the host fails to save.
- **When the pipe closes, the kernel stops** as on SIGTERM: running sessions end `interrupted` and can resume. This holds during the start too.
- **The exit status** means what it means to launchd: 0, starting again can't help or a stop was asked for; 1, it may help. An auth switch in Settings exits 1, and so does a store that another kernel still holds: that one may be stopping because its own host ended.
- A line that is too long, unknown or of the wrong shape is dropped. The log says which, never what was in it.
- Anything the kernel prints goes to stderr, so stdout carries only these lines.

### What the host sends by itself

- **When.** `power` right after `keys`, then every 15 seconds, and at once when something in it changes or the computer wakes. `computer` every 10 seconds. Neither has an answer.
- **Every field is there, and null when not known.** Never a guess, and never zero for "not known". Only `charging`, `memory_total_mb` and `disks` can't be null; `disks` can be empty. Percents go from 0 to 100, times are ISO in UTC (`…Z`), `minutes_left` is null while plugged in.
- **`asleep_ms`** is how long the computer has slept in all since it started, worked out as the message is sent. The kernel only compares two values, so [the keeper](keeper.md) may count from its own start. `slept_at` and `woke_at` are its last sleep.
- **`memory_low`** is the system's own word that memory is short, not a level the host chose.
- **A reading older than 60 seconds is "not known"** (`READING_FRESH_MS`). So right after a sleep the kernel does not use what was sent before it. It waits up to 20 seconds for the new `power` before it records the gap as a sleep or a pause, and judges no run as stuck meanwhile. Only that judging waits: the run-step check and the pass that looks for stuck lanes and runs. All else goes on, such as the cards and answers the owner has decided. A host that never sent `power` is not waited for.
- **System health** shows the kernel's own Linux as before, and the whole computer beside it in `computer`: null when not known. On the Mac that field is absent, because there the kernel reads the whole computer. In Linux each disk also has `used_mb`, by `df`'s own count and left out when `df` doesn't say. Total less free would be wrong, because Linux keeps a part of a disk back.

## What it does not cover

- Process groups, `ps` for a session's tree and `bash`: Linux and the Mac share that code.
- The fence ([the key fence](key-fence.md)) and the launchd service, which pick by system themselves.
- The `studio` command, which can't reach a host at the end of the kernel's pipe. In Linux it says there is no host.
- The app, which reads the API token from the Keychain itself.
- `machine` hands out a way to run programs beside the kernel, and `health/` chooses which by `os.platform`. Only `machine.computer` holds finished figures.
- Files in Windows: the disk page measures Studio's Linux only, and offers no move of a Windows download.

## In tests

The run-wide guard (`kernel/test/notifier-guard.ts`) puts a stand-in in use on every system (`kernel/test/host-stand-in.ts`). It starts no program. Its keys and notices are still the shipped ones, which the guard refuses, so a test that reaches a default fails with its name. A test that starts a built kernel as its own process sets a host there (`kernel/test/fixtures/daemon-preload.mjs`, `crash-harness.mjs`).
