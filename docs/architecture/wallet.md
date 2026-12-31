# The wallet's locked files

Part of [the architecture](../ARCHITECTURE.md). Decision: [D247](../decisions/D247.md). Code: `app/wallet/` (the Mac's helper, Swift) and `app/electron/wallet/helper.ts` (Studio's side).

**Only the signed-in sites use this** ([below](#the-signed-in-sites)). Only the app's main process may. The kernel and the sessions have no way to it, and the window can only ask for what the owner can press there.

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

**A program that can write inside the app can put itself in the helper's place** and gets what Studio gives it to lock away. It could replace all of Studio as well, so Studio doesn't check for it. Only Apple's paid certificate helps ([D291](../decisions/D291.md)).

The helper keeps nothing between calls. After `open` Studio holds the secret, so locking again also means that whoever asked for it lets it go.

## The files

One for each item, `<name>.locked`, in a folder only the owner can read. `site`, username and password are inside. From outside one sees the item's name, its size in steps of 1 KiB and when it was written. So a name must not say what it is for: a login gets a random one.

The name and the site are bound to what is locked in. If any of the three was changed, or the file is asked for with another site, it doesn't open.

An item that is being written has a second file, `<name>.locked.new`, until it is whole. `remove`, `wipe` and the next `seal` take one that was left behind.

## The signed-in sites

Decisions: [D252](../decisions/D252.md), [D283](../decisions/D283.md), [D291](../decisions/D291.md), [D297](../decisions/D297.md), [D300](../decisions/D300.md), [D325](../decisions/D325.md). Code: `app/electron/browser/signed-in.ts`, made by `setUpSignedIn` in `index.ts` beside it, over the kept tabs of [the owner's browser](browser.md#the-owners-own-tabs). It is off in the installed app (`mayKeepSignIns`).

**The screens** ([D325](../decisions/D325.md)): behind the eye in the address field is what concerns the page in front (`app/src/screens/browser/EyePopup.tsx`), under the key beside the field are the page in front, to stay signed in to (`StaySignedIn.tsx`), and all kept sites (`SignIns.tsx`), and the sidebar has a line to unlock them (`TabList.tsx`). Whenever the names or the rows' places change, the buttons wait a second (`useUnread` in `popup.ts`). They reach it through `window.api.keptTabs`, which exists only where it is on. `kept-tabs-link.ts` checks the window's words and cuts the answers down: names, whether something is locked, and how many tabs wait, never a cookie or a whole address. Before a press the pop-up says which other tabs it signs out or closes, by the same rule for a site as the main process (`app/src/api/whose-site.ts`). "Stay signed in" sends the name the owner saw, and is refused if the tab is on another host by then. A lock takes the names out of the window at once, before the helper is asked anything. What the owner pressed goes on when the pop-up is closed, and its result is then said in a message. After a lock such a message has no kept site's name either. Locking and signing out of everything never wait for another press. Before signing out of everything, the window stops Wright's browser task, for three seconds at most.

**The question after a sign-in** ([D325](../decisions/D325.md)): `app/electron/browser/sign-in-hint.ts` notices it in the main process, only in ordinary tabs and only where this is on. It takes three things together: the owner's own key in a password field, a lasting cookie of that site after it, and a page without a field for a password or a code. Of a cookie only its site and the time count, never its name or value. The two questions to the page run in a JavaScript world of their own and are answered with yes or no. All that comes of it is `offer` in the tab's state, the host of the page's own address, which `StayOffer` shows. `signed-in.ts` says where Studio may ask (`mayAsk`): not at a site it knows to be kept, and not at one in the owner's "never" list. That list is `never-ask.ts`, encrypted through the same vault as the approval phrase. If it can't be read, nothing is asked anywhere. The key store may ask the owner something first, so neither the window's answer nor signing out of everything waits for it.

| Call | Asks the owner | Does |
|---|---|---|
| `keep` | once, if others are saved and locked | moves the site of an ordinary tab, with its sign-in and all its tabs, to the kept store and saves it. `kept: false` leaves the tab as it was; otherwise `saved` and `left` say whether the file has it and whether ordinary tabs may still be signed in there, and `also` names the kept sites that had come in through it |
| `saveAgain` | no | after an answer without `saved` |
| `unlock` | once, if anything is saved | brings the saved cookies back, and the tabs, which load when picked. `refused` can't be helped by asking again; signing out of everything clears the way |
| `lock` | no | closes the kept tabs at once, empties the store, saves the last change |
| `signOutOf` | no | one site: writes the file without it, closes its tabs and those that had been there, clears what it stored. If something may be left, it locks. Its ordinary tabs close too, and that store is cleared of it; `left` says if something may be there |
| `signOutOfEverything` | no | closes all the owner's tabs, empties every store and deletes the saved sign-ins. The next start deletes the public browser's folder too, with whatever it has stored since. A failure means that something may be left |
| `storeFor`, `mayFollow` | no | which store an address opens in, and whether a kept tab stays kept where it is sent on to |

`main.ts` calls `lock` when the screen locks, the Mac sleeps, another account comes to the front, and on quit. Quitting doesn't wait for the file: a change of the last five seconds can be lost.

One locked file, `signed-in`, holds the list of kept sites and their lasting cookies. If it can't be written, the older one stays, and the next change or the lock tries again. If it would be over 4 MiB, the largest sites are left out. If Chromium's network process ends, its store is gone, so Studio locks without saving. A mark in the store (a cookie for `studio.invalid`, sent to nobody) tells an empty store from a lost one, so a lost one never replaces the file. A store that can't be emptied, or doesn't answer within ten seconds, is given up for a new one (`renew`).

**The cookies** go through `cookie-jar.ts`: Chromium's debugging calls on a blank page of Studio's own (one in each store for a whole step, because a new page takes up to a second on a slow Mac), because Electron's cookie calls leave out which surrounding site a cookie is tied to.

**Nobody else hears of it.** No site, address or number goes to the kernel or a log. `e2e/signed-in.spec.ts` looks for them there.

## For the next steps

- **The folder** is `wallet` in the packaged app's own folder. A development build has `wallet-development`, because it runs a helper that a session may have changed.
- **The list of logins, with their sites, must be a locked item too.**
- **Tell the owner when a later change could not be saved.** `keep` says it; after that the lock tries again and says nothing.
- **One touch for a login and the saved sign-ins together:** the helper can (`open` takes both), `unlock` doesn't offer it yet.

## Another system

It needs a program that answers the same calls, in the same place (`walletProgram`). The tests in `helper.test.ts` say how it must behave. Where there is none, `state` answers `unavailable`.

## Tests

`npm run test:wallet` in `app/`, on a Mac; CI runs it in the `macos` job. It builds two programs that never go into the app: one with a stand-in for the finger, and one that goes to the real chip without a finger, which has to refuse. That last one is skipped where there is no chip or no finger, as on GitHub's Macs, so run it on a real one after a change to `app/wallet`. No test asks anybody. `check-package.mjs` fails if the helper is missing, is the stand-in, or has another program beside it.

The signed-in sites have `signed-in.test.ts` and `cookie-jar.test.ts` in `electron/browser/` on stand-ins, and `e2e/signed-in.spec.ts` in the real app: made-up sites, Chromium's real stores, and `e2e/fixtures/wallet-stand-in.mjs` for the helper. A packaged app ignores that stand-in.
