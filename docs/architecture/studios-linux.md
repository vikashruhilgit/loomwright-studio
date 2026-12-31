# Studio's own Linux

On a Windows PC the kernel, the sessions and the projects live in a small Linux of Studio's own, which WSL2 runs ([D238](../decisions/D238.md)). `windows/linux/` builds it: one file for each kind of chip. Nothing is published. [The installer](windows-installer.md) carries both files ([D256](../decisions/D256.md)), and [the first start](windows-setup.md) brings the one for the PC into WSL.

## What is inside

- **Ubuntu 24.04**, with bash, curl, git, jq, perl, python3, ssh and a few small tools.
- **Node, gh and the built kernel**, in `/usr/local` and `/opt/studio/kernel`. All of it belongs to root, so neither the kernel nor a session can change it.
- **Two users.** `studio` runs the kernel and holds its data. `studio-work` runs the sessions. Neither can open the other's home or become root.
- **`/opt/studio/unsaved`** lists the projects in a user's home and the work in them that is nowhere else. Each git command it starts is in a box where nothing can be written or sent. [The uninstaller](windows-installer.md) asks it.
- **`/opt/studio/parts.txt`**: every part with its version, licence and source.

**The Claude tool is not inside**, because its terms for passing it on are not checked. `--own-use` adds it, and the kernel's personal build ([D29](../decisions/D29.md)). Don't share such a file.

## Closed to Windows

| What | Closed by |
|---|---|
| Starting Windows programs | `[interop]` in `/etc/wsl.conf` |
| Windows drives as folders | `[automount]` |
| Windows' driver folder | `[gpu]` |
| Windows' screen, clipboard and sound | `[general] guiApplications` |
| WSL's file server for the drives, which runs whatever the settings say | the filter in `/opt/studio/closed` ([D245](../decisions/D245.md)) |

**The filter** refuses the sockets that lead from this Linux to Windows, and `io_uring`, which can open one too. 32-bit programs are refused every call. A process passes the filter on to all it starts and can't take it off.

**So the kernel is started one way only**, by Windows and as root:

```
wsl.exe -d <Studio's Linux> -u root --cd / --exec /opt/studio/start
```

A process started by another `wsl.exe` command has no filter. Never start a session that way: a session could take over an unfiltered process of its own user.

## How sessions are kept apart

Four layers ([D259](../decisions/D259.md), [D321](../decisions/D321.md)). They hold for everything that comes from a project. The owner's switch takes only the third away.

1. **Another user.** The kernel starts each session, run, lane, and its own `git`, `gh` and scripts in a project through `/opt/studio/as-work` (`windows/linux/as-work.c`). It is the one file here that starts as root, only the kernel's user can run it, and it can become `studio-work` and nothing else. It checks that it did, gives up every way to more rights, closes the kernel's open files and sets its own paths. The kernel can't signal that user's processes itself, so it stops them through the same program. In the code: `kernel/src/sessions/work-user.ts`; on a Mac its calls are Node's own.
2. **Two views of the files.** `/opt/studio/views` makes them at every start, before the kernel runs. The kernel sees the sessions' files as its own, and links in them lead it nowhere. A session has only these parts of the kernel's folder: Loomwright's state, GitHub's sign-ins, step results, lane notes, crew memory and temporary files. It can read Loomwright itself, not change it. Each user makes the folders in its own home; root changes nothing there by name.
3. **A closed box** around each session (`kernel/src/fence/linux.ts`): its project, its own folders, its own conversation, and no other session's process. It ends as a whole. Loomwright's runs, and what the kernel starts in a project, share [the project's box](key-fence.md#the-box-of-a-project). A crew session and a run are never in one project at the same time.
4. **A closed port.** `/opt/studio/closed --port` opens the kernel's port as root, tells Linux's firewall to refuse it to `studio-work`, and hands it to the kernel. Windows and the kernel's own user get through. Each start has a rule of its own, and takes away those of ports that nobody listens on. A small program of root's holds each port until this Linux stops, so no session can answer there later.

**A killed kernel leaves its boxes running.** The next start recognises them and ends the sessions'. A project's box stays, with the lanes in it.

## Building it

```
sudo node windows/linux/build.mjs --out <folder>
```

It needs Linux, and builds for the chip it runs on, from the committed kernel. It writes the file, its checksum, the list of parts and the list of every file.

- **Every download is pinned** by version and sha256, in `parts.json` and `packages-<chip>.txt`. A file that differs stops the build.
- **The same parts give the same file**, byte for byte.
- **To take newer parts:** change `parts.json`, run `pin-packages.mjs` as root on an Ubuntu 24.04 machine of each kind of chip, and commit the lists. The Ubuntu packages are those of one day, so security fixes come only this way.

## The check

The `Studio's Linux` workflow runs when these files or the kernel's packages change:

1. It builds each file twice and compares them.
2. It checks the tools, the two users and the kernel's answer: both chips on Linux, and Intel also in WSL2.
3. On Windows it tries every way out in `ways-out.py`, as both users. The same tries run in a copy with WSL's usual settings, where they have to work, so a try that is broken can't pass as a closed door.
4. It changes the PC's time zone and expects Linux to follow.
5. It tries what a session could try (`box.mjs`), each once without the box, where it has to work, and once in each kind of box.
6. It tries the kernel's port from a session, with no box and in both kinds, and then makes every call the API knows without the token (`no-token.mjs`).
7. It takes a parallel Loomwright run from its start to a pull request, with the kernel killed in the middle (`run.mjs`). Loomwright's scripts are the real ones, pinned in `run-loomwright.json`. Claude, GitHub and the project's place there are stand-ins.
8. In the build that has the Claude tool, on Linux only: a conversation in the box and one in a project's box, with a stand-in for the model, and a kernel killed in the middle of one (`talk.mjs`).

The ARM file is not tried on Windows. The files are kept with the run for a week.
