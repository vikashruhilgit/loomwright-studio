# Memory screen evidence (phase 7 items 06 and 26)

These are screenshots of the built app's Memory screen in each of the eight states the GUI v2 mockup shows for it (`docs/design/mockups/gui-v2.html`), each in light and dark mode (16 files). Each one was taken by `app/e2e/memory.spec.ts` against the fixture kernel, with the canned data in `app/e2e/fixtures/memory.ts`. Every name and line of text in them is a fixture value (agents `wright`, `ada` and `mason`, a lessons file that says "PR #3"), so none of it is real data. Phase 7 item 26 added the avatars and icons: the spec answers `GET /agents` with a roster of those three (Wright's whale, Ada the turtle, Mason the octopus), which is also why the sidebar's Crew section lists Mason and Ada in every state. The data folder in `memory-populated` and `memory-file` is `~/.loomwright-studio` (the spec answers `GET /settings` with a `data_dir` under the machine's home folder, so the root and a file's Path read `~/…` and no user name is published); every other view shows the fixture's canned `/fixture/studio-data`, which is outside home and reads in full. The count line ("14 files") is in the title bar beside "Memory", not in a band of the screen's own. Times are relative to the moment of capture ("today 23:14"), so they differ from the mockup's fixed clock.

To regenerate the screenshots (macOS):

```sh
cd app && npm run build && MEMORY_EVIDENCE=1 npx playwright test e2e/memory.spec.ts --workers=1
```

`MEMORY_EVIDENCE=1 npm run e2e` writes the same files, and also rewrites other screens' tracked screenshots, whose pixels change a little on every run; use the command above to regenerate these alone.

Without `MEMORY_EVIDENCE=1` the spec writes its screenshots to Playwright's per-test output directory, so CI never changes these files, and one of its tests fails if any file in this directory is newer than the run's start. Another test fails unless this README links exactly the 16 files below and the folder holds nothing else. The spec checks behaviour and never compares pixels, because fonts differ between macOS and the Ubuntu CI run. All 16 files were regenerated on macOS on 2026-11-02 (item 26; the first set was 2026-11-01). The pixels of the states item 26 did not change differ only by the roster in the sidebar and the usual font rendering. Item 29 (the shared Back crumb) then changed the editor's and the conflict view's crumb, so `memory-edit-light.png`, `memory-edit-dark.png`, `memory-conflict-light.png` and `memory-conflict-dark.png` were taken again for it on macOS on 2026-11-02; the other twelve are item 26's. PR #508 (every text field shows its edge at rest) moved the editor from `surface-sunken` to `surface` with a `border` edge, so those same four were taken again on macOS on 2026-12-17.

## Screenshots

The "Mockup view" column names the view of `docs/design/mockups/gui-v2.html` each screenshot matches (`#view=<name>`), and "How it was produced" says how the spec put the screen in that state.

| Screenshot (light / dark) | Mockup view | How it was produced, and what it shows |
|---|---|---|
| [light](memory-empty-light.png) / [dark](memory-empty-dark.png) | `memory-empty` | The fixture kernel answers `GET /memory` with no file. "Nothing remembered yet." with the mockup's note (plain markdown under the memory root, Wright creates its own on first talk, nothing hidden in a database) and the one action, Ask Wright. |
| [light](memory-loading-light.png) / [dark](memory-loading-dark.png) | `memory-loading` | The fixture holds the tree read open (`holdTree`). Skeleton rows in the tree and the pane, `aria-busy`, and a status line "Loading memory" for a screen reader. |
| [light](memory-populated-light.png) / [dark](memory-populated-dark.png) | `memory-populated` | The tree answered. The count line "14 files" in the title bar. The memory root above the tree (`<data_dir>/memory/` from `GET /settings`, read `~/.loomwright-studio/memory/` because it is under home), each folder (`wright/`, `ada/`, `mason/`, `shared/`) with its avatar (the shared icon for `shared/`) and its files, each starting with the file icon, and sizes, and the overview "Pick a file" with a row per folder, each with the same avatar or the shared icon. |
| [light](memory-file-light.png) / [dark](memory-file-dark.png) | `memory-file` | `mason/lessons.md` opened from the tree, with the tree's avatars and file icons beside it. Its path (`~/.loomwright-studio/memory/mason/lessons.md`), size, modified time, version (the content hash's first 8 characters), Edit, and its text in a focusable `<pre>`, with the note that agents write lessons during sessions. |
| [light](memory-edit-light.png) / [dark](memory-edit-dark.png) | `memory-edit` | Edit on that file with one line typed. The textarea, "opened at version ...", and the "Changes" inspector with a diff of the edit against the text as opened, Cancel and Save (enabled, because the text differs). |
| [light](memory-conflict-light.png) / [dark](memory-conflict-dark.png) | `memory-conflict` | The fixture changes the file as an agent would (no event) after the file was opened, and Save is pressed: the kernel answers `409 changed_since_read`. The attention band, both versions beside each other ("On disk now", "Your edit"), the diff from disk to the edit, and Discard my edit, Copy my version and Edit on top of the current version. |
| [light](memory-error-light.png) / [dark](memory-error-dark.png) | `memory-error` | The fixture answers `GET /memory` with `500 store_unreadable`. The route-failure card: "Couldn't load memory", the detail `GET /memory · 500 · store_unreadable`, and Try again. No kernel band above it: the kernel answered. |
| [light](memory-unreachable-light.png) / [dark](memory-unreachable-dark.png) | `memory-unreachable` | The fixture kernel was stopped (`stop()`) while the tree was showing: the shell's one "Couldn't reach the kernel" band (no request text anywhere), the title-bar line "14 files · last known", every file kept as last read and marked off (a click opens nothing). Restarting it (`restart()`) clears the band and the mark and reads the tree again. |

## Contrast check (AC12)

The screen takes every colour from the design tokens. `app/src/screens/memory/contrast.test.ts` lists each rule of `memory.css` that sets a text colour with the ground it sits on, and checks three things: the rule really declares that token, every rule that sets a colour is listed, and the pair is at least 4.5:1 in both themes (non-text parts 3:1), computed from `app/src/styles/tokens.css`. It also fails on a hex colour, a colour function, a named colour or a token that does not exist in the stylesheet, and `app/e2e/memory.spec.ts` repeats the no-hex check. The ratios on 2026-10-30 (item 26 adds the `.memory-mark` slot, `ink-tertiary` on `ground` on a folder header and on `surface` on an overview row, which are the two `ink-tertiary` pairs below):

| Pair (text on background) | Light | Dark |
|---|---|---|
| `ink` on `ground` (titles, facts, the screen's text) | 15.89 | 15.31 |
| `ink` on `surface` (a file's text, the editor, the overview rows, the inspector) | 17.29 | 14.08 |
| `ink` on `surface-sunken` (the failure detail) | 14.95 | 16.00 |
| `ink-secondary` on `ground` (a file's name, the overview's paragraph) | 5.91 | 7.26 |
| `ink-secondary` on `surface` (the failure card's note) | 6.43 | 6.68 |
| `ink-secondary` on `surface-sunken` (the neutral badges) | 5.56 | 7.59 |
| `ink-tertiary` on `ground` (the root, captions, section labels) | 5.14 | 5.40 |
| `ink-tertiary` on `surface` (captions in the overview box and the inspector) | 5.59 | 4.97 |
| `accent` on `accent-soft` (the open file in the tree) | 5.43 | 5.22 |
| `danger` on `danger-soft` (a refusal under a save) | 5.09 | 6.04 |
| `danger` on `surface` (the failure card's heading) | 5.95 | 6.52 |
| `attention` on `attention-soft` (the conflict band, the "not saved" badge) | 5.04 | 7.11 |
| `on-accent` on `accent` (the primary button's label) | 6.48 | 7.02 |
| `focus` on `ground` (non-text, 3:1: the focus ring) | 5.95 | 6.90 |
| `accent` on `surface` (non-text, 3:1: the border of the disk's text in the conflict) | 6.48 | 6.34 |

Every status carries text as well as colour (the "not saved" badge, the band's words, "last known" in the subtitle). The tree is a `nav` labelled "Memory files" and each file button is named "`<path>`, `<size>`, modified `<time>`"; the textarea is labelled "Contents of `<path>`", each `<pre>` has a label, the conflict band is `role="alert"`, and saves and refusals are announced through a polite live region (a save's toast has its own polite announcer). The e2e checks these with `getByRole`.

## What the spec checks

| Area | Check |
|---|---|
| Tree and paths (AC6, AC5) | Every agent's files and the shared files under their folder with sizes, in the order the route sends them; the root under the tree, read `~/…` for a data folder under home and in full for one outside it; "Pick a file"; a file's path (same rule), size, modified time, version and text in a focusable `<pre>`; the empty state. The count line is the title bar's (`titlebar-subtitle`) and the screen draws no bar of its own. |
| Edit and save (AC7) | Edit then Cancel with nothing typed writes nothing and puts focus back on Edit; the textarea and the Changes inspector; Save is off until the text differs; Save sends the hash the file was opened at as `base_hash`; the file view shows the new version, a toast "Saved memory/`<path>`. Version `<hash8>`." and the new size; Cancel discards. |
| Conflict (AC8) | An agent's write after the file was opened: the band, both versions, the diff, nothing overwritten on disk; the crumb "‹ Edit / <path>" (the shared crumb, item 29) keeps the draft; Edit on top of the current version carries over the owner's added lines on the disk's version and saves against its hash; Discard shows the disk text; Copy my version. A `400`, the `404` and the `413` keep the draft and name the code; a save nobody answers keeps it too. |
| Unreachable (AC9, AC2) | The fixture kernel is stopped: exactly one band shows (the shell's), the rows stay in the same order, the title-bar line says "14 files · last known", every file button and Edit are off, no request text (`GET /memory`, `no answer`, a connection code) shows anywhere, and the screen never falls back to the empty state or the error card. Restarting the kernel clears the band and the mark and reads the tree again. Leaving Memory and coming back while the kernel is stopped draws the last-known tree at once. The editor and the conflict view keep the draft with Save and the conflict's actions off. |
| Keyboard (AC10) | J, K and the arrows move between files; Enter opens one; Esc returns to the tree with focus on that file; Tab reaches Edit, the textarea, Cancel and Save, and every conflict action; Esc from a changed editor keeps its text. |
| Live (AC11) | A `memory_updated` and a `session_status` event update the tree with no reload and no skeleton; the boxes of the rows and folder headers already shown are identical before and after. A file view not being edited reads its file again; an editor's draft is never replaced, and its save is still checked against the version it was opened at. |
| Avatars, icons and long names (item 26) | Every agent folder in the tree and in "Pick a file" wears the avatar of the roster entry whose `id` is the folder (Wright's whale, the crew hue and creature from the roster), Shared wears the shared icon, and every file row starts with the file icon; the marks are decorative (`aria-hidden`) and no file button's name changes. A long folder (`phase4-exit-mvg8wle4cf8f26`, added through the fixture's `addFile`) keeps a one-line header: its name clips with an ellipsis and the caption gives way first, the header's height and the gap to its first file row equal a short header's (`boundingBox()`), and the full name is in the header's `title`, the group's `aria-label` and the DOM. `FolderMark.test.tsx` covers the roster lookup, the fish/slate fallback (no entry, or a roster that has not answered) and the shared icon. |
| Names (AC12) | Accessible names, labels, the alert, the polite region, file text shown as text and never as an element, and the no-hex check. |

## Departures from the mockup

- **The "See who wrote it in the audit log" link in the conflict view is not built.** The kernel records no event for an agent's own memory write (`docs/DESIGN.md`, open point 3), so the audit log has nothing to show for it. Whether to track agent writes is the owner's decision and is not taken here. The brief's approval point for this omission is the PR review.
- **The tree also refetches on `session_status`.** For the same reason: a session ending is when agents write their lessons, and the feed carries no event for the write itself.
- **The conflict's actions sit above the two versions**, not below the diff, so they are on screen when the conflict opens.
- **Each folder's name is the folder, capitalised** ("Mason"), not the roster's display name. The tree is from `GET /memory`, which carries the folder only; the avatar beside it comes from the live store's `agents` roster, matched on the folder id, and a folder with no roster entry (or a roster that has not answered) wears the avatar's own fish in slate.
- **The avatar's tooltip says "<Name> · idle".** `Avatar` always carries a state word, and Memory knows no state, so it passes the neutral `idle` (as Chat and Integrations do). Changing `Avatar` is outside this item, so the hover tooltip stays; the slot is `aria-hidden`, so a screen reader hears only the folder's name.
- **The file view's header has no avatar.** The mockup's `memoryFile` header (`dhead`) may draw one, but item 26's scope names only the tree's headers and file rows and "Pick a file"'s rows, so the file view is left as it was.
- **A long folder name ends in an ellipsis** inside its fixed-height header, with the full name on hover (`title`), where the mockup has no long name to show.
- **Sizes and modified times come from the tree's row**; the conflict view shows only versions for "On disk now", because the `409` carries no time.
- **Line breaks.** A `<textarea>` holds `\n`, so a file that used `\r\n` is shown with `\n`, is not "changed" by opening it, and a save writes `\r\n` back.
- **Row text clips.** File rows and folder headers have fixed heights so a refetch moves nothing; a long name ends in an ellipsis.

## Limits

- **The ⌘K palette and ⌘9 are not reachable in the built app.** The shell does not mount the command palette or bind the screen shortcuts (as for every phase 7 screen). The screen registers `Open memory/<path>` (one per file, id `memory.open:<path>`) and, while a file view is open, `Edit memory/<path>` (`memory.edit`), under owner `memory`, and unregisters them on unmount; that is pinned in `app/src/screens/memory/MemoryScreen.test.tsx` (jsdom), not driven in Electron.
- **The draft lives in the screen.** Leaving Memory for another screen unmounts it and drops an unsaved draft; a refetch, a feed event or an outage never does.
- **The save's hash check is not atomic against another process.** It is the kernel's check (`docs/architecture/brain.md`, "Honest limits"): a session writing the file directly can land between the kernel's read and its rename.
- **The fixture's routes are the shared interface, not the kernel's.** The real routes (`kernel/src/gui/memory.ts`) are covered by `kernel/test/gui-memory.test.ts`. The "no answer" case is a kernel that drops the connection with the save open, because the main process only reports a timeout after 10 seconds.
- All screenshots come from one machine (macOS). The Ubuntu CI run executes the same assertions but does not write these files.
