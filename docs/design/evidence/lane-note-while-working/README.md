# A note to a working lane: proposed design

A mockup, not built. The owner agreed on 2026-12-24 to file the Loomwright requirement first; Studio's side is built once Loomwright ships it.

Requirement, in the Loomwright checkout's `.supervisor/requirements/`: `2026-12-24-210735-a-note-to-a-working-lane-is-read-before-the-lane-can-merge.md`

![Light](proposed-light.png)
![Dark](proposed-dark.png)

- **Why Loomwright first (19.1.0):** it refuses a note to a working lane, a lane looks for notes only when resumed, and the merge gate never checks for one. Studio can't hold a lane's merge (invariant 4).
- **Loomwright** keeps the note, hands it to the lane at its next step, holds the lane's own merge until the lane has had a step to act on it, and reports each note's state.
- **Studio** sends the note with its own id (D116) and shows the state Loomwright reports (the pattern of D190). It keeps no second queue.
- **States:** waiting; read, with the time; not sent because the PR had already merged, with the text kept.
- **Older Loomwright:** Send stays off, and the card says the PR may merge first on a project that merges by itself.
- **Limits:** the lane is never interrupted, so a long step delays the reading. "Read" means the lane was handed the note, not that it did what was asked. A merge made by hand on GitHub is not held.
