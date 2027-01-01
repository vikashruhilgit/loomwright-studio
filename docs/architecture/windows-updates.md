# Updates on Windows

Part of [the architecture](../ARCHITECTURE.md). Code: `app/electron/update/` (the keeper does it), `app/src/shell/KernelUpdate.tsx` (what the owner sees). On a Mac a later DMG does the same work with `studio service install` ([mac-dmg.md](mac-dmg.md)) ([D276](../decisions/D276.md)).

Studio on Windows has two parts: the app in Windows, and the kernel in [Studio's Linux](studios-linux.md).

| Part | How it is updated |
|---|---|
| The app | The owner opens a newer [installer](windows-installer.md) file |
| The kernel | That file brings it along. Studio says that its install isn't finished, and the owner clicks "Finish installing" |

Nothing is looked for on the internet and nothing is fetched. That waits for the owner's choice of where updates come from and whether they are signed.

## What is changed

Only `/opt/studio`: the kernel and Studio's own few helpers. The rest of Linux, its tools and the projects are never touched. A new kernel that needs a newer tool, such as Node, doesn't start and is taken back. So does one in a Linux without bubblewrap, which came with [D259](../decisions/D259.md): sessions couldn't start there, so `views` refuses. Nothing brings bubblewrap into such a Linux yet.

Each build has a name, the checksum of all that is in that folder, in `/opt/studio/build`. The installer carries the name and the Linux file's checksum in `resources\studio-linux.json`. Two different names mean that there is an update. The keeper reads the one in Linux only once the kernel has come up, so that it never starts Linux twice at the same moment. It doesn't say which is newer, and the installer may have been an older one. So the screen speaks of an install to finish, never of a newer version. The app and its kernel should be the pair that was built together.

## The steps

1. **Copy.** The file's checksum is checked, then its `/opt/studio` is put beside the one in use. Work goes on. A wrong checksum installs nothing.
2. **Wait.** The kernel starts no new session, and the running ones finish. Nothing is stopped. The owner can stop waiting at any time. New messages stay in the queue.
3. **Change.** The kernel ends, its database is copied, and the two folders change places.
4. **Start check.** The new kernel has to be ready and answer Windows. Then the old folder and the copied database are deleted.
5. **Or go back.** If it doesn't start, the old folder and the old database are put back, the old kernel starts, and the screen says so.

- **The database is copied because a new kernel may change it** in a way the old one refuses to open.
- **Cut off in the middle,** by a power cut or a closed Windows: before the change nothing has happened. During the change the keeper goes back when it starts again, before it starts any kernel.
- **If going back fails too,** no kernel is started, because it would write to a half-changed place. The screen says so and offers to try again.
- **A session that waits for the owner's answer counts as running.** So does one that waits for its own work in the background. The wait can be long; "Stop waiting" ends it.
- **A kernel from before there was this wait** can't hold new sessions back. Studio then waits until its list of sessions is empty. One could start in the second after that, and would end `interrupted` and can resume.

## When the two don't fit

The app and the kernel each name the version of the pipe between them. When these differ the kernel can't run. Studio then says "Studio can't run until its install is finished" instead of "couldn't reach the kernel", with the same button.

## What it does not protect against

- **The checksum finds a damaged file, not a false one.** It lies beside the file, in a folder that any program of this Windows user can write to. Only a signature could tell.
- **Opening an installer file ends running sessions at once.** They can be resumed. The wait is only before the kernel is changed.
- **A build without the Claude tool** never takes the place of one that has it: its sessions couldn't start.

## Tests

- `app/electron/update/update.test.ts` tries the order with a played kernel, and the Linux scripts with real folders.
- `app/scripts/windows-proof/update.mjs` runs in the `Studio's Linux` workflow with the packaged app and the real Linux: a wrong checksum, a session that still runs, a kernel that doesn't start after it changed the database, a keeper ended in the middle, and a kernel that doesn't fit. After each it checks every file of a project. No earlier build is kept anywhere, so the old kernel there is the same build under another name.
