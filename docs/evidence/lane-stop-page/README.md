# The Lanes page around the owner's Stop (2026-12-25, D207)

Taken by `app/e2e/loomwright-lane-stop.spec.ts` (`LANE_STOP_SHOTS=<dir>`) from the built app against the fixture kernel, with invented data. Nothing here is the live run. The spec takes each state at 1180 and 900 wide, in light and dark; the wide light and narrow dark ones are kept here.

| State | Wide, light | Narrow, dark |
|---|---|---|
| Normal | [picture](1-normal-1180-light.png) | [picture](1-normal-900-dark.png) |
| Stop question | [picture](2-asking-1180-light.png) | [picture](2-asking-900-dark.png) |
| Stopping, after more than 10 s | [picture](3-stopping-1180-light.png) | [picture](3-stopping-900-dark.png) |
| Stopped by you | [picture](4-stopped-1180-light.png) | [picture](4-stopped-900-dark.png) |
| Stopped by you, run busy | [picture](5-checking-1180-light.png) | [picture](5-checking-900-dark.png) |
| Stalled by itself | [picture](6-stalled-1180-light.png) | [picture](6-stalled-900-dark.png) |
| Has a question | [picture](7-question-1180-light.png) | [picture](7-question-900-dark.png) |
| Did not stop | [picture](8-did-not-stop-1180-light.png) | [picture](8-did-not-stop-900-dark.png) |

Before: [the question](before-1180-2-asking.png) ([narrow](before-900-2-asking.png)), [the red error while the stop worked](before-1180-3-said.png), [then "stalled"](before-1180-4-after.png).
