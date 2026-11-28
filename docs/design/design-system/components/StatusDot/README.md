A mark plus a word. It is the same mark in the sidebar, agent cards, session rows and badges, so the user learns it once. The menu bar is the one exception: it shows the MenubarGlyph, a template image that cannot carry colour. Four kernel states and two verified outcomes:

| State | Mark | Colour |
|---|---|---|
| idle | hollow ring | `idle` (= `ink-tertiary`) |
| working | two rings sliding through each other, swapping colours at each crossing | `working` (= `accent`) and `ink` |
| waiting on you | filled | `attention` |
| paused at cap | filled with a pause bar | `parked` |
| verified ok | filled | `ok` |
| failed / killed / denied | filled | `danger` |

Every mark sits in the same 16px slot, 6px from its word, so the words line up. The working mark fills the slot; every other state is an 8px dot centred in it. No mark changes the line's height: every mark's layout box is an 8px dot's 16×8 footprint, and the 16×16 working SVG is centred on its 16×8 slot (`.status-slot`) and overflows it by 4px above and below. A 16px-tall box there would lower the row's baseline and grow a 14px `caption` line to 18px.

**The working mark:** an inline SVG, 16×16 (`viewBox="0 0 16 16"`, `shape-rendering: geometricPrecision`), two unfilled circles at `cx=8 cy=8 r=4.4` with a 1.4 stroke. Ring B is drawn first (underneath), Ring A on top. One 2.4s cycle, infinite, with two animations per ring:

- **Slide** (`cubic-bezier(.65,0,.35,1)`): Ring A moves from −2px to +2px at 50% and back to −2px at 100%; Ring B does the opposite. They are exactly on top of each other at 25% and 75%.
- **Swap** (linear): Ring A is `working` from 0% to 20%, blends to `ink` by 30%, holds to 70%, blends back to `working` by 80% and holds to 100%. Ring B is the inverse.
- **Motion off** (`prefers-reduced-motion: reduce`): no animation. The rings are still and overlapped, Ring A left at −1.6px in `working` and Ring B right at +1.6px in `ink`, a shape no other state has.

The SVG (the `.status-dot[data-state="working"]` element) alone carries the animations: it animates two registered custom properties, `--status-ring-x` and `--status-ring-mix` (both `@property … inherits: true`, so the circles see the animated values), and the rings only read them. The cycle is written as a literal 2.4s; `duration-pulse` is not used here.

**Colour at the crossing:** the short blend is `color-mix(in srgb, var(--working) …, var(--ink))`, a mix of two `tokens.css` properties. That still counts as "colour only from tokens": no colour is written, only each token's share. Every `color-mix(` in `StatusDot.css` mixes only `var(--…)` operands, and its unit test checks it.

Not chosen for working, and not to drift back to: the breathing dot, radial fading ticks, a hoop with a hanging thread, typing dots, a smooth spinner, the sewing-hoop and drawing-hoop animations, a stitched ring with a solid ring, two stitched rings, two orbiting rings.

**Use:** always with the state word next to it (or an `aria-label` carrying it when space forbids). Add the meta that makes it actionable in `caption`: the count, the reset time, the verification time. The words are fixed: `idle`, `working`, `waiting on you`, `paused at cap`; never "thinking" or "busy".

**Honest status:** `ok` is set only from a kernel-verified fact and its meta names the verification time. A guess is `ink-tertiary` text with no dot.

**Don't:** animate anything but `working`; use `ok` for "probably fine"; use red for "waiting on you".
