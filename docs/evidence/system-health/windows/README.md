# System health on Windows

The page as the owner approved it on 2026-12-28: "This PC" on top, "Studio's Linux" below. The figures are made up: a PC with 16 GB and a Linux with 8 GB. No Windows program sends the PC's figures yet.

Drawn from the page itself with a stand-in kernel, in a browser on a Mac told that it is Windows. So the letters are the Mac's, not Windows' own.

| Files `system-health-windows-…` | What it shows |
|---|---|
| `light`, `dark` | Both sets of figures, at a width of 1240. |
| `narrow-light`, `narrow-dark` | A window 800 wide: the same parts in the same order, stacked. |
| `narrowest-light` | 540 wide: one card on a line. |
| `not-known-light`, `not-known-dark` | Windows has sent nothing: "Not known", with no number, no needle and no zero. |
| `old-light` | The last good reading, 4 minutes old. |
| `failed-light` | A read that failed, with the actual error opened (D240). |
| `contrast-dark`, `contrast-light`, `contrast-old` | A Windows contrast theme. The CPU dial's limits still differ in width. |

**The Mac's page did not change.** The same script drew it from this branch and from `main` in 18 states (now, old and failed; light and dark; 1240, 800 and 540 wide), with the clock held still. All 18 pictures are the same, byte for byte.
