# Lanes page: completed lanes fold to one line; a running lane's note

Seen by the owner on 2026-12-10 during parallel `/automate` wave 2, on the installed app. Built in a session, not through `/automate`.

## 1. Completed lanes fold to one line

On the Lanes page, wave 1's finished lanes (L1 to L3) each took a full-height block above wave 2's live lanes.

Now a completed lane shows as one line by default: the lane, its state, Loomwright's word, the item, and the PR link with the PR's state. "Completed" means any of these, with no question pending:

- `done` (Loomwright's `removed`);
- `abandoned`;
- not working, and its PR or Loomwright's state reads `merged`.

The lane name is a disclosure button (`loomwright-disclose` with the shared `Chevron`, as on the Automate runs and Backlog tabs). Clicking it opens the full block, and clicking again folds it. Running, resuming, waiting, parked and questioned lanes always show in full. A lane that finishes while the page is open folds on the next read.

- `LanesTab.tsx`: `laneCompleted`, and `LaneBlock`'s one-line form.
- `loomwright.css`: four small rules. Every value is a token.
- Tests: `LanesTab.test.tsx` has three new tests (which lanes fold, the line's contents, open and fold again, the PR link still opens through `openExternal`, and the predicate's cases). Removing the "questioned lanes never fold" guard fails two of them. The full app suite passes: 141 files, 3971 tests.
- E2E: `app/e2e/loomwright-lanes.spec.ts` runs the built app against the fixture kernel and writes the screenshots below (`LANES_SHOTS=<dir>`).

| | Light | Dark |
|---|---|---|
| Folded | `lanes-collapse-completed/lanes-collapsed-light.png` | `lanes-collapse-completed/lanes-collapsed-dark.png` |
| L1 opened | `lanes-collapse-completed/lanes-one-opened-light.png` | `lanes-collapse-completed/lanes-one-opened-dark.png` |

The three 404 lines at the top of each shot come from the fixture kernel. It doesn't answer the plugin-update, manager and ready-check reads, which this page doesn't need.

## 2. "Tell this lane" on a running lane: `main` is already right

The owner saw this under L5 (running): "Can't be sent: Loomwright has no way to pass a message to a lane…". That string isn't on `main`. The installed app predates #411.

On `main`, a running or resuming lane gets `tell: "working"` (`kernel/src/loomwright/lane-note.ts`, `laneTellState`). The box is disabled, and its status reads "The lane is working; it can be told once it parks." The kernel also refuses a send, with `lane_working`.

The task suggested "Queued. Delivered when this lane next resumes." That wording would be false. The installed Loomwright 18.13.1 `scripts/automate-lanes.sh` usage, launch contract step 3b, says:

> under the launch lock, before the gate, no live session (else lane_running) … Each prints `lane-launch: NOTE_UNDELIVERED — <lane> — <reason> — …` first and exits 5, no process.

Loomwright queues a note only for a lane with no live session, and resumes that lane at once. For a running lane it refuses the note and queues nothing. So `main`'s wording is the honest one, and this PR doesn't change it. The e2e asserts that line on the running lane (L5 in the shots).
