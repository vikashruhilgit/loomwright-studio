# The Windows installer

Part of [the architecture](../ARCHITECTURE.md). One file installs Studio on a Windows PC ([D238](../decisions/D238.md)). It is for the owner only: not signed, and published nowhere.

## Installing

- **One file for Intel and ARM.** It takes the part for the PC's chip.
- **For this Windows user only,** in `%LOCALAPPDATA%\Programs\loomwright-studio-app`. It asks for no administrator.
- **One double-click.** It shows the standard installer window and opens Studio. It makes a shortcut on the desktop and one in the Start menu.
- **[Studio's Linux](studios-linux.md) comes with it,** as `resources\studio-linux.tar.gz`. The installer doesn't put it into WSL. [The first start](windows-setup.md) does, after the owner's yes.

**Windows will warn**, because the file isn't signed. It says "Windows protected your PC". "More info" and then "Run anyway" goes on. Where Smart App Control is on, Windows can refuse the file with no way around it.

## Updating

Running a newer file replaces the app's folder and nothing else. Projects, settings, saved keys and the start at sign-in stay. The standard box asks to close Studio, also when only the keeper runs. The keeper is stopped then, and with it the kernel and what it runs; Studio opens again at the end.

The kernel in Studio's Linux is still the old one then. Studio offers to change it for the one that came with the file: [updates on Windows](windows-updates.md).

**Known limit:** when the Windows user's folder has an apostrophe in its name, the build tool's own step can't find the running keeper. The update may then stop because files are in use. Nothing is lost.

**The app's folder is deleted whole with each update.** So nothing of the owner's may ever be in it, Studio's Linux least of all.

## Uninstalling

First come the two standard boxes: "Are you sure?", and "Studio is running. Click OK to close it", because the keeper always runs. Then Studio asks whether the projects and data stay.

| | Always removed | Kept, unless the owner chooses "Delete for good" |
|---|---|---|
| **What** | The app, its shortcuts, its links, its start at sign-in, and a first start that still waits for a restart | Studio's Linux with the projects and Wright's memory; settings, saved keys and the log |

- **Two deliberate clicks delete.** Enter never does. Cancel, Escape and closing either box leave Studio installed.
- **The second box names each project with work that is only on this PC:** changed files, commits on no remote, stashes, tags that may not be pushed, and files that git was told not to watch. A remote that is a folder on the same PC doesn't count. If Studio can't check, the box says so.
- **Not named:** files that git ignores, files outside a git project, projects inside a `node_modules` folder, and commits left from a deleted branch.
- **A Linux that a first start left unfinished** goes with "Delete for good" too, and stays otherwise. It can't be asked what is in it, and the second box says so. An unfinished one of the same name in another folder isn't Studio's and stays.
- **It counts as deleted only when Windows lists it no more.** Otherwise a box says that it couldn't be deleted.
- **A silent uninstall asks nothing and keeps everything**, unless someone adds the build tool's own `--delete-app-data`, which deletes the settings and saved keys. If the question fails, a plain box says that going on removes only the app.
- **WSL stays,** because other programs may use it.

The app itself asks, started by the uninstaller with the word `uninstall` (`app/electron/uninstall/`). It is a word and not an option, as for [the keeper](keeper.md). `app/build/installer.nsh` holds the few steps that only the uninstaller can do.

## Making it

The `Studio's Linux` workflow makes it on GitHub's Windows machine from the two Linux files of the same run, and keeps it with the run for a week. By hand, on Windows, in `app/`:

```
npm run package:windows -- <the folder with the two Linux files and their .sha256>
```

For the owner's own PC, the Linux file can be one built with `--own-use`, which has the Claude tool inside. `--one-chip` makes the installer from one Linux file only. The result is then called `Loomwright-Studio-Setup-own-use.exe`. Don't share it: the script refuses to make it on a CI machine, where it would be uploaded.

- **Every download has a pinned checksum.** Electron's come with its pinned npm package, and those of the build tool's own programs are inside that tool. A download without one stops the build.
- **The Claude tool is not inside** the file that the workflow keeps, because anyone can download it there. So that file alone can't run a session.

## The check

`app/scripts/windows-proof/installer.mjs` runs with each build, on the finished file. It installs as an ordinary user with no administrator rights, installs by double-click, updates, uninstalls silently, and uninstalls by pressing the real buttons, the last time with a Linux that is only half in. After each it looks at what is left, and that the project's changed file is still there. The pictures of the windows are kept with the run.

**Not tried there:** a real Windows 11 PC, its warnings, and the ARM half.
