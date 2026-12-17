# Incident replay tests

A live incident becomes a test in three steps. The kernel's real handlers run on the incident's own rows, rewound to one
moment, and the test asserts what today's kernel does there. These tests run in CI. They need no live database, no
Loomwright install, no process and no model.

| Piece | What it is |
|---|---|
| `extract-incident.mjs` | Reads a backup copy of `studio.db` and a spec, and writes one scrubbed fixture |
| `harness.ts` | `loadIncident`, plus `momentOf`, which builds a fresh migrated store at one moment of the fixture |
| `../fixtures/incidents/<name>/` | `spec.json` (how the fixture was cut) and `fixture.json` (the rows and file excerpts) |
| `../incident-*.replay.test.ts` | One file per incident |
| `../incident-fixtures-scrubbed.test.ts` | Checks that every fixture is free of paths, e-mails and tokens, and that it loads |

## 1. Extract

Production is read-only. Never open the live database or write under `~/.loomwright-studio` or `~/studio-work`.

```bash
sqlite3 -readonly ~/.loomwright-studio/studio.db ".backup /tmp/incident/studio.db"
```

```bash
cd kernel && node test/replay/extract-incident.mjs /tmp/incident/studio.db test/fixtures/incidents/<name>/spec.json test/fixtures/incidents/<name>/fixture.json
```

The extractor refuses a path under the live data dir and opens the copy read-only. It reads the run's checkout and the
kernel's `run-steps/` folders, but never writes to them. It writes `<out>` and nothing else.

The spec (copy one from a sibling folder):

| Field | Meaning |
|---|---|
| `incident`, `about` | The fixture's name and one paragraph on what happened |
| `run` | The parent run id. The fixture holds its `lane_runs` row, its workspace and that workspace's action modes |
| `window` (`from_id`, `to_id`) | The event ids the incident spans. `window_kinds` are kept only inside it |
| `history_from_id` | Where `history_kinds` start. Set it before the oldest wait, step or card still open in the window, because the wait and step ledgers are replayed from their starts |
| `history_kinds`, `window_kinds` | The event kinds to keep. Only rows of the run are kept: its id, its lane run, its steps, its cards, its sessions and its queue rows |
| `step_files` | Kernel step ids. Each one's `exit` (with when it was written) and the last 16 KiB of its `output.log` are kept |
| `session_output` | `{session, from_seq, to_seq}` ranges to keep |
| `run_file_head_lines` | How many lines of the run file to keep. Its `## Status:` line is what the wake reads |

Rows are kept for the run's sessions, queue rows, work steps and cards. The account and SDK fields of the sessions are
dropped.

The scrub works on every string. In JSON columns it scrubs each value and leaves the structure intact:

| Found | Becomes |
|---|---|
| The checkout path | `{{CHECKOUT}}` |
| The data dir | `{{DATA}}` |
| The home folder | `{{HOME}}` |
| A per-user temp folder | `/var/folders/xx/yy` |
| An e-mail address | `owner@example.invalid` |
| A GitHub, Anthropic or Slack token, or a bearer token | `{{TOKEN}}` |
| The login name, as a whole word | `owner` |

Read the fixture before you commit it. `incident-fixtures-scrubbed.test.ts` fails on any leak it knows the shape of.

## 2. Replay a moment

```ts
const fx = loadIncident("<name>");
const m = momentOf(fx, { cut: 129279, now: "2026-12-16T13:15:28.181Z", coordinator: 692 });
const out = await checkRunSteps(m.store, { now: () => new Date(m.now), getSession, killSwitchEngaged: () => false, procs });
```

`cut` is the first event id the kernel had not yet recorded: usually the live handler's own first output, such as its
`event_enqueued`. `momentOf` rewinds to that moment. The kernel then sees these rows as they stood:

| Rows | At the moment |
|---|---|
| Later events | Gone |
| A session started later | Gone |
| A session that ended later | Shows the status of its last `session_status` |
| A card decided later | Pending |
| A queue row done later | Pending |
| A work step updated later | `started` |
| An exit file written after `now` | Absent |

`coordinator` is the run's linked coordinator at that moment. `drop` removes rows that the live, pre-fix kernel wrote
before the cut and that today's kernel would not have written (for example, a card raised by the old rule). Name each
dropped row and give the reason in the test.

Placeholders become temp paths. `m.place(text)` does the same to a string taken from the fixture. `liveGroupAt(fx, now)`
answers whether a step's process group was alive at `now` by the live record. `liveEvent` and `liveEvents` read what the
live kernel recorded, including what it recorded after the cut. `m.recorded(kind)` reads what this replay recorded.

## 3. Assert, and prove it bites

Each test does two things:

- It pins what the live kernel did. This is read from the fixture, so the record and the claim can't drift apart.
- It asserts what today's handlers do at the same moment.

Where a fix has merged, check the test against the code before the fix:

1. Check out the fix's parent commit in a scratch worktree.
2. Copy in `test/replay/`, the fixture and the test.
3. Run the test there and confirm it fails on the incident's assertion, not on setup.

Import functions that the fix added through a namespace (`import * as runSteps`). Before the fix, the test then fails
on an assertion, not on the import. Record the result in the PR.
