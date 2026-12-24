# The loading system (D192)

Screenshots of the built app against the fixture kernel (made-up names). `Update Loomwright: … 404` is a route the fixture kernel does not answer.

| State | Light | Dark |
|---|---|---|
| Before: Studio starting. Budget says "No tokens used yet" and Crew "No specialists yet" before anything was read | [light](before-app-start-light.png) | [dark](before-app-start-dark.png) |
| After: Studio starting, Running light alone | [light](after-app-start-wide-light.png) | [dark](after-app-start-wide-dark.png) |
| Before: a section loading, still bars | [light](before-section-light.png) | [dark](before-section-dark.png) |
| After: the same, the twist passing | [light](after-slow-skeleton-wide-light.png) | [dark](after-slow-skeleton-wide-dark.png) |
| After: the same, 900px | [light](after-slow-skeleton-narrow-light.png) | [dark](after-slow-skeleton-narrow-dark.png) |
| After: the Runs tab's first read | [light](after-runs-first-load-wide-light.png) | [dark](after-runs-first-load-wide-dark.png) |
| Before: back on the Runs tab, its content gone while it is read again | [light](before-runs-return-light.png) | [dark](before-runs-return-dark.png) |
| After: back on the Runs tab, the earlier reading and its time | [light](after-runs-return-wide-light.png) | [dark](after-runs-return-wide-dark.png) |
| After: the same, 900px | [light](after-runs-return-narrow-light.png) | [dark](after-runs-return-narrow-dark.png) |
| After: 15 seconds in, at rest, with a way out | [light](after-slow-way-out-wide-light.png) | [dark](after-slow-way-out-wide-dark.png) |
| After: a failed read, 900px | [light](after-failed-narrow-light.png) | [dark](after-failed-narrow-dark.png) |
| After: the overview's Running now row while its lanes are read: a small loader in the Lanes link's place | [light](after-lanes-link-reading-light.png) | [dark](after-lanes-link-reading-dark.png) |
| After: the same row when the lanes can't be read | [light](after-lanes-link-failed-light.png) | [dark](after-lanes-link-failed-dark.png) |
| After: the page the Lanes link opens when no lane is working | [light](after-lanes-none-working-light.png) | [dark](after-lanes-none-working-dark.png) |
| After: reduced motion | [light](after-reduced-motion-wide-light.png) | [dark](after-reduced-motion-wide-dark.png) |

`app/e2e/loading-system.spec.ts` takes the "after" states, each at 1280px and 900px: `LOADING_SHOTS=<dir> npx playwright test e2e/loading-system.spec.ts`.

## What a loader costs

Measured 2026-12-24 in packaged builds of `main` and of this branch, from the processes' own CPU counters (`app.getAppMetrics()`), 7 seconds each, window on show on a 120 Hz display, with the crew avatars' animation off. The Mac was busy (load about 30 on 12 CPUs), so take them as good to about 1 point. Percent of one core. The builds took a fixture token and had their own app id; nothing else differed.

| State | Before: page + GPU | After: page + GPU |
|---|---|---|
| At rest | 0.0 + 0.1 | 0.0 + 0.1 |
| Small loader, moving | 2.8 + 4.8 (the old spinner, for as long as it shows) | 1.7 + 2.6 (15 s at most in a button) |
| Skeleton page, moving | 0.1 + 0.3 (it never moved) | 2.5 + 3.5 (one pass of 3 s) |
| Skeleton page, after its pass | 0.1 + 0.3 | 0.3 + 0.7 |
| Large loader, moving | none | 1.5 + 2.3 (16 s at most) |
| Another app in front, or window hidden | 0.1 + 0.3 | 0.2 + 0.5 |

- **At rest a loader costs about nothing. While it moves, the page process stays under 3% of a core, and page and GPU together take 4 to 6%.** The GPU half is the display redrawing at 120 Hz for any moving element: halving the steps changed it by less than half a point. Showing a loader for a shorter time is what saves, so each one rests.
- The first version cost 3.3% in the page alone, because Chromium cannot move an `<svg>` on the compositor and woke the page about 100 times a second. The moving element is now always an HTML one, and a test holds that.
- The crew avatars, which this does not change, take about 9% of a core (4.5 + 4.8) for as long as the window shows.

**The limit the tests hold** is on the causes, since a CPU reading on a shared CI machine is noise: at most four bars and one line move on a page, only HTML elements move, every loader's animations end, and none runs under reduced motion, behind another window or on an overloaded Mac (`Loader.test.tsx`, `loading-system.spec.ts`).
