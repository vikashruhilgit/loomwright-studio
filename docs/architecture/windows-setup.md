# The first start on Windows

Part of [the architecture](../ARCHITECTURE.md). Code: `app/electron/setup/` (the steps) and `app/src/screens/windows-setup/` (the pages). Decisions: [D256](../decisions/D256.md) and [D267](../decisions/D267.md). Pictures: [the design](../design/evidence/windows-first-start/README.md). The Mac has none of it.

When the app opens, it looks for [Studio's Linux](studios-linux.md). If it is there, [the keeper](keeper.md) is started and nothing else happens. If not, the setup takes the whole window until the owner opens Studio from its last page.

## The steps

1. **Look.** One read-only script, as an ordinary user: the Windows build, processor, memory, free space, virtualization and WSL. Nothing changes.
2. **One yes.**
3. **Turn on WSL,** or update one older than 2. Windows asks for an administrator and starts its own `wsl.exe --install --no-distribution`. Skipped when it is on. Three minutes after an unanswered question, or ten after the yes, the page says that it takes long and what to do ([below](#when-windows-takes-long)).
4. **Restart,** when Windows' services for it aren't there yet. Windows opens Studio once at the next sign-in, and it goes on without a second yes.
5. **Bring in Studio's Linux** from `resources\studio-linux.tar.gz` in the installed app, into `%LOCALAPPDATA%\LoomwrightStudio\linux`, and run one command in it. When nothing moves for three minutes Studio gives up on it, also when a program of WSL's still holds its output.
6. **Start the kernel** and wait until it answers, for 3½ minutes at most.
7. **The accounts and the first project,** each of which can wait. This page talks to the kernel like any screen. A start after a quit comes back to it, until **Open Studio** or **Do this later**.

Each step first looks at what is there, so trying again never repeats what is done.

## When Windows takes long

Studio can't see whether Windows is still at it, and may not end what runs as an administrator. So past the limit it stops nothing: the page changes, and Studio waits on. A slow one that works goes on by itself. The two limits are chosen, not measured.

- **Check again** only looks at the PC. When the part is on, Studio goes on, also when Windows' own program never ends.
- **No second one is begun** while the first still runs. A later try waits for that one.
- **After Studio is quit** it doesn't know of the first one any more, and another yes makes Windows ask again. Windows lets only one installer work at a time, so the second should fail and can be tried again. That wasn't tried.

## The last page

`Accounts.tsx`. Everything on it is in Settings and Integrations too.

- **Claude.** The key is sent once (`PUT /settings/api-key`), and the field is emptied before it goes. The sessions are then set to run on it (`PUT /settings/auth-provider`), for which the kernel starts again. The page keeps what it last read meanwhile.
- **GitHub.** The same dialogs as in [Integrations](github-app-setup.md).
- **The first project.** The list below.

## Studio's own copies of the projects

`kernel/src/console/project-copies.ts`, and `ProjectCopies.tsx` in the first start and in Settings → Workspaces. Only on a PC: on the Mac a project is a folder the owner already has. The list is every repo the GitHub connection reaches.

- **Where:** `~/projects/<owner>/<repo>` in Studio's Linux, in the home of the sessions' user, who also makes it ([D259](../decisions/D259.md)), saved as a [workspace](crew-agents.md#saved-workspaces). Settings has no **Add folder…** on a PC, because a folder picked in Windows can't be opened from there.
- **Made aside, then moved:** a copy is made under `~/projects/.copying` and renamed when it is whole. So a folder in its final place is always whole. A kernel that finds something under `.copying` when it starts removes it and makes that copy again.
- **The token** reaches git through a pipe: it is in no argument, environment or file, and git asks for it only for `https://github.com`. With a GitHub App it can only read this one repo.
- **Nothing of the project runs:** no hook and no submodule, and git reads no settings of the computer's.
- **Stop** ends git and everything it started, and leaves nothing.
- **A folder that is already in the final place** is left as it is, and the copy says so.
- **How far:** git says what share of the parts it has and how much has come, never how big the whole is.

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

Only after the yes, and both are gone at the end: the first when the owner leaves the last page, the second once the kernel runs. They are `%LOCALAPPDATA%\LoomwrightStudio\setup.json` (that the owner said yes, and when WSL was turned on), and `dev.loomwright.studio.setup` in Windows' `RunOnce` list for this user.

## Tests

- `setup.test.ts` plays the PC and checks what is asked of it, in which order.
- `e2e/windows-setup.spec.ts` drives every page in the built app against a PC played from a file (`stand-in.ts`, unpackaged runs only).
- `e2e/windows-first-start.spec.ts` runs on GitHub's Windows machine in the `Studio's Linux` workflow, with the real WSL and the real Linux: no file, half a file, Studio ended in the middle, WSL ended in the middle, then the whole way, to the last page and into Studio. `scripts/windows-proof/first-start.mjs` runs it beside the job's steps, one step for each thing it does, because whole machines stand still there, a fault of GitHub's ([what is known](../OPEN_QUESTIONS.md)), and GitHub then keeps only which step it was and the files kept before. So it first keeps which processor the machine has. Past 12½ minutes it ends the test with everything it started and keeps what ran, Windows' own events and the kernel's log.
- `Accounts.test.tsx` plays the kernel behind the last page.
- `project-copies.test.ts` (kernel) copies with the real git from a server on this computer: a whole copy, where the token goes, Stop, a restart in the middle, and each reason to fail.

**Seen on 2026-12-28** (GitHub's Windows Server 2025, WSL 3.0.5):

- **The whole way took about 20 seconds** once WSL was on: 153 MB brought in, and the kernel's first answer.
- **With WSL taken off first,** Studio had Windows bring it back in 37 seconds, with no restart, because the machine's own part for it was still on. Starting the workflow by hand with "without WSL" ticked does it again.
- **Half a file, Studio ended in the middle, and WSL's service ended in the middle:** each time nothing was left of the copy, and the next try worked.

**Not tried there:** the administrator's question and a no to it, a real restart, and a PC with virtualization off. That machine has none of the three. Nor a real key, a real GitHub connection and a copy from GitHub itself, because no test may hold a secret.
