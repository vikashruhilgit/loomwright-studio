# The keeper on Windows

Part of [the architecture](../ARCHITECTURE.md). Code: `app/electron/keeper/`. It does on a Windows PC what launchd and the Mac itself do on a Mac: it starts the kernel, starts it again, and is its [host](host.md) ([D238](../decisions/D238.md)). The Mac never runs it.

It is the same program as the app, started with the word `keeper`. It has no window, no taskbar button and no tray picture. It is a word and not an option, because the packaged app refuses every start option ([D244](../decisions/D244.md)).

## Its life

- **It starts** when the owner signs in to Windows and each time Studio is opened. For the sign-in it puts itself in Windows' own list of startup apps, for this user only and with no administrator. If the owner switches it off there, it stays off, and opening Studio still starts it. Only the packaged app does this.
- **One at a time.** A second one ends. If the kernel had ended for good, the first then tries it once more.
- **Quitting Studio** doesn't end it. When the keeper ends, however hard, the kernel's pipe closes and the kernel stops too.
- **Without Studio's Linux** (`LoomwrightStudio` in WSL), or with one that isn't whole, it says so in the log and ends. [The first start](windows-setup.md) brings it in. It reads that from the registry, because `wsl.exe` offers to install WSL where it is missing.
- **If the keeper itself ends,** the open app starts it again ([below](#when-the-keeper-ends-by-itself)). With Studio closed nothing does, until it is opened or the owner signs in again.

## When the keeper ends by itself

While Studio is open it looks every 5 seconds whether a keeper is there (`watch.ts`). After 10 seconds without one it starts one, and the log says so.

- **Never two.** The keeper's own lock ends the second.
- **At most five times,** after longer and longer waits (half a minute, then 2, 5, 15 and 30). A keeper that worked for ten minutes makes it count anew, and so does opening Studio again.
- **A kernel that the owner or the kernel itself stopped stays stopped:** its keeper is still there, and only a missing keeper is started. If that keeper ends too, the new one starts the kernel, as at a sign-in.
- **Not while Studio is installed, updated or uninstalled,** which it knows by the names of the programs that run. Not for five minutes after an update of the kernel was cut off, because its script may still be at work in Linux. Not when Windows doesn't list Studio's Linux as ready. When Windows doesn't answer, it waits for at least five minutes and then starts one all the same.
- **Not once Studio quits.**
- **A keeper ended in Task Manager counts as one that ended by itself.** Windows doesn't say who ended it. To end it for good, quit Studio first.
- **A keeper that hangs isn't replaced:** it is still there.

## The kernel's life

The keeper runs `/opt/studio/start` as root through `wsl.exe`. That closes Linux to Windows first ([D245](../decisions/D245.md)).

- **It is started again** when it ends with any status but 0, at most once a minute. One that ran for longer than that is back in about a second.
- **It is not started again after 0:** the kernel says so when a new start can't help, or when it was asked to stop.
- **It can be changed for the one that came with Studio,** on the owner's click ([updates on Windows](windows-updates.md)). The app asks for that over the same pipe as the port, with one of four fixed words.
- **The one exception is in the kernel.** With a pipe, "another kernel holds the store" is worth another try: the old one may still be stopping because its own keeper ended.
- **It counts as running** when it answers from Windows. The keeper asks without the token and knows the kernel by its refusal, so another program on that port never gets the token. No answer in 30 seconds, or no `ready` in 3 minutes, and it is ended and started again.

## The saved keys

`keys.json` in the keeper's own folder, `%APPDATA%\Loomwright Studio\keeper`. Each value is encrypted for this Windows user with Electron's `safeStorage`. Any program the owner runs can decrypt it, as D238 accepts.

- **What locks the values is on the disk before the kernel starts.** Electron makes that key at the keeper's very first start and writes it to `Local State`, locked by Windows for this user, up to ten seconds later. A keeper that was ended in between, as an update does, lost every saved key. So the very first start of the kernel waits for it; later ones find it there.
- **While it isn't there, there is no kernel, so nothing can be saved or written over.** After 30 seconds a notification and the log say so. The keeper goes on waiting and starts the kernel once it is there. When not one saved key can be opened, the keeper first waits 15 seconds, because the lock on the disk may still be the old one.
- `keys.json` is written through to the disk with each change.
- A key that can't be decrypted stays in the file, and the log names it.
- A damaged file is kept as `keys.damaged.json`.
- A file that Windows won't give stops the start, so no key is ever taken for missing and written over.

## How the app finds the kernel

`windowsKernelPlace` asks the keeper over a named pipe, and gets the port and the token together. Neither is ever in a file. `door.json` in the keeper's folder has only the pipe's name and a code, both new with each start:

- **Another user of the PC** can't read that file. Windows lets them listen on such a pipe but not write to it, and the keeper says nothing until it is asked. Tried with a second, ordinary user: the file, asking, and opening the pipe as their own were all refused, and listening gave nothing.
- **A new keeper moves the old `door.json` aside** when the app is reading it at that moment, because Windows doesn't let it be replaced then. For that instant there is none, which is true: the old keeper is gone. A program that lets nobody move the file is waited for, for ten seconds.
- **The answer carries the code,** so the app never takes another program's pipe for the keeper's.

## What it tells the kernel

As [the host's page](host.md) asks. Electron can't say everything, and what it can't say is null:

| Figure | On Windows |
|---|---|
| Lid | not known |
| Battery | from a hidden page, which is there only while the PC has a battery to speak of. A PC with none and one that is full and plugged in give the same answer, so the percent is not known for both |
| Sleep | counted from the keeper's start. The kernel only compares two values |
| Memory is low | not known |
| Disks | the one Windows is on, which also holds Studio's Linux. Asking a network drive that is gone can hang |

## The log

The kernel's own lines and the keeper's (`keeper:`) go to `.loomwright-studio\logs\kernel.err.log` in the owner's home folder, which "Kernel log" opens. Past 5 MB it is kept as `kernel.err.log.1` and a new one begins.

Studio's window adds lines of its own (`app:`): each time it starts a keeper, and how that one ended while Studio was open. "Ended, because one already runs" is the usual one when Studio is opened again. A keeper that fails on its way says `the keeper failed` with Windows' own word for it. One that never says `keeper:` ended before it could write, and its number is then all there is. With no `app:` line, Studio didn't start one.

## Tests

- `keeper.test.ts` tries each part on any computer, with a stand-in kernel.
- `app/scripts/windows-proof/keeper.mjs` runs on GitHub's Windows machine in the `Studio's Linux` workflow, with the packaged app and the real kernel in the real Linux. It ends the kernel, the app and the keeper the hard way, shuts Linux down, tries the keeper as a second user of the PC, and looks for the token in every place it must not be.

**Seen on 2026-12-28** ([run](https://github.com/vikashruhilgit/loomwright-studio/actions/runs/52234305196), Windows Server 2025): the kernel answered 4 seconds after Studio was opened. Killed right after its start, it was back in 57 seconds. It was still the same one a minute after Studio was gone. It stopped with a killed keeper, came back in 2 seconds through the command in Windows' startup list, and in 61 seconds after WSL was shut down, always with the same token.

**Not tried there:** a real sign-in, sleep, a battery, a notification on screen, keeping the PC awake, and a session that goes on after its kernel was killed.
