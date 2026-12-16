The menu-bar icon: the app icon's Möbius ribbon redrawn as a macOS template image, 18pt, black with alpha. macOS recolours it for a light or dark bar and for the open-menu highlight, so a state is told by shape and strength, never by colour. It is drawn in code by `app/electron/tray-glyph.ts` (no asset files); the preview here draws the same geometry as SVG.

| State | Glyph |
|---|---|
| idle | the ribbon at rest: six fine threads, a hairline edge |
| working | fourteen finer threads, each carrying a light shaped like a speed line: a round head tapering smoothly to a point, each at its own place along its thread |
| waiting on you | the ribbon at full strength, the count beside it as the tray's title |
| paused at cap / paused | the ribbon faded, two pause bars in its opening |
| killed | the ribbon faded, cut by a slash knocked out of it |

**Use:** only in the menu bar. Everywhere else in the app the kernel state is a StatusDot with its word. The tooltip carries the state word verbatim ("Loomwright Studio: waiting on you"), and the menu's first line repeats it with the count.

**Motion:** none. Every state is one still frame, set once when the state changes, so reduce motion needs no case of its own (D112: setting a moving glyph about 15 times a second froze the app on 2026-12-16). Nothing in the menu bar blinks, hops or bounces.

**Don't:** colour it (a template image cannot carry colour, and macOS ignores it); add a badge or a second mark; thicken the threads to make it bolder (they are fine lines on purpose, like the icon's); show a state the kernel has not reported.
