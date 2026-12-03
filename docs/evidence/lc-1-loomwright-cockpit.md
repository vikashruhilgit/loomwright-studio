# lc-1: Studio reads the Loomwright cockpit contract and has its seams (Validation 2)

Story: `2026-12-03-170000-lc-1-studio-reads-the-loomwright-cockpit-contract-and-has-its-seams`, acceptance criterion AC10.

AC10 asks for three observed checks. Two were observed on the seams branch (subtask 2) on 2026-12-03, at base commit `58eaf5f0` plus that branch's uncommitted work. The third, the capabilities check, needs the contract reader from subtask 1, which lives on a sibling branch. It is **pending integration**: it gets captured once both subtasks are merged into one tree.

There is no verdict line yet. It goes above this output only after all three checks have been observed.

## Check 1: `loomwrightCapabilities` against the real 18.3.0 install (pending integration)

Not observed yet. The code for this check (`kernel/src/loomwright/**`, subtask 1) is not on the branch these checks ran on. After integration, the check is:

```
loomwrightCapabilities(readLoomwrightContract(<the real 18.3.0 install>))
# install: /Users/<name>/.claude/plugins/cache/atelier/loomwright/18.3.0
# expect: the six reports and the four signals, each with source "pinned"
```

Its command and output go here once both subtasks are in one tree.

## Check 2: `GET /loomwright/overview` on a kernel built from this branch answers `501 not_built`

The kernel was built from the worktree (`cd kernel && npm run build`) and started with `startKernel` from `kernel/dist/kernel.js`, using the daemon's own deps (`daemonKernelDeps()`), with three overrides:

- a throwaway data dir, so the owner's `~/.loomwright-studio` was never touched;
- a stub keychain holding a throwaway 64-hex API token, so the owner's Keychain token was never read;
- `HOME` set to the data dir.

The probe script then called the route twice, once with the bearer token and once without it, and stopped the kernel.

Command (the probe script lives in a session scratch dir and is not committed):

```
$ cd kernel && npm run build
$ node overview.mjs <worktree>/kernel/dist <throwaway data dir>
```

Output:

```
GET /loomwright/overview (with bearer) -> 501 {"error":"not_built","message":"GET /loomwright/overview is not built yet"}
GET /loomwright/overview (no bearer) -> 401 {"error":"unauthorized"}
```

Migration 27 was applied to the same throwaway store, read back with `better-sqlite3` (readonly):

```
SELECT max(version) v FROM schema_migrations
{ v: 27 }
SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'loomwright_%' ORDER BY name
[ 'loomwright_action_modes', 'loomwright_action_runs', 'loomwright_contract_seen', 'loomwright_report_results' ]
```

`loomwright_contract_seen` comes from an earlier migration. The other three tables are migration 27's.

## Check 3: the app shows the Loomwright sidebar entry

The app was built from the worktree, and the three e2e specs that pin the sidebar ran against it in hidden Electron windows (`app/e2e/electron-harness.ts`):

```
$ cd app && npm run build
$ npx playwright test e2e/smoke.spec.ts e2e/shell.spec.ts e2e/keyboard.spec.ts --workers=1
```

Output (the lines that observe the sidebar, then the totals):

```
  ✓  21 e2e/shell.spec.ts:238:1 › AC3/AC4/AC6/AC7: the sidebar and title bar match the mockup, at rest and with the kernel stopped, in light and dark (9.4s)
  ✓  22 e2e/shell.spec.ts:345:1 › AC3: the sidebar runs entries, then Chat's Crew group, then the status row (3.2s)
  ✓   5 e2e/keyboard.spec.ts:247:1 › AC4: ? opens the Keyboard map from Tasks, its three tables match the keys, and Back returns to Tasks (1.2s)
  ✓  25 e2e/smoke.spec.ts:30:1 › against the fixture kernel, the window shows the sidebar's twelve entries, Settings on ⌘, and no band (1.2s)

  27 passed (55.4s)
```

In the running window, `smoke.spec.ts:30` checks that the Screens navigation's buttons read, in this order:

```
Chat⌘1, Team⌘2, Approvals⌘3, Sessions⌘4, Integrations⌘5, Tasks⌘6, Loomwright, Playbooks⌘7,
Schedules & triggers⌘8, Memory⌘9, Budget & audit, Settings⌘,
```

Loomwright is the seventh entry and has no shortcut. `keyboard.spec.ts` checks that the navigation has 12 buttons and that the keyboard map's screens table has the row `["Loomwright", "none", "palette only"]`.
