# The first start on Windows

Part of [the architecture](../ARCHITECTURE.md). Code: `app/electron/setup/` (the steps) and `app/src/screens/windows-setup/` (the pages). Decision: [D256](../decisions/D256.md). Pictures: [the design](../design/evidence/windows-first-start/README.md). The Mac has none of it.

When the app opens, it looks for [Studio's Linux](studios-linux.md). If it is there, [the keeper](keeper.md) is started and nothing else happens. If not, the setup takes the whole window until the kernel answers.

## The steps

1. **Look.** One read-only script, as an ordinary user: the Windows build, processor, memory, free space, virtualization and WSL. Nothing changes.
2. **One yes.**
3. **Turn on WSL,** or update one older than 2. Windows asks for an administrator and starts its own `wsl.exe --install --no-distribution`. Skipped when it is on.
4. **Restart,** when Windows' services for it aren't there yet. Windows opens Studio once at the next sign-in, and it goes on without a second yes.
5. **Bring in Studio's Linux** from `resources\studio-linux.tar.gz` in the installed app, into `%LOCALAPPDATA%\LoomwrightStudio\linux`, and run one command in it.
6. **Start the kernel** and wait until it answers, for 3½ minutes at most.

Each step first looks at what is there, so trying again never repeats what is done.

## What it relies on

Read in [WSL's own source](https://github.com/microsoft/WSL) (2.6.1), because Microsoft's pages don't say:

- **Whether a restart is needed:** WSL checks for the Windows services `vmcompute`, `HNS` and, from build 22621, `vfpext`. Windows adds them at the restart. `wsl --install` ends with 0 either way.
- **Whether a Linux is whole:** `State` in the registry is 1. An import writes that last, and 3 until then. When the import fails, WSL removes what it had.
- **Why the file goes through a pipe:** WSL's service does the import, and with a file's name it would go on after Studio is gone. Through the pipe it finds the file cut short, and removes what it had.

## What it never does

- **Remove or write over a whole Linux,** or one it can't read the state of. A half-made one with Studio's name in another folder, or a disk in Studio's folder that Windows doesn't know, stops the step and is left alone.
- **Shut WSL down.** That would stop the owner's other Linuxes.
- **Say that something is off when Windows didn't answer.** That has a page of its own.

## What it leaves on the PC

Only after the yes, and both are gone once the kernel runs: `%LOCALAPPDATA%\LoomwrightStudio\setup.json` (that the owner said yes, and when WSL was turned on), and `dev.loomwright.studio.setup` in Windows' `RunOnce` list for this user.

## Tests

- `setup.test.ts` plays the PC and checks what is asked of it, in which order.
- `e2e/windows-setup.spec.ts` drives every page in the built app against a PC played from a file (`stand-in.ts`, unpackaged runs only).
- `e2e/windows-first-start.spec.ts` runs on GitHub's Windows machine in the `Studio's Linux` workflow, with the real WSL and the real Linux: no file, half a file, Studio ended in the middle, WSL ended in the middle, then the whole way.

**Seen on 2026-12-28** (GitHub's Windows Server 2025, WSL 3.0.5):

- **The whole way took about 20 seconds** once WSL was on: 153 MB brought in, and the kernel's first answer.
- **With WSL taken off first,** Studio had Windows bring it back in 37 seconds, with no restart, because the machine's own part for it was still on. Starting the workflow by hand with "without WSL" ticked does it again.
- **Half a file, Studio ended in the middle, and WSL's service ended in the middle:** each time nothing was left of the copy, and the next try worked.

**Not tried there:** the administrator's question and a no to it, a real restart, and a PC with virtualization off. That machine has none of the three.
