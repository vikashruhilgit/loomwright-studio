# Studio's browser

D230: the browser itself, the site rules it asks before it opens anything, the [looking session](#the-looking-session) that reads pages with it, [who may use it](#who-may-use-it) and [how a task starts](#starting-a-task-from-chat). The window can only say where a task's page sits in it, and learns which page is there. The browser is in `app/electron/browser/`, the session in `kernel/src/browser/`.

**This is Wright's browser,** and that of the crew members the owner allows. The owner's own ([D263](../decisions/D263.md)) is a second one beside it: [the owner's own tabs](#the-owners-own-tabs).

## What it is

One page at a time, in a `WebContentsView` with its own saved profile. The page always sits in a window: a hidden one, or Studio's while it is shown. It is moved between them, never loaded again. When Studio's window closes, the page goes back to the hidden one and carries on. When Studio quits, it ends.

Studio's own window (`electron/studio-window.ts`) is a `BaseWindow` that holds everything Studio draws in one see-through view. A page put in the window goes below that view, so what Studio draws can lie over it. A `BrowserWindow` can't do that: its own drawing stays below any view that is added, also after being moved (tried on GitHub's machines, 29 December 2026).

**The mouse on Studio stays Studio's** (`window-mouse.ts`). A page is no place to drag the window by. Wright's page goes on belonging to its hidden window while Studio's shows it, and Electron takes no such places from it. The owner's own tabs, kept ones too, are there to be used and need the window, for the keyboard and the file dialogs, so there a rule in every document they open forbids it, which is not a lock. A tab's page belongs to Studio's window from the start, before it is shown: what a page marks while it belongs to no window would stay on Linux, even once the rule is there. The rule doesn't go into a page's frames: Chromium tells a window only of the places in a page's own document, and the test checks that for frames of the same site and of another, also when they are added later. The keys for another screen and for closing the tab work in any page. `e2e/window-mouse.spec.ts` shows it with a real mouse. For Wright's page only the Mac and Windows prove it: on Linux that test passes without it too.

The main process calls `StudioBrowser` (`browser.ts`):

| Call | What it does |
|---|---|
| `open(address)` | Opens an address in the one page. Answers its address, title and HTTP status |
| `read()` | The page's visible text, its links and its fields (what each is, never what is typed in it) |
| `scroll(step)` | `down`, `up`, `top` or `bottom` |
| `follow(linkId)` | Opens a link of the last `read` by its address. The page's own click code doesn't run |
| `search(words)` | Uses the page's own search box, by its address: see below |
| `show(window, bounds)`, `hide()` | Moves the live page into a window and back |
| `onlySites(sites)` | From now on opens only these sites, `www.` or not; `null` is any site |
| `stop()` | Ends the page at once |
| `clearProfile()` | Ends the page and removes everything sites have stored |
| `onEvent(listener)`, `state()` | What happened, and whether a page is open and shown |

**The search box.** Studio finds a visible search field in a form that asks for a page (`GET`), builds the address that form would ask for, and opens it like any other, site rules included. Nothing is typed into the page and none of its code runs. A form that sends (`POST`), leads to another site, or holds a password or file field is not used, and neither is a box that works only by the page's own code. The answer is then `no-search-box`.

If the page changes while it is being read, `read` answers `page-changed` instead of mixing two pages.

**In Studio's window** (`on-screen.ts`). The window names a place, and the main process puts the page there, cut to the window. It keeps it there when a task's page ends and its next one opens. The page goes to the background when the window says so, closes, reloads or crashes.

**Studio lies above the page** (`electron/studio-window.ts`). Where the page may be shown, Studio's window is a `BaseWindow` with what Studio draws in a view of its own, and the page goes in below it. Where the page is, Studio draws nothing (`browser.css`), so it shows through, and a dialog, the command palette, a message or a tooltip lies over it. A click or a key over the page is Studio's. Everywhere else the window is a `BrowserWindow`; that kind can't have a view below its own drawing (tried on GitHub's machines, 29 December 2026).

**The owner watches and doesn't touch** (`hands-off.ts`). Chromium is told to ignore all input for the page: mouse, wheel and keys, in its frames too, on every page the task goes to. The task's own scrolling and links don't go that way, so they work. If that can't be set, or ends, the page is not shown. With Studio above the page as well, there are two locks, and neither leans on the other. This is shown to hold, with a real mouse and keyboard, by `e2e/browser-input.spec.ts` on GitHub's machines: a Mac, Windows and Linux (`PROVEN_ON`). On a system that isn't on that list the page is never shown: no Show it, and no choice in Settings.

**Showing it** (`src/screens/browser/`). A task starts in the background, or in Studio's window if Settings says so (`browserTasks`): then the window goes to the page by itself, only from Chat and only when the owner isn't typing. The row has Show it, or What it did and Move to background. `LivePage.tsx` draws an empty box and tells the main process where it is. The page stays where it is while something of Studio's lies over it. While it is shown, the row names the page that is really there, also when it moved itself.

**Quitting** ends the task (D263), so while one is on, Studio asks first (`quit-question.ts`, `QuitCard.tsx`). A second quit goes through, and so does the computer shutting down. A window that opens for the question asks for it itself (`quitWaits`).

Pressing anything other than a link is not offered. A refusal is `{ ok: false, reason, message }`; the reasons and their sentences are in `types.ts`.

## What it refuses

| Refused | How |
|---|---|
| Anything but http and https | By address, before a page exists, and again for every request a page makes (WebSockets included) |
| This Mac, its own network, and private or reserved addresses, Studio's kernel included | By what a name resolves to, at the moment of connecting; see below |
| A site the [site rules](#site-rules) don't allow | Before opening, on each redirect, and when a page moves itself. Not asked for what a page loads or embeds; `read` leaves embedded pages out |
| A site not on the owner's own list, when there is one | At the same moments, before its name is looked up (`site-not-listed`). What a listed page loads or embeds from elsewhere still loads |
| Every permission and device | The profile's handlers |
| Downloads, new windows, print and other dialogs, outside apps, background workers, pages fetched ahead or packed by their site (signed exchanges), PDFs, sound and video files | The profile's and the page's handlers, and a sandbox policy added to every page |
| Client certificates, and a site's name-and-password question | Answered with none |
| Studio's preload, Node, files | The page has no preload and no Node, and runs in Chromium's sandbox |

**Names and addresses.** Chromium looks names up by itself, so a check made first proves nothing about the connection made later. `guard-proxy.ts` closes that gap: while a page is open, its profile can only connect through a small proxy inside Studio. The proxy looks the name up, judges every answer, and connects to exactly the address it judged. A name that isn't found within 10 seconds counts as not found. It listens on this Mac only, with a new password for each page. https passes through it sealed.

Two consequences: the browser doesn't use a proxy set in macOS, and a site that is only reachable over a VPN's private addresses doesn't open.

## Site rules

`site-rules.ts` answers one question before a page is asked for: may Studio look at this address? The browser asks it itself, for every address opened, every redirect and every time a page moves itself. Whoever holds the browser can only ask it to open something, so no caller can go round the check, and there is no "do it anyway".

| Answer | When | What the owner gets |
|---|---|---|
| Allowed | The site isn't on the list, and its `robots.txt` doesn't forbid the address or doesn't exist (404 or 410) | The page opens |
| Forbidden | The site is on the list, or its `robots.txt` forbids the address | The page isn't opened. Studio says why, where that was read and when, and what else they can do |
| Not known | Studio couldn't read the site's `robots.txt`, or not check it within its limits | The page isn't opened ([D249](../decisions/D249.md)). Studio says so, and the owner can try again later or look for themselves |

A refusal is `site-not-allowed`, with the sentence in `message` and the rest in `site` (`SiteRefusal` in `types.ts`). The `refused` event carries `site` too, for when a page moves itself.

**The list** is `site-list.ts`: LinkedIn, Apple, eBay, YouTube and X, each read on 2026-12-28. A listed site is never asked for anything, its `robots.txt` included. To add one, read its official rule first; a test refuses an entry without a page on the site itself and a date. An entry covers the site and its subdomains, not its other addresses: eBay's sites in other countries are not covered.

**`robots.txt`** is read live by [RFC 9309](https://www.rfc-editor.org/rfc/rfc9309): groups, the longest match, up to five redirects, the first 512 KiB.

- **The name is `LoomwrightStudio`.** A site can use it in its `robots.txt`. It is part of the user agent that Studio's browser already sends, and the request for the rules file gives it with its purpose. Studio never pretends to be another browser.
- **`Claude-User` counts too.** Anthropic [gives that name](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler) to Claude opening a page because a person asked, which is what happens here. A site that turns it away turns Studio away, unless its file names Studio. It can only add a refusal.
- **Stricter than the standard** where that is in doubt. The standard lets a crawler in after any 4xx answer. Here only 404 and 410 mean "no rules": Stack Overflow, for one, sends its rules with status 418, and they forbid everything. A redirect from https to http, a sixth redirect, a compressed answer, a file broken off half way, and a file over the limit that didn't already forbid the address are all "not known". So is a page that checks for robots, sent in place of the rules. Any other page there counts as no rules: many small sites answer every address with their front page.
- **The request** goes only to an address that `addresses.ts` judged, again after each redirect. It sends no cookie and gives up after 5 seconds in all.
- **Kept in memory only:** an hour for an answer, a minute for a failed read, 100 sites at most. One read at a time for a site.
- **The work is bounded too.** A file can be written to be slow to check, and the check runs in Studio's main process. After 5 million compared characters for one address the answer is "not known". At the worst that took 14 ms, and reading a file 22 ms, on the owner's Mac.
- **Its text is untrusted.** Nothing of it leaves `robots.ts`, not even in an error, and it can't undo the list or a "not known".

**What it doesn't catch.** A site whose terms nobody has read and whose `robots.txt` says nothing passes. So does one that says it in another way, such as Cloudflare's `Content-Signal` line or a tag in the page. Terms change after the day they were read. This is not legal advice, and "allowed" is not the site's permission.

## Limits

In `LIMITS` (`types.ts`): 30 seconds to load (once its text is there a page gets 5 seconds more, then what is still loading is stopped), 50 MB over the network for one page, 1 GB of memory for the page's processes (checked each second, so a page can pass it for a moment). Reaching one closes the page and says which. A page's data is counted from its main request, not from Chromium's word that the page has changed, which can come after much of it is in. The page before is cut off at that moment and can load nothing more until the new site begins to answer, so its bytes are not the new page's. That also holds when a page only asks for a download. What its scripts ask for in the moment between the answer and the change does count as the new page's. A page that stops answering is reported after 10 seconds and stays open until `stop()`. Cutting the page before off makes Chromium report that page as failed if it was still loading; `onLoadFailed` in `browser.ts` drops that report, so it is never taken for the new page's.

## The looking session

One short session that reads public pages for one task and reports (`kernel/src/browser/looking.ts`). It holds six tools: open, read, scroll, follow, search and report. It has no email, Slack, GitHub, memory, files, commands or web search, no connector of the crew member it works for, and no Loomwright plugin. Its policy is a constant in the code (`LOOKING_POLICY`), and no other session is offered these tools.

**The kernel asks and the app does.** Every other call goes from the app to the kernel, so the app fetches the asks (`kernel/src/browser/link.ts`, `app/electron/browser/kernel-link.ts`):

1. While a task is on, the heartbeat's answer has `browser: true`. With no task there is no extra request.
2. The app then asks `GET /browser/asks`, which the kernel holds for up to 8 seconds, does what it says, and answers with `POST /browser/asks/:id`.
3. `on: false` ends the browser. So do three failed requests in a row, and quitting Studio.

A session and the CLI are refused on both routes. The kernel never tells the app that an address was checked: the browser asks its site rules itself. Each ask carries the task's `sites`: a list, or `null` for any public page. With neither, the app opens nothing.

**Limits.** The pages, the tokens, the pause between two pages of one site, the minutes and the model come from the agent's [saved settings](#who-may-use-it). The kernel has no default for any of them: they are the owner's (D24).

| Limit | What happens at it |
|---|---|
| Pages | Each open, follow and search counts, also one that was refused. After the last, only reading and the report are left |
| Tokens | Counted as they are used: input, output and cache writes. Where the owner chose "Tell me and go on", it goes on, and stops and asks at five times the number ([D327](../decisions/D327.md)); the minutes don't run while it waits. Otherwise the look tools are refused, and after two more answers without a report the session is stopped |
| Minutes | The task ends |

One task at a time. None starts while Studio is paused or killed, while the app is closed, or while the machine is over the hold rule the owner set (D70).

**Ending.** The browser goes first and the session second, for a Stop, Pause all, the kill switch and a limit, also in the middle of a page. A task cut off by a kernel stop is closed as `lost` and never resumed.

**The record** is `browser_tasks` and `browser_steps`: the task sentence, the model and who chose it, the limits, the sites it was held to, the pages and tokens used, how it ended, the report, and for each step its time, what was done, the site and the address without its query, with the reason when it was refused. It never holds page text, typed words, screenshots or passwords. The session log says which tools ran and keeps no text, not even of a command that was refused, and Claude writes no file of the session.

**What a page says is data.** Each result is cleaned of control and hiding characters, cut to 48,000 bytes and wrapped as untrusted. So is the report, because a page may have shaped it: see [below](#starting-a-task-from-chat).

**Honest limits.**

- An address and a search are themselves messages to a site, so the task sentence must hold nothing private.
- The path of an address is recorded, and a site can put what was searched for there.
- An answer's output tokens are reported in full only with the next one, so the count can be low by the last answer.
- The API token is shared by everything on this Mac that may read it, as for the heartbeat: a program that holds it could answer an ask. The answer is untrusted anyway.

## Who may use it

[D255](../decisions/D255.md). The settings are `browser` in the agent's settings file, checked by `kernel/src/browser/settings.ts`: `access` (`off`, `public` or `sites`), `sites`, `model` (`same`, `ask` or one model) and `limits`. No `browser` means Off. Anything but Off needs a model and all four limits.

- **Only the owner's Edit form writes it** (`POST /agents/:id/edit`), for Wright too. A session is refused there, and the settings verb and a change a session proposes have no such field. Turning it on or adding a site needs the second yes. Fewer sites, another model and other limits don't.
- **`startBrowserTask`** (`start.ts`) is the one way to a looking session. It reads the settings at that moment, checks that the session is the agent's own, and lets `chooseModel` decide.
- **`chooseModel`** (`model-choice.ts`) is D255's table. Its answer can be `ask_model`: the owner is to be asked first, and nothing starts. Who chose is kept in the task's record: the owner, the session, the setting or the member.
- **What the owner typed** is the message the session is answering, read from the kernel's own table. It counts only with the mark `typed`, which the kernel sets when a message arrives from the app and wasn't spoken (`typedMark` in `kernel/src/brain/routes.ts`). A message from a session or the command line, one the kernel wrote itself and an older one have no mark, so they don't count. The mark rests on what the caller says it is; [D255](../decisions/D255.md) has that limit.

## Starting a task from Chat

`kernel_browser_task` (`task-tool.ts`) takes a sentence and at most a wish for a model. The agent, the session and the message come from the kernel.

- **Only in answer to the owner's own message,** and once for each. Not from a trigger, a playbook, another crew member, an approval's answer or a browser report, so a page can't lead to the next task. In a talk it isn't offered.
- **It is in no tool list.** The message handler adds it to that one turn while the browser is on for the agent, and the tool checks all of it again itself.
- **It answers at once.** The chat goes on, and nobody waits for a page.

**The report is a message of its own** with the source `browser:<id>`. It is queued in the transaction that ends the task, so a kernel that dies just then loses neither or both. It goes on in the chat that asked, from its newest answer. The agent reads it wrapped as data, after one line of the kernel's. It never counts as typed by the owner. A task that ends without a report says why in the same way: stopped, at a limit, or cut off because Studio stopped. In Chat the owner sees the kernel's line, with the report closed under it, as plain text.

**From a page of the owner's** ([D296](../decisions/D296.md)): `POST /browser/ask-wright` (`ask-wright.ts`) takes a question and an address, from the window only.

- The two stay apart. The question is the task; the address is named beside it as the site's words (`lookingPrompt`). Only the question can name a model.
- It never goes through `POST /ask`, whose text counts as typed by the owner for a session that may hold their mail.
- `maySend` refuses an address with a query, a fragment, a name or a password, or in another form than Chromium's. It doesn't cut one: what goes is what the owner was shown. The app leaves the query and fragment out before it shows the address (`addressToSend` in `AskWright.tsx`), and says with `cut` that it did.
- A site that isn't on the owner's list is refused before a session is paid for.
- The question becomes a message of a new chat in the transaction that records the started session, so a refusal leaves none. It has no session and no answer of its own: the report follows it, as above. Its `text` is the question alone, because whatever reads a message takes that for the owner's words. The address is in its `detail`, after `page_sent: `, or `page_sent_cut: ` when a part was left out (`pageSent` in `brain/messages.ts`). A quoted chat gives it as a note of Studio's, `GET /browser/tasks/:id` gives no `asked` for it, and there is no Reply under it.
- If the session manager refuses, the address is taken out of the task's record again.

**The text of such a page** ([D299](../decisions/D299.md)): `POST /browser/read-page` takes a question, the site's name, the text and `cut`, from the window only. Everything above holds, with these differences:

- `own-page-text.ts` in the app reads the page, once, when the pop-up opens, in a JavaScript world of its own. `cleanPageText` holds the answer to the limits and takes hidden characters out before the owner sees it. The kernel refuses a text that still has any.
- It is a browser task with a page limit of 0 (`given` in `looking.ts`). `READING_POLICY` has the report tool alone, and `openBrowser` isn't called, so the app opens nothing.
- The text is in the session's prompt, wrapped as data, and nowhere else. The message's `detail` is `page_read: <words> <site>`, or `page_read_cut: …` (`pageRead` in `brain/messages.ts`).
- The app doesn't offer it on a page with a password field or on a site of `site-list.ts`, and never reads a kept tab. The kernel can't check that.

**Parts of such a page** ([D302](../decisions/D302.md)): `POST /browser/read-parts` takes a question, the address or null, up to five parts and up to ten distances, from the window only. It is the same kind of task as the page's text, with these differences:

- **The still.** `ownTabs.still` (`takeStill` in `owner-browser.ts`) asks the page twice where its parts and fields lie, and takes a picture in between, once the page has drawn what it said (`PAGE_DRAWN_SCRIPT`). If a field moved, it tries again, and gives up after four times. The picture is made one pixel for each point, and `coverUp` paints over every field, frame and drawn area in its bytes. Only then does the window get it. The script is the text reader's, in a second mode (`PAGE_STILL_SCRIPT`).
- **Drawing** ([D306](../decisions/D306.md)) happens there as well (`Drawing.tsx`). `marks.ts` paints both the sheet and the picture that goes. In the request it is `drawing`: one picture, and the words the owner wrote on it. The message's detail then has `drawn`.
- **Picking** happens on that picture in Studio's window (`HeldPage.tsx`), while the page lies below it. What is added is in this window's memory (`held.ts`), for one tab and one address, and goes with the tab.
- **The kernel** (`page-parts.ts`) takes only known kinds, one line of text without hidden characters, colours as numbers, and a PNG or JPEG of at most 1,568 points a side by its first bytes. Anything else is refused.
- **The pictures** go beside the prompt (`pictures` of `startSession`), which only a session that looks may have, because its program writes no file. They are in no record. The session ends with its report, as they would go again with every further call.
- The message's `detail` is `page_parts: <parts> <distances> <site or ->` (`pagePartsSent`).

**For the owner only,** a session is refused on all three:

| Route | What it gives |
|---|---|
| `GET /browser/tasks` | The running task's id, and the newest 50 |
| `GET /browser/tasks/:id` | One task with its steps and its report |
| `POST /browser/tasks/:id/stop` | Ends that task, and no later one |

**The question which model** ([D319](../decisions/D319.md), `kernel/src/browser/model-question.ts`). With "Ask me each time", or when an agent wants another model than the saved one, a card asks and no session starts. The app answers with `POST /browser/model-questions/:id/answer`, and the card is settled in the same step that records the session. Don't start is the card's ordinary no. An ordinary yes is refused. A restart closes an open question and tells the agent.

**Not yet:** the task's own page in Studio, and that question beside the owner's own page ("Ask Wright").

## What is kept, and what never is

- The profile is `Partitions/studio-browser` in Studio's user data folder: cookies and what sites store themselves, such as sign-ins. There is no disk cache, so the pages that were read are not in it. `clearProfile()` empties it.
- When its page ends, nothing more gets through the guard proxy at once, and the port stays Studio's until the profile is led nowhere and has no connection left (`let-go.ts`, for the owner's tabs too; [D337](../decisions/D337.md)). The next page waits for that. A step that fails or gets no answer in two seconds leaves the port taken until Studio quits, and the next page gets an empty profile in memory. The folder is Studio's again with the next start; `clearProfile()` empties both.
- Page content and addresses are never logged and never put in an error. They leave only as returned values, all untrusted (invariant 3). An event carries an address without its query, and no page text.

## Cost

Measured on 2026-12-27 on the owner's Mac, on local pages (Electron's own numbers):

- **Not used:** no window, process, timer or port.
- **One page:** a small page's process held 91 MB. With a long page (3,000 paragraphs) open, all of Studio's processes together held 151 MB more than before, with no measurable processor use while idle.
- **After Stop:** the page's process is gone, about 10 ms after `stop()` even when stuck in a loop. Studio's shared processes kept 12 MB.

Real pages will hold more; the design round saw 119 to 259 MB on four public ones.

## Tests

`e2e/studio-browser.spec.ts` runs the real app on throwaway local pages. As local addresses are refused, made-up `.test` names lead to the test's own server through `test-seam.ts`. A packaged app ignores that seam, whatever its environment says (`seam.test.ts`). The site rules are tested on their own with stand-ins, and once through the real app. `kernel/test/browser-looking.test.ts` runs the looking session in a real kernel with a stand-in for Claude and for the app; one test in the browser spec runs the app's half against a stand-in kernel. `kernel/test/browser-task-tool.test.ts` starts tasks from a chat and from a page of the owner's, and follows the report back. `e2e/browser-page.spec.ts` drives the Browser screen, the bottom bar and the menu bar against a stand-in kernel. No test reads a real site.

## The Browser screen

`app/src/screens/browser/`. `index.tsx` is only the frame. What it shows comes in two parts, each in a file of its own: `TaskPart.tsx` (the page of a running task, its record and Stop) and `SignedInPart.tsx` (the signed-in sites). A part says with `shows(api)` whether this run of the app has anything for it, read once when the window loads. The sidebar entry, second after Chat, exists only if one says yes. `TaskPart.tsx` always has. `SignedInPart.tsx` has nothing yet.

**One row above the page** (D263). A screen can give `Row` in place of the window's title bar: `BrowserRow` is 40 points high and says who reads which page, with Stop. It can also give `NavList`, a list under its own sidebar entry while it is open: `TabList` holds Wright's entry, then the owner's tabs.

**Four states:** nobody may browse yet, nothing to do, at work, finished. "Let Wright use it" and "Choose in Team" only lead to Team; `#/team/<id>/browser` opens the Edit form at its browser part and turns nothing on. "Start again" sends the owner's own message once more with one press, as the message box would (`POST /ask`), in the conversation it belonged to. So a task still starts only from the owner's message, and Wright decides again whether one is needed. A message that wasn't typed in the window (from the command line, or spoken) goes into the message box instead, because what the window sends counts as typed, and typed words may name a model (D255). The page itself isn't shown yet, so the list of what it did stands there.

**One source.** `task.ts` reads the tasks for the page, the sidebar and the bottom bar, so they can't disagree. The kernel's `browser_task_*` events bring the list again. No event says that a page was opened, so a running task's steps are read every 2 seconds, and only while the page is open. Addresses are text, never links.

**The sign and Stop.** While a task works, the bottom bar says so on every screen (`DockSign.tsx`), and a second picture, a globe, is in the menu bar with every window closed (`electron/browser-sign.ts`). Each has Stop, which ends that task by its number. The globe is made once for a task and never changes (D112). Its "Show it" is the only thing outside the window that leads to this screen: no link can. A failed read keeps the sign, as the task may still work.

## The owner's own tabs

`app/electron/browser/owner-browser.ts` (D263). A browser for a person, apart from Wright's: it shares only the check of addresses (`addresses.ts`) and the kind of proxy (`guard-proxy.ts`), each with its own copy running. Built so far: open a tab, type an address or words to search for, back, forward, reload, close. It is on in every unpackaged run, and in the installed app on the Mac (`mayHaveOwnTabs`).

**Nobody but the owner's window hears of a tab,** unless the owner sends an address or a text with "Ask Wright" ([above](#starting-a-task-from-chat)). Names, addresses and their number go from the main process to that window (`window.api.ownTabs`) and nowhere else: not to the kernel, a log, the window's address or the disk. The stores are in memory, so quitting Studio ends every tab, cookie and sign-in, except for the kept sign-ins in their [locked file](wallet.md#the-signed-in-sites).

**The page's width** ([D305](../decisions/D305.md)) is Studio's window's alone: `page-width.ts` keeps one per tab, and `PageBox` in `OwnPage.tsx` makes the page's box as wide. The main process lays the page over that box as always, and knows of no width. Studio's own zoom (`ownTabs.zoom`) is taken out, because pages aren't drawn with it. While the edge is dragged, an empty layer lies over everything, so that the page goes below and doesn't take the mouse.

**Find, Zoom and Open in my own browser** ([D314](../decisions/D314.md), [D315](../decisions/D315.md)): Find's box is a `WebContentsView` of its own (`electron/browser/find-box.ts`) with its own page (`find.html`, `src/find/`) and its own small bridge (`electron/find-preload.ts`). It lies above the page, which lies above Studio's drawing, so the page stays in use. When Studio draws something over the box, the order turns: page, box, Studio. `owner-browser.ts` decides when it is open, passes the words to `findInPage`, tells the box only the last answer to the last question, and moves the box away from the place Chromium names (`findPlace`). The window learns only where the box lies. Every page is made with Chromium's zoom mode `isolated`, so that a size is the page's own and not its site's; the tab keeps it for a page it gets later. The zoom keys are taken in `onKey`, before the menu's own. `outside` hands the tab's address to `shell.openExternal`, after it was compared with the one the window showed; it doesn't go through the list in `open-external.ts`, which is for addresses that Studio shows by itself.

**The page in a corner** ([D307](../decisions/D307.md)): `Corner.tsx` stands outside the screens in `App.tsx`. It works out where the frame goes, looks ten times a second and at every change whether something in `KEEP_CLEAR` or a button in `ANSWERS` would lie under it, and sends `ownTabs.place(…, corner)`: a place, or null to take the page away. The main process holds which tab it is and lays the page there only while the Browser screen shows none. It draws it smaller with `enableDeviceEmulation`, which leaves the page as wide as it was; a new document may lose that, so it is set again, and taken off again even if it may be gone. Clicks and keys are held back in the main process, not in the window.

**Two stores, and one for each page of this computer** ([below](#pages-of-this-computer)). Each tab belongs to one: `own` for ordinary pages, `kept` for sites the owner stays signed in to. Each has its own cookies, its own proxy and the same refusals. A tab is kept only by the owner's word behind the eye ([the wallet](wallet.md#the-signed-in-sites)). In the installed app that is off (`mayKeepSignIns`), so there every tab is an ordinary one. The rules:

- A page in an ordinary tab can't open a kept tab, whatever address it names.
- What a kept page opens in a new tab stays kept only if `storeFor` says so. It is asked with the page or frame that opens it, as Chromium names it, so that a frame of another site can't pass for the page around it. Where Chromium names none, and for the rest, it is an ordinary tab without the kept cookies.
- Only an address the owner types, or "I'm signed in", can move a tab to the kept store. It gets a new page there and loses its way back. Words to search for always go to an ordinary tab, also when the owner stays signed in to the search engine's site. Enter on the address that already stands there never leads into the kept store, because the page may have chosen it.
- Every address on the way counts, not only the first ([D291](../decisions/D291.md)). While the owner has done nothing in a page that Studio opened, `mayFollow` is asked wherever it is sent on to. If it says no, the tab goes on as an ordinary one.
- After a lock, a tab that another site led to its address (`brought`) comes back as nobody's choice, any other as the owner's ([D297](../decisions/D297.md)). `ways` says where a move began, before any redirect, and who sent it. `strange` holds a short sum of each address that others chose, for the way back. `byLink` goes through the lock as well, so that `mayFollow` answers as before. The site that signs a kept one in stays signed in in the ordinary tabs.
- After that, a kept page that moves to another site stays in the kept store, so the separation isn't complete.
- A tab that comes back after an unlock waits: nothing of it loads until the owner picks it, and it never comes forward by itself.
- Ending a store, whichever it is, closes its tabs and lets nothing more through its proxy at once. The proxy's port stays Studio's until the store is led nowhere and has no connection left (`let-go.ts`). The store's next run waits for that, but never longer than a few seconds: a step that fails or gets no answer in time (`LET_GO_MS`) leaves the port taken until Studio quits, and the store is given up for a new, empty one. The kept store is renewed by `signed-in.ts`, which locks first if it was open.
- `end("kept")` closes the kept tabs and their proxy together. It doesn't empty the store: whoever does says so with `emptied`.

The main process also remembers which sites a store's pages and frames asked for, until the store is emptied, and which hosts a tab arrived at, with the redirects on the way, for signing out of one site and for knowing which sites a sign-in went through. The window, the kernel and the log get neither. `dropAnswers` drops what a site still has to answer: a request can outlive the page that made it, and bring a cookie back.

| What a page can't have | How |
|---|---|
| An address on this computer or its own network, but the one the owner typed ([below](#pages-of-this-computer)) | Refused before anything is asked for, for the page and all its parts, WebSockets too; names are looked up and judged again by the proxy when it connects |
| Any permission or device but copying, a certificate, a site password's pop-up | Refused without a question |
| Copying by a page's own button | Text, formatted text and pictures, once for each click or Return of the owner's in that page, never in the one before it, within two seconds, while it is the open tab and nothing lies over it. Never for a frame. Reading what the owner copied, and formats a page makes up, are refused |
| A download, a PDF, another app, a dialog of its own, a background worker | Refused; the first three are said, once until the owner presses something in that page |
| Pages fetched or drawn ahead or packed by their site, floating video windows, and the windows that hand a site files or folders to read and write | Refused, or switched off in Chromium for these pages. A form's own "choose a file" works, as the owner picks the file |
| A window | It becomes a tab beside it, only within two seconds of the owner's click or Enter in that page or a frame of it, not in the page before it, and one for each. Without that it is held back, and the owner is asked. It can talk to the page that opened it only as said below |
| More than 30 tabs | The owner is told to close one |

**What a page can do with the clipboard.** Copying needs a secure page, as in Chromium. Formatted text lands as the page wrote it, scripts included, and an SVG picture may too; a PNG picture lands as its pixels. Studio says yes once for each press, but isn't told what is copied or when it lands. A page can also copy in ways Chromium decides on without asking Studio, and could before that. So a page can replace what the owner copied after they click or copy in it: several times, and also some time later, as long as it is open. It can't see what they copied elsewhere, unless they paste it there. The ways without Studio's yes were tried in another Chromium, not in Studio.

**A window that was held back** is said in one line above the page, with the site it leads to and "Open it" or "Not now". The line comes once until the owner presses something in the page, and only for a web address Studio may open. While it stands, the page can't put another window in its place, and "Open it" opens only the site the owner saw. It takes no press in its first half second, because it moves the page down under the owner's mouse. A new page takes the line away, and then nothing takes a click for half a second. A refusal takes the line's place, never the other way round. The line names the first address only: a site can pass the owner on, and the address row then shows where they are. A frame can ask too, and the line says "this page" all the same.

**A window that can talk to the page that opened it** (D290), as sign-in windows need. Only an ordinary tab has one, on both sides, and only for a window opened right after the owner's press. Studio takes the window Chromium made and gives it every limit of a tab (`limitsOf` in `owner-browser.ts`) before it asks for anything.

- **An empty one** isn't shown. It says "Opening…" until a page from the web is in it, and after four seconds that Studio doesn't show it. An address the page gives it without loading anything counts for nothing. It is one of the 30 tabs, and it closes when the page that opened it goes.
- **Neither page can swap the other.** The window can't send the page behind it elsewhere: the sandbox policy forbids it. The page can send its window somewhere until that has shown its first page, and after that only right after the owner's press in the page: Electron says which page moves another, and Studio refuses the rest.
- **The link ends** when the owner types an address in either tab, or moves one to those that stay signed in: the next page is a new one.
- **When it closes,** the tab that opened it comes forward. No page can bring its own tab forward, and a window from a page the owner has left opens behind the tab they went to.

**Who sent for a page.** Chromium tells a site whether the owner, the site's own page or another site sent for its page, and holds back `SameSite=Strict` cookies from other sites. `loadURL` always says the owner. So `load` uses it for typed addresses only. A page's own window is Chromium's, and anything else a page chose starts from an empty page that belongs to no site (`startsFor`). `e2e/own-tabs-windows.spec.ts` shows which cookies come along.

Two linked pages can still send each other messages and close each other, and two of the same site can read and change each other. No real sign-in was tried, only made-up pages that work the same way.

Wright's closed list, `robots.txt` and limits of size and time don't apply here: they are about software that reads.

**Where the page lies.** Above Studio's own drawing, inside its rectangle only, because the mouse and the keys have to reach it. While Studio draws something over that rectangle, the window says so (`coverOf` in `OwnPage.tsx`) and the page goes below, seen through its empty box. A dialog also takes the keyboard from it. A press on the page brings it back above messages, except one that says something failed; for anything else it stays below. Wright's page always stays below.

**Typing never lands in Studio by surprise.** When a page loses the keyboard without the owner's doing (it closed, failed, crashed, opened a tab, or a dialog came), keys are dropped until the owner pauses for 0.9 seconds or clicks in Studio; only Studio's own keys and those that hide, leave or quit still work, and one of Studio's ends the pause. After the page in sight closed itself, nothing takes a click for half a second, and not again within three seconds. Wright can't move the window to another screen while a page has the keyboard: it is offered in one line (D219).

**A page can't flood the window:** changes are told at most ten times a second, and only what changed. Pages are silent while Studio has no window; they end when Studio quits.

**Keys.** While the page has the keyboard, the keys that Studio itself needs go to Studio (the screens, the command palette, Pause all, new tab, address, close, reload), and the menu key with `[` or `]` goes back or forward in the page. The keys for quitting, hiding and minimising are taken before the page sees them, so no page can keep them. On Windows that is the one for minimising, and on Linux, where only unpackaged runs have these tabs, not the one for hiding: Electron hides an app only on the Mac. A key held down is one press, also when the question on quitting takes the keyboard meanwhile. On a keyboard without Latin letters it isn't tried whether Studio knows these keys and its own. The page gets all others.

**What is typed** (`typed.ts`). Something written like a place is an address, with `https://` before it. `localhost`, `127.0.0.1` and `[::1]` get `http://`, because a program there rarely has a certificate. A place on this computer or its network is never sent to a search engine, also where it is refused. Anything else goes to the search engine chosen in Settings, This Mac: DuckDuckGo unless the owner picks Google, Bing, Brave or Ecosia (`SEARCH_ENGINES`). The list is fixed, because whatever stands there gets every search.

### Pages of this computer

[D329](../decisions/D329.md), `electron/browser/local-pages.ts`. On, but off in the installed app on Windows (`mayOpenLocalPages`, [D331](../decisions/D331.md)). Off means that `owner-browser.ts` gets no `studiosPorts`, and all is as if this weren't there.

- **The yes** is `act({do: "open"})` with such an address, from Studio's window alone. `localStore` is called there and nowhere else. It makes the store for that origin, in memory, with a guard proxy whose `localVet` allows that host and port, connects to loopback without looking a name up, and judges everything else as for any page. Enter on an address that stands in the field counts only where it was allowed before, and an address on this computer that a page failed to reach is never put in the field.
- **Studio's own ports** come from `studiosPorts`: the kernel's from `KernelPlace.where()`, with `also` for the short-lived listener of a connector's sign-in (`kernel/src/host/own-ports.ts` writes it to `api.json`), and every guard proxy's from `guardPorts`. `allStudiosPorts` puts them together. They are read anew for each page and each connection. A kernel that isn't found, or doesn't say what else it listens on, means that nothing opens. The keeper on Windows passes on only the first port, so there nothing opens yet.
- **The page keeps to its origin** (`stays`). A link to the web opens an ordinary tab after the owner's press, else the owner is asked as for a window. Sent on before it has a page, the tab goes on as an ordinary one. Frames of other origins are refused in `onBeforeRequest`.
- **What works on it:** Select, Draw, Measure, the page's width, Find, and "Let Wright read this page". "Ask Wright" doesn't offer the address, because Wright's own page can't open it, and picked parts go without it. With the text goes the name `localhost`. It can't go in the corner.
- `end("own")`, so also "Sign out of everything", ends these tabs too, empties their stores and forgets each yes.

**Not built yet:** the camera and microphone question, downloads, PDFs, full screen, sign-in windows in tabs that stay signed in, and receipts or print views that a page writes into an empty window.

Tests: `owner-browser.test.ts`, `local-pages.test.ts`, `typed.test.ts`, `own-tabs.test.tsx`, and in the real app `e2e/own-tabs.spec.ts` and, with a real mouse and keyboard on GitHub's machines, `e2e/own-tabs-input.spec.ts`.

## Signed-in sites

They are the kept tabs above, with a lock: see [the wallet](wallet.md#the-signed-in-sites).
