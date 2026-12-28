# Studio's browser

D230, steps 2 and 3: the browser itself, and the site rules it asks before it opens anything. It has no AI, no kernel link, no channel to the window and nothing for the owner to press. The code is in `app/electron/browser/`, and `main.ts` has two lines of it: make it, and stop it on quit.

**Nothing uses it yet.** No screen, crew member or kernel call can reach the browser until step 4.

## What it is

One page at a time, in a `WebContentsView` with its own saved profile. The page always sits in a window: a hidden one, or Studio's while it is shown. It is moved between them, never loaded again. When Studio's window closes, the page goes back to the hidden one and carries on. When Studio quits, it ends.

Later steps call `StudioBrowser` (`browser.ts`) from the main process:

| Call | What it does |
|---|---|
| `open(address)` | Opens an address in the one page. Answers its address, title and HTTP status |
| `read()` | The page's visible text, its links and its fields (what each is, never what is typed in it) |
| `scroll(step)` | `down`, `up`, `top` or `bottom` |
| `follow(linkId)` | Opens a link of the last `read` by its address. The page's own click code doesn't run |
| `show(window, bounds)`, `hide()` | Moves the live page into a window and back |
| `stop()` | Ends the page at once |
| `clearProfile()` | Ends the page and removes everything sites have stored |
| `onEvent(listener)`, `state()` | What happened, and whether a page is open and shown |

If the page changes while it is being read, `read` answers `page-changed` instead of mixing two pages.

Pressing anything other than a link is not offered. A refusal is `{ ok: false, reason, message }`; the reasons and their sentences are in `types.ts`.

## What it refuses

| Refused | How |
|---|---|
| Anything but http and https | By address, before a page exists, and again for every request a page makes (WebSockets included) |
| This Mac, its own network, and private or reserved addresses, Studio's kernel included | By what a name resolves to, at the moment of connecting; see below |
| A site the [site rules](#site-rules) don't allow | Before opening, on each redirect, and when a page moves itself. Not asked for what a page loads or embeds; `read` leaves embedded pages out |
| Every permission and device | The profile's handlers |
| Downloads, new windows, print and other dialogs, outside apps, background workers, PDFs, sound and video files | The profile's and the page's handlers, and a sandbox policy added to every page |
| Client certificates, and a site's name-and-password question | Answered with none |
| Studio's preload, Node, files | The page has no preload and no Node, and runs in Chromium's sandbox |

**Names and addresses.** Chromium looks names up by itself, so a check made first proves nothing about the connection made later. `guard-proxy.ts` closes that gap: while a page is open, its profile can only connect through a small proxy inside Studio. The proxy looks the name up, judges every answer, and connects to exactly the address it judged. It listens on this Mac only, with a new password for each page. https passes through it sealed.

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
- **Stricter than the standard** where that is in doubt. The standard lets a crawler in after any 4xx answer. Here only 404 and 410 mean "no rules": Stack Overflow, for one, sends its rules with status 418, and they forbid everything. A redirect from https to http, a sixth redirect, a compressed answer, a file broken off half way, and a file over the limit that didn't already forbid the address are all "not known".
- **The request** goes only to an address that `addresses.ts` judged, again after each redirect. It sends no cookie and gives up after 5 seconds in all.
- **Kept in memory only:** an hour for an answer, a minute for a failed read, 100 sites at most. One read at a time for a site.
- **The work is bounded too.** A file can be written to be slow to check, and the check runs in Studio's main process. After 5 million compared characters for one address the answer is "not known". At the worst that took 14 ms, and reading a file 22 ms, on the owner's Mac.
- **Its text is untrusted.** Nothing of it leaves `robots.ts`, not even in an error, and it can't undo the list or a "not known".

**What it doesn't catch.** A site whose terms nobody has read and whose `robots.txt` says nothing passes. So does one that says it in another way, such as Cloudflare's `Content-Signal` line or a tag in the page. Terms change after the day they were read. This is not legal advice, and "allowed" is not the site's permission.

## Limits

In `LIMITS` (`types.ts`): 30 seconds to load (once its text is there a page gets 5 seconds more, then what is still loading is stopped), 50 MB over the network for one page, 1 GB of memory for the page's processes (checked each second, so a page can pass it for a moment). Reaching one closes the page and says which. A page's data is counted from its main request, not from Chromium's word that the page has changed, which can come after much of it is in. The page before is cut off at that moment and can load nothing more until the new site begins to answer, so its bytes are not the new page's. That also holds when a page only asks for a download. What its scripts ask for in the moment between the answer and the change does count as the new page's. A page that stops answering is reported after 10 seconds and stays open until `stop()`.

## What is kept, and what never is

- The profile is `Partitions/studio-browser` in Studio's user data folder: cookies and what sites store themselves, such as sign-ins. There is no disk cache, so the pages that were read are not in it. `clearProfile()` empties it.
- Page content and addresses are never logged and never put in an error. They leave only as returned values, all untrusted (invariant 3). An event carries an address without its query, and no page text.

## Cost

Measured on 2026-12-27 on the owner's Mac, on local pages (Electron's own numbers):

- **Not used:** no window, process, timer or port.
- **One page:** a small page's process held 91 MB. With a long page (3,000 paragraphs) open, all of Studio's processes together held 151 MB more than before, with no measurable processor use while idle.
- **After Stop:** the page's process is gone, about 10 ms after `stop()` even when stuck in a loop. Studio's shared processes kept 12 MB.

Real pages will hold more; the design round saw 119 to 259 MB on four public ones.

## Tests

`e2e/studio-browser.spec.ts` runs the real app on throwaway local pages. As local addresses are refused, made-up `.test` names lead to the test's own server through `test-seam.ts`. A packaged app ignores that seam, whatever its environment says (`seam.test.ts`). The site rules are tested on their own with stand-ins, and once through the real app. No test reads a real site.

## Signed-in sites

They have a second browser, with a store in memory and a lock: see [the wallet](wallet.md#the-signed-in-sites).
