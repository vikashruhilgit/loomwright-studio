Inputs are sunken, on `field` with `shadow-well`, and keep a `border` line along their bottom at rest (at least 3:1 in both themes, WCAG 1.4.11). The line darkens on hover, and on focus the whole edge is `accent`, with a ring. A multi-line field (a `textarea` inside `.field`) uses the same edge and grows to its text. Variants: text, search (leading icon, trailing kbd hint), select (trailing chevron), and the chat composer, which floats over the page on `surface-raised` with the Send button inside it.

**Use:** the `label` style above every field, in `ink-tertiary`; a `hint` line under it only when the field needs explaining. Error state: `danger` edge, the message in `danger` under the field, `aria-invalid` and `aria-describedby` wired.

**Provide:** `id`, label text, placeholder (a hint of the expected value, never the label repeated), value, and for the composer an `aria-label` since it has no visible label.

**Composer rules (D279):** `chat` size text; one line at rest with its tool (Talk) as an icon at the right; with the cursor or text in it, a row opens under the text with the tool left and Send right; `⏎` sends, `⇧⏎` inserts a newline; the field grows to six lines then scrolls and has no resize handle; while an answer is being written, Stop stands in Send's place and typing goes on.

**Don't:** use a placeholder as the only label; leave a resting field without its `border` line; use `field-control` outside a `.field` (it still draws an edge, but the guard test in `app/src/styles/affordances.test.ts` is the place to add a new text-entry class); make the error message an apology.

**Why the edge changed (2026-12-09):** the approved "sunken fill is the edge" look measured about 1.05:1 against `ground`, and the owner could not find where to type (the run reply box, which also lacked its `.field` wrapper, showed only a resize grip). The `border` edge replaces it everywhere: `.field`, the composer and the memory editor.

**From all around to along the bottom (2027-01-01, D343):** the line stays because of the above. The message box is the one place to type without it: it floats over the page (`surface-raised`, `shadow-2`).
