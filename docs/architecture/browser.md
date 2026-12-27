# Studio's browser

D230, step 2: the browser itself. It has no AI, no kernel link, no channel to the window and nothing for the owner to press. The code is in `app/electron/browser/`, and `main.ts` has two lines of it: make it, and stop it on quit.

**No site opens yet.** The site check in `index.ts` (`SITE_CHECK`) refuses every site until step 3's rules replace it.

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
| A site the site check doesn't allow | Before opening, on each redirect, and when a page moves itself. Not asked for what a page loads or embeds; `read` leaves embedded pages out |
| Every permission and device | The profile's handlers |
| Downloads, new windows, print and other dialogs, outside apps, background workers, PDFs, sound and video files | The profile's and the page's handlers, and a sandbox policy added to every page |
| Client certificates, and a site's name-and-password question | Answered with none |
| Studio's preload, Node, files | The page has no preload and no Node, and runs in Chromium's sandbox |

**Names and addresses.** Chromium looks names up by itself, so a check made first proves nothing about the connection made later. `guard-proxy.ts` closes that gap: while a page is open, its profile can only connect through a small proxy inside Studio. The proxy looks the name up, judges every answer, and connects to exactly the address it judged. It listens on this Mac only, with a new password for each page. https passes through it sealed.

Two consequences: the browser doesn't use a proxy set in macOS, and a site that is only reachable over a VPN's private addresses doesn't open.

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

`e2e/studio-browser.spec.ts` runs the real app on throwaway local pages. As local addresses are refused, made-up `.test` names lead to the test's own server through `test-seam.ts`. A packaged app ignores that seam, whatever its environment says (`seam.test.ts`).
