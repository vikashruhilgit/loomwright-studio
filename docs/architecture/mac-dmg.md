# Studio for another Mac, in one DMG

Part of [the architecture](../ARCHITECTURE.md). The decision is [D344](../decisions/D344.md).

## Make one

In the checkout, whatever branch is in it:

```bash
git fetch -q origin main && git show origin/main:scripts/make-mac-dmg.sh | bash
```

The DMG goes to `~/Studio DMGs`. The last lines say where it is, which commit it holds and how big it is.

| Part | What it does |
|---|---|
| `scripts/make-mac-dmg.sh` | Looks at what this Mac has, copies the newest `main` to a folder of its own, gets Node, runs the build there and removes the folder |
| `app/scripts/package-mac-dmg.mjs` | Builds both parts and the DMG. Refuses to run in a checkout |
| `app/scripts/check-mac-dmg.mjs` | Opens the finished DMG and checks it. Without its ok there is no file |
| `app/scripts/mac-dmg/` | The pinned Node, "Read me first", and what counts as private |

- **The script comes from `main` too,** so an old branch in the checkout doesn't matter. Bash reads it from a pipe, and no step reads the same pipe.
- **The copy is made with `git archive`.** No worktree and no branch is added to the checkout.
- **A run that was ended the hard way** leaves its folder. The next run removes it, once that process is gone.
- **The build has almost no environment:** no token, no `.npmrc`, no build values of the owner's ([D134](../decisions/D134.md)). It uses the same Node that goes into the DMG, so this Mac needs none.
- **A build without the listening part fails** instead of making a DMG where talking doesn't work. That needs Xcode 26.

## What is downloaded

| What | From | Checked by |
|---|---|---|
| Node | nodejs.org | The checksum in `mac-dmg/node.json` |
| Packages | npm | The lock files |
| Electron | GitHub | The list in the pinned `electron` package |

All three are kept for the next time. A new Node is a change of `node.json`, with the line from that version's `SHASUMS256.txt`.

## What is in the DMG

The app, a link to Applications, and "Read me first". In the app's `Resources/kernel`:

- `studio-kernel.tar.gz`: `dist`, the production modules, `package.json`, its lock file and `runtime/node`.
- `studio-kernel.json`: the archive's checksum, the build's name, its version and its commit.

**The build's name** is a checksum of all the files in the archive. Twelve characters of it stand in the kernel's version (`0.0.843+1a2b3c4d5e6f`), so each build gets its own folder under `app/` in the data folder, and the one before stays there until the new one answers.

## What the check looks at

- The app passes [the same check](../decisions/D244.md) as every other build: switches, signature, hardened runtime and rights.
- The archive is the one its checksum was made for. Its Node is the pinned version, signed by the Node.js Foundation. Every program is for Apple's chips. The database part loads.
- **Nothing of this Mac:** no file names the home folder or the folder of the build, holds a whole key, or has the name of a database or a settings file. The names that `tar` keeps are looked at too.

## How the installer takes it

`studio service install` copies `runtime/node` with the kernel, and the plist runs that copy. Its folder and the one of Claude's tool are put at the end of the kernel's `PATH`, each only when the Mac has no such tool. A kernel without `runtime/node` is installed as before.

## The first start

Code: `app/electron/setup/` (`mac-setup.ts` is the order of the steps, `mac.ts` does each one), `app/src/screens/mac-setup/` (the pages). It is there only in a Studio that has an archive inside, so a build without one is as before.

1. **The place.** Opened from the disk file, from Downloads or from macOS's hidden copy of it, Studio only says where to drag it. An install from there would go wrong as soon as the disk is out.
2. **The one yes.** The page says what will be there afterwards. Before the yes nothing is written.
3. **Unpack.** The checksum is compared first. Then `tar` gets the bytes through a pipe and never sees the file. macOS hands its mark of a downloaded file on from an archive to what is in it, and the database part with that mark doesn't load, because nobody with an Apple account signed it. The app itself was allowed by the owner by then.
4. **Install.** The unpacked kernel's own `service install`, with its own Node. It gets the usual folders of tools, because an app that Finder opens has almost no `PATH`, and on a later DMG the choices in the old plist. It is in a process group of its own, so quitting Studio doesn't cut it off. A Studio that is opened meanwhile finds it among the running programs by its folder, and waits for it: there are never two at once.
5. **What is missing.** The Claude key, Git, `gh`, Loomwright and the first project, each with the way to it. Nothing is installed by this page. Git is asked for with `xcode-select -p`, because `/usr/bin/git` is there without it and only opens macOS's question.

`mac-setup.json` in the app's settings folder holds the yes until the last page is left, so a start after a break goes on.

## A later DMG

The owner drags the newer app over the old one. Its archive then has another version than the folder in the plist, and the band offers to finish the install, with [Windows'](windows-updates.md) words. After the press Studio unpacks, waits until `/status` lists no session, and runs the same install.

- **A kernel that gives no answer isn't taken for an idle one.** It may be busy, so Studio goes on waiting, and the owner can stop that. Only without a kernel's process is there nothing to wait for.
- **A session may still start during the wait.** On Windows the keeper holds new ones back; a Mac has no keeper. The install then waits for that one too. One that starts in the last moment ends as with any restart of the kernel, and goes on from its last step.
- **Back to the one before** is the installer's work: the plist, the old folder, and the database when the new kernel had changed its form.
- **From the code or from a DMG** is told by the Node in the plist: a DMG's kernel runs on the one beside it. One from the code is changed only after "Change it…" and a second yes. "Leave it" is kept in `mac-setup.json`, and Settings still has the button.

## Tests

`mac-setup.spec.ts` draws each page against a Mac played from a file, on any computer. `mac-first-start.spec.ts` runs on GitHub's Mac with the real archive and launchd: an archive with the mark of a download, the yes, a second start, a newer kernel, one that ends at once, and one from the code. Saved data is looked for after each. The app from the DMG takes no start options, so a test can't press its buttons; it is started from Applications and from another folder, and has to say what it found.

The `Studio's DMG` workflow runs the owner's command on GitHub's Mac with an empty home folder and a checkout on another branch with unsaved files, and looks at them again afterwards. Then it runs a build that fails. The DMG is never uploaded, because Claude's tool is inside; only the pictures of the first start are.
