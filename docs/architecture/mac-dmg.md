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

## Tests

The `Studio's DMG` workflow runs the owner's command on GitHub's Mac with an empty home folder and a checkout on another branch with unsaved files, and looks at them again afterwards. Then it runs a build that fails. Nothing is uploaded, because Claude's tool is inside.
