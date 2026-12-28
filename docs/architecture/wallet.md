# The wallet's locked files

Part of [the architecture](../ARCHITECTURE.md). Decision: [D247](../decisions/D247.md). Code: `app/wallet/` (the Mac's helper, Swift) and `app/electron/wallet/helper.ts` (Studio's side).

**Nothing in Studio uses this yet.** Only the app's main process may. The window, the kernel and the sessions have no way to it.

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

The helper keeps nothing between calls. After `open` Studio holds the secret, so locking again also means that whoever asked for it lets it go. That comes with the browser's lock.

## The files

One for each item, `<name>.locked`, in a folder only the owner can read. `site`, username and password are inside. From outside one sees the item's name, its size in steps of 1 KiB and when it was written. So a name must not say what it is for: a login gets a random one.

The name and the site are bound to what is locked in. If any of the three was changed, or the file is asked for with another site, it doesn't open.

An item that is being written has a second file, `<name>.locked.new`, until it is whole. `remove`, `wipe` and the next `seal` take one that was left behind.

## Before Studio uses it

- **The folder:** `wallet` in the packaged app's own folder. A development build needs another one, because it runs a helper that a session may have changed.
- **The list of logins, with their sites, must be a locked item too.**
- **The touch check** in [OPEN_QUESTIONS](../OPEN_QUESTIONS.md) comes first.

## Another system

It needs a program that answers the same calls, in the same place (`walletProgram`). The tests in `helper.test.ts` say how it must behave. Where there is none, `state` answers `unavailable`.

## Tests

`npm run test:wallet` in `app/`, on a Mac; CI runs it in `package-macos`. It builds two programs that never go into the app: one with a stand-in for the finger, and one that goes to the real chip without a finger, which has to refuse. That last one is skipped where there is no chip or no finger, as on GitHub's Macs, so run it on a real one after a change to `app/wallet`. No test asks anybody. `check-package.mjs` fails if the helper is missing, is the stand-in, or has another program beside it.
