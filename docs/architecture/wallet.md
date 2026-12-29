# The wallet's locked files

Part of [the architecture](../ARCHITECTURE.md). Decision: [D247](../decisions/D247.md). Code: `app/wallet/` (the Mac's helper, Swift) and `app/electron/wallet/helper.ts` (Studio's side).

**Only the lock of the signed-in sites uses this** ([below](#the-signed-in-sites)), and no screen opens that yet. Only the app's main process may. The window, the kernel and the sessions have no way to it.

## The calls

The helper takes one line of JSON on its input and answers with one line, then ends.

| Call | Asks the owner | Does |
|---|---|---|
| `state` | no | whether it can open anything now, and the names of what is there |
| `seal` | no | locks a secret away, in place of an older one |
| `open` | once | opens up to eight items, or none; at most one may be a login with a site |
| `remove`, `wipe` | no | deletes one, or everything |
| `lock` (only on Studio's side) | no | ends an `open` that runs, question included, and drops those that wait; what is being written or removed is finished |

A call that fails answers with one of eight reasons (`WalletRefusal`), never with the system's own text. A file damaged on purpose can also crash the helper; that reads `failed`.

The helper keeps nothing between calls. After `open` Studio holds the secret, so locking again also means that whoever asked for it lets it go.

## The files

One for each item, `<name>.locked`, in a folder only the owner can read. `site`, username and password are inside. From outside one sees the item's name, its size in steps of 1 KiB and when it was written. So a name must not say what it is for: a login gets a random one.

The name and the site are bound to what is locked in. If any of the three was changed, or the file is asked for with another site, it doesn't open.

An item that is being written has a second file, `<name>.locked.new`, until it is whole. `remove`, `wipe` and the next `seal` take one that was left behind.

## The signed-in sites

Decision: [D252](../decisions/D252.md). Code: `app/electron/browser/signed-in.ts`, made by `setUpSignedIn` in `index.ts` beside it. It is a second [browser](browser.md) with the same refusals and a store in memory (`studio-signed-in`).

| Call | Asks the owner | Does |
|---|---|---|
| `unlock` | once, if anything is saved | brings the saved cookies back. `refused` can't be helped by asking again; signing out of everything clears the way |
| `lock` | no | closes the page at once, empties the store, saves the last change |
| `signOutOfEverything` | no | empties both browsers and deletes the saved sign-ins. The next start deletes the public browser's folder too, with whatever it has stored since. A failure means that something may be left |
| `browser` | no | open, read and the rest; `stopped` while locked |
| `used` | no | starts the five minutes again. Studio's calls and the owner's mouse and keys in the page do it by themselves |

`main.ts` calls `lock` when the screen locks, the Mac sleeps, another account comes to the front, and on quit. Quitting doesn't wait for the file: a change of the last five seconds can be lost.

One locked file, `signed-in`, holds every lasting cookie. If it can't be written, the older one stays, and the next change or the lock tries again. If it would be over 4 MiB, the largest sites are left out. If Chromium's network process ends, its store is gone, so Studio locks without saving. The first call after that can go to the process that is gone and get no answer, so Studio asks again until the new one answers. A cookie with odd characters in its path or value may not come back the same. If a lock can't empty the store, it stays locked and every unlock empties it first or fails.

## For the next steps

- **The folder** is `wallet` in the packaged app's own folder. A development build has `wallet-development`, because it runs a helper that a session may have changed.
- **The list of logins, with their sites, must be a locked item too,** and so must a list of the sites that are signed in to.
- **Tell the owner when a sign-in could not be saved.** Today the lock tries again and says nothing.
- **One touch for a login and the saved sign-ins together:** the helper can (`open` takes both), `unlock` doesn't offer it yet.

## Another system

It needs a program that answers the same calls, in the same place (`walletProgram`). The tests in `helper.test.ts` say how it must behave. Where there is none, `state` answers `unavailable`.

## Tests

`npm run test:wallet` in `app/`, on a Mac; CI runs it in `package-macos`. It builds two programs that never go into the app: one with a stand-in for the finger, and one that goes to the real chip without a finger, which has to refuse. That last one is skipped where there is no chip or no finger, as on GitHub's Macs, so run it on a real one after a change to `app/wallet`. No test asks anybody. `check-package.mjs` fails if the helper is missing, is the stand-in, or has another program beside it.

The lock has `electron/browser/signed-in.test.ts` on stand-ins, and `e2e/signed-in.spec.ts` in the real app: a made-up site, Chromium's real store, and `e2e/fixtures/wallet-stand-in.mjs` for the helper. A packaged app ignores that stand-in.
