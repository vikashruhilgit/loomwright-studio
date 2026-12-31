# The wallet's locked files

Part of [the architecture](../ARCHITECTURE.md). Decision: [D247](../decisions/D247.md). Code: `app/wallet/` (the Mac's helper, Swift) and `app/electron/wallet/helper.ts` (Studio's side).

**The signed-in sites use this** ([below](#the-signed-in-sites)), and so do [the saved logins](#the-saved-logins). Only the app's main process may. The kernel and the sessions have no way to it, and the window can only ask for what the owner can press there.

## The calls

The helper takes one line of JSON on its input and answers with one line, then ends.

| Call | Asks the owner | Does |
|---|---|---|
| `state` | no | whether it can open anything now, and the names of what is there |
| `seal` | no | locks a secret away, in place of an older one |
| `open` | once | opens up to eight items, or none; at most one may be a login with a site |
| `remove`, `wipe` | no | deletes one, or everything |
| `lock` (only on Studio's side) | no | ends an `open` that runs, question included, and drops those that wait, except one with a signal of its own (`lock(true)` ends those too); what is being written or removed is finished |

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

**The question after a sign-in** ([D325](../decisions/D325.md), [D328](../decisions/D328.md)): `app/electron/browser/sign-in-hint.ts` notices it in the main process, only in ordinary tabs and only where this is on. It takes three things together: the owner's own key in a password field, a lasting cookie of that site after it, and a page without a field for a password or a code. Of a cookie only its site and the time count, never its name or value. The two questions to the page run in a JavaScript world of their own and are answered with yes or no. All that comes of it is `offer` in the tab's state, the host of the page's own address, which `StayOffer` shows. `signed-in.ts` says where Studio may ask (`mayAsk`): not at a site it knows to be kept, and not at one in the owner's "never" list. That list is `never-ask.ts`, encrypted through the same vault as the approval phrase. If it can't be read, nothing is asked anywhere. The key store may ask the owner something first, so neither the window's answer nor signing out of everything waits for it.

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

## The saved logins

Decisions: [D316](../decisions/D316.md), [D328](../decisions/D328.md), [D333](../decisions/D333.md). Code: `app/electron/wallet/logins.ts`, made by `setUpSavedLogins` in `app/electron/browser/index.ts`. It is off where the kept sign-ins are. Only `signed-in.ts` calls it. It shares their helper (`setUpWallet`), so two questions never come at once.

**One touch and one lock for both lists.** `openTogether` (`app/electron/wallet/one-touch.ts`) opens the files of both with one question and hands each its own answers. If a file doesn't open with the other (`refused`, `failed`), it asks for each alone, so a spoilt list of logins costs no sign-in. Only the list's own answer can call it lost, and only then does `removeLogins` delete all of them. `missing` means that the file wasn't there when `state` looked, because it opens an empty list that is later saved over the old one. If nobody could look, that is a refusal. Every lock of the kept sign-ins locks the logins.

**What was typed** is read by `typed-login.ts`, called from `sign-in-hint.ts`. `readScript` runs in the page in a JavaScript world of its own and answers with the page's address, the username, and the password as a list of numbers. `readTyped` checks all of it, makes a `Buffer`, and overwrites the numbers. The window gets only `login` in the tab's state: the address and the username. `mayRead` is asked before anything is read, and `remember` takes the login out of the hint once.

**The screens:** the two ticks are in `StaySignedIn.tsx`, a login's line and the form for a change in `SavedLogin.tsx`, the list in `SignIns.tsx`. `kept-tabs-link.ts` answers with id, site and username. A password goes only the other way, in `change-login`. No call gives one back.

| Call | Asks the owner | Does |
|---|---|---|
| `look` | no | whether a finger can open anything now, and whether any login is saved |
| `unlock` | once, if anything is saved | opens the list. `unlisted` counts files of logins that it doesn't know |
| `list` | no | id, site, username, saved, changed. Empty while locked |
| `add`, `remove` | no | need the open list |
| `change` | only for a new username without a new password | the site can't change. The login gets another id |
| `use` | once | gives one login to a piece of work and then overwrites the password. `until` takes the question back. If a lock comes meanwhile, the answer is `cancelled`. Refuses an address that isn't on the login's exact site (`siteFor`) before it asks. A page of this computer has no such site, so no login is saved for one |
| `removeAll` | no | works while locked |
| `lock` | no | at once: the list and any opened password go. What is being written is finished |

**Filling in** ([D333](../decisions/D333.md)). While they are unlocked, `owner-browser.ts` asks the page in front every 700 ms, less often after a slow answer and never while minimised, whether it wants a login. It asks every `https` page, also one without a login, because a page can notice being asked. The answer counts only where one is saved (`hasLogin`). It is `fills` in the tab's state, the exact site, and `FillLogin.tsx` shows the line. A press goes to `fillLogin` in `signed-in.ts`:

1. `fillIn` (`owner-browser.ts`) checks the tab and has the page choose and mark its fields. It gives back a signal, `over`, that ends with any move of the page or the tab.
2. `use` asks for the finger. `over` takes the question back.
3. `fill` checks the tab again and runs `fillScript`, once. The script looks at everything again in the page and fills only the marked fields.

The scripts are in `fill-login.ts`, in a JavaScript world of their own. The mark is a random word known to that world alone, so a page that came in between has none. A script that a stuck page runs late does nothing: it has a time by which it must begin. `filled` on the page keeps `read` and `still` from it, from the windows it opened, and from other tabs of its site, until another page comes. A script that gave no answer leaves it standing (`unsure`).

**The files:** each login has one under a random name, with its site bound in: a line of JSON (`version`, `site`, `username`), then the password as it is. `logins` holds the list, and `going`, the files to be deleted.

**A change** first names its new file as `going`, then writes it, then writes the list with it, then deletes the old one. So wherever it stops, the list on disk leads to a whole login, and the next unlock deletes the rest. A failed write may have happened, so after one nothing is deleted until a later write has worked.

**Not an empty list:** `refused` (it doesn't open: damaged, changed, or other fingers), `damaged` (it opens, and something else is in it), `newer`, and `list-gone` (logins without a list). In all four the store stays locked, so nothing can be written over it. If someone deletes everything, that looks as if nothing was ever saved.

## For the next steps

- **The folder** is `wallet` in the packaged app's own folder. A development build has `wallet-development`, because it runs a helper that a session may have changed.
- **Tell the owner when a later change could not be saved.** `keep` says it; after that the lock tries again and says nothing.
- **A question holds up everything behind it,** for two minutes at most each: a kept sign-in isn't saved while a login's question is on the screen. Only signing out of everything takes it back.
- **Two Studios on one folder overwrite each other's list.** The Mac normally keeps the installed app to one. Look at it again if that changes.
- **A username can come from a page.** Show one with `Username` (`SavedLogin.tsx`), which writes odd characters out.

## Another system

It needs a program that answers the same calls, in the same place (`walletProgram`). The tests in `helper.test.ts` say how it must behave. Where there is none, `state` answers `unavailable`.

## Tests

`npm run test:wallet` in `app/`, on a Mac; CI runs it in the `macos` job. It builds two programs that never go into the app: one with a stand-in for the finger, and one that goes to the real chip without a finger, which has to refuse. That last one is skipped where there is no chip or no finger, as on GitHub's Macs, so run it on a real one after a change to `app/wallet`. No test asks anybody. `check-package.mjs` fails if the helper is missing, is the stand-in, or has another program beside it.

The saved logins have `logins.test.ts` in `electron/wallet/`: most of it on a stand-in in memory, the last part with `npm run test:wallet`. What is read, held and offered after a sign-in is in `sign-in-hint.test.ts`, `together.test.ts` and `kept-tabs-link.test.ts` in `electron/browser/`, the screens in `saved-logins.test.tsx`, and all of it in the real app, over `https`, in `e2e/saved-logins.spec.ts`. Filling in has `fill-login.test.ts` (one in `electron/browser/`, one for the screen), parts of `owner-browser.test.ts` and `together.test.ts`, and `e2e/fill-login.spec.ts`, which goes through the made-up pages of `e2e/fixtures/fill-pages.ts` in the real app.

The signed-in sites have `signed-in.test.ts` and `cookie-jar.test.ts` in `electron/browser/` on stand-ins, and `e2e/signed-in.spec.ts` in the real app: made-up sites, Chromium's real stores, and `e2e/fixtures/wallet-stand-in.mjs` for the helper. A packaged app ignores that stand-in.
