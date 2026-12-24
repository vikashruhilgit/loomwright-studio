# Going back (D191)

The owner's own path: Loomwright, Lanes, lane L31, then its card in Approvals. Every picture is the built app's window on
a fixture kernel with made-up data (`app/e2e/back-navigation-fixture.ts`): a run of 14 lanes, two of them waiting on a card.

| State | Before | After |
|---|---|---|
| The card, opened from lane L31 | [light](before-approval-light.png) · [dark](before-approval-dark.png) | [light](after-approval-wide-light.png) · [dark](after-approval-wide-dark.png) |
| The same at 900px | | [light](after-approval-narrow-light.png) · [dark](after-approval-narrow-dark.png) |
| The lane list, scrolled to L31 | [as left](before-lane.png); no way back to it | [after Back](after-back-on-lane.png): the same scroll |

Before: no control named Back anywhere on the card, `⌘[` did nothing, and the list's 1,165px of scroll was lost.

To take the "after" set again, from `app/`:

```bash
npm run build && STUDIO_EVIDENCE=1 npx playwright test e2e/back-navigation.spec.ts --workers=1 --timeout=120000
```
