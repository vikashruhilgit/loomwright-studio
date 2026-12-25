# A note to a working lane

Decision: [D213](../../../decisions/D213.md). The pictures are the built app against a fixture kernel, with invented data (`app/e2e/loomwright-lane-note.spec.ts`; `LANE_NOTE_SHOTS=<dir>` writes them).

| State | Light | Dark |
|---|---|---|
| Sent, waiting | ![Light](waiting-light.png) | ![Dark](waiting-dark.png) |
| Read, not reported back (narrow window) | ![Light](read-narrow-light.png) | ![Dark](read-narrow-dark.png) |
| Too late: the PR had merged | ![Light](too-late-light.png) | ![Dark](too-late-dark.png) |
| An older Loomwright | ![Light](older-loomwright-light.png) | ![Dark](older-loomwright-dark.png) |

The design the owner approved on 2026-12-24: [light](proposed-light.png), [dark](proposed-dark.png). One change since: the notes show above "Tell this lane", so they stay in view when it is folded.

Loomwright's side: vikashruhilgit/loomwright#1326, from the requirement `2026-12-24-210735-a-note-to-a-working-lane-is-read-before-the-lane-can-merge.md`.
