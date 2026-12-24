Loaders are the logo's ribbon. Which one shows says what is loading:

| What is loading | Loader | Component |
|---|---|---|
| Studio itself is starting, or a whole screen | **Running light**, 96px, words under it | `LargeLoader` |
| A section of a screen | **Travelling twist** passing along a skeleton's bars | `Loading` round `Bar`s (`SkeletonLines` for rows, cards or text) |
| One line or one row | **Travelling twist**, 14px, beside the words | `LoadingLine` |
| A link or a value inside a row | **Travelling twist**, 14px, alone at the right end of the room the link will take | `LoadingSpot` round what will land there |
| One action | **Travelling twist**, 14px, in the button's icon slot | `Button loading` |

**Never both in one area.** A whole-screen loader stands in for the skeletons; it never sits above them.

**When it shows:** nothing for the first 0.2 seconds, so a quick read never flashes; then a fade on `duration-base`. The room is kept from the start, and the words of a long wait are laid over the skeleton, so nothing jumps. A refresh never shows a loader over content: the old content stays and says it is the earlier reading.

**A long wait:** at 5 seconds, what is being read and for how long. At 15 seconds, Try again (where the read can be started again) and Stop waiting. A read that fails gives way to the screen's own error, and "none yet" appears only after a read came back empty.

**Weight on the Mac.** What costs is redraws a second, not how many bars move.

- Only `transform` moves, only on HTML elements (Chromium can't move an `<svg>` on the compositor), in steps of at most 20 a second, in CSS. No script drives a frame.
- Four bars of one skeleton move, once, for about 3 seconds. Of all the skeletons on a page one moves, and of all the lines one.
- Every loader rests: the small one after 15 seconds in a button and 4.5 seconds beside words, the large one after 16. The words go on.
- Nothing moves out of sight (`content-visibility`), or while the window is hidden or another app is in front (`data-loaders="paused"`).
- On an overloaded Mac every loader is its still picture (`data-loaders="still"`): load of 3 per CPU or critical memory pressure, Loomwright's own line, from the reading the Dock already makes.
- The large loader reads one theme's strip (about 160 KB) and only while it is on show.

**Running light's source:** `app/scripts/loader-frames.py` renders it with the Dock icon's own script. Its light runs clockwise, as the icon's streaks lead, at the menu bar glyph's pace of about 6 seconds a turn. The glyph itself is a still picture in the app (D112).

**Reduced motion:** every loader is still and the words appear at once.

**Screen readers:** one `role="status"` beside the busy region says what is being read, once, and speaks again only at 5 and 15 seconds. The drawings and the counter are never read out.

**Don't:** use Running light for part of a screen; use a loader for a session at work (that is StatusDot's `working`); show an empty state before a read has answered; add a spinner.
