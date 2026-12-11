# Accepted proposal (D70): system health, and holding a Loomwright run under load

- **Status:** accepted. The owner approved **D70** in `docs/DECISIONS.md` on 2026-12-10 with four rulings, recorded there and under [Owner's rulings](#owners-rulings-2026-12-10) below. Nothing here is built yet.
- **Date:** 2026-12-10.
- **Asked by:** the owner, 2026-12-10, after load reached 44 on 12 cores during run `automate-2026-12-09-005520`. The owner wants:
  - a system health dashboard;
  - a Manager that watches machine resources;
  - a run that pauses under heavy load and starts again when the machine is back to normal.
- **Read against:**
  - Studio `main` at `b0bc871e`;
  - Loomwright 18.15.0, the newest cached install (`~/.claude/plugins/cache/atelier/loomwright/18.15.0`). The active install is 18.13.1. The six scripts cited below are byte-identical in the two versions: `machine-load.sh`, `lane-sampler.sh`, `automate-lanes.d/launch.sh`, `ci-slot.sh`, `janitor-report.sh` and `automate-auto-resume.sh`.

Loomwright paths below are relative to that install. Studio paths are relative to this repo.

This file has two parts:

1. [What exists today](#1-what-exists-today-checked-in-code): the evidence D70 is built on.
2. [The Loomwright requirement draft](#2-loomwright-requirement-draft-run-and-lane-hold-under-load) for holding and releasing a run or lane. It is ready to copy into Loomwright's requirements folder (D70 approved 2026-12-10). No Loomwright PR is opened from here.

---

## 1. What exists today (checked in code)

### Loomwright: it measures load, and holds starts only

| Piece | What it does | Evidence |
|---|---|---|
| `machine-load.sh` | Reads load1 per CPU plus the OS's own memory-pressure level and returns one state: `ok`, `busy`, `overloaded` or `unknown`. **It ships default thresholds:** busy at 2× CPUs and overloaded at 3× CPUs (24 and 36 on 12 CPUs). The env vars `LOOMWRIGHT_LOAD_BUSY` and `LOOMWRIGHT_LOAD_OVERLOADED` override them. `unknown` is treated as `ok`. It reads only and never signals a process. | `scripts/machine-load.sh:1-40`; defaults at `:19-22` |
| `lane-sampler.sh` | Runs once per wave as the coordinator's child. Each interval it appends one line to `<id>.fleet.log`. The line holds CI holders and waiters, load1/state, swap_used_mb, free_mb and per-lane RSS by cwd (`lsof`), plus the non-lane CPU and RSS share. It runs a **memory guard**: free below `LOOMWRIGHT_LANE_MEM_FREE_MB` (default 512) while swap grows, for 3 samples, writes the trip file. It notifies once per crossing, latched. **It never kills anything.** | `scripts/lane-sampler.sh:1-67`; guard `:55-60`; notifications `:306`, `:315`, `:317` |
| Lane admission (`lane-launch`) | A trip file gives `HELD — memory_pressure`. `overloaded` gives `HELD load overloaded`. `busy` gives HELD when another lane of the wave launched within 60 s. HELD exits 4, starts no process, and sets the lane table to `held_for_load`. | `scripts/automate-lanes.d/launch.sh:11-29`, `:82-85`; contract `scripts/automate-lanes.sh:194-198` |
| A held answer | When admission holds the resume, the validated answer is kept on the coordinator side (`<lane>.answer-pending.json`). Auto-resume's `answer` trigger later delivers it with `--deliver-pending`. | `scripts/automate-lanes.d/relay.sh:147-165`; `scripts/automate-auto-resume.sh:13-15` |
| `ci-slot.sh` | Acquiring a slot holds on load: when the state is `overloaded`; when it is `busy` and a holder exists; or when the committed jobs would exceed the CPU count. The message is `held for load: …`. | `scripts/ci-slot.sh:354-371` |
| `lane-status --json` | Already carries a `machine` object (state, load1, cpus, mem_pressure, keep_awake) and a per-lane `held_for_load` reason. | `scripts/automate-lanes.d/status-read.sh:208-218`, `:505-525`, `:641` |
| Auto-resume | A pure-bash resumer with the triggers `wave_closed`, `install` and `answer`, behind an O_EXCL resume claim. `set <rf> auto_resume\|pause_after_wave on\|off` is the one writer of those two `## Run Config` lines. | `scripts/automate-auto-resume.sh:1-49`; `skills/automate-loop/run-file.md:21-22` |
| Run file park vocabulary | `## Current` `pause_reason` already has resource-type parks: `token_ceiling` and `budget_deferred` (with `budget_resume_at`). | `skills/automate-loop/run-file.md:29-30` |
| `/janitor` | A read-only grouped report, plus `act` on owner-picked rows through guarded helpers after a re-check. Row ids carry identity, so an `act` on a changed row is refused. | `scripts/janitor-report.sh:1-40` |
| `lane-remove --stop` | Sends TERM, then KILL after `LOOMWRIGHT_LANES_STOP_GRACE_S` (default 60). It is a removal: it checks its refusals first and salvages. | `scripts/automate-lanes.sh:53`, `:269-270` |

**What is missing in Loomwright:**

- **No pause or resume of a running run or lane.** Every load mechanism above stops *starting* work: admission, the memory guard and CI slots. None holds a run that is already going.
- **A load hold has no deterministic way back.** A `held_for_load` lane relaunches only when a coordinator polls (in Studio, D63's wake). The owner's L6 SUP-OVERLAP answer sat as `answer_pending` and nothing said why or until when.
- **Storage sizes.** `/janitor` sizes only a wave folder left on disk (`scripts/janitor-report.sh:642`). It has no rows for old plugin cache versions, kept worktrees' `node_modules`, or Claude scratch space.
- **Processes outside the plugin.** Its not-the-plugin's group lists only a host `claude` session or a `python*` process (`scripts/janitor-report.sh:126-135`). The three leaked `vitest` workers (node, about 21 h each, cwd in a Studio worktree) would not appear at all.

### Studio: no machine view; its pause is not Loomwright's

| Piece | What it does | Evidence |
|---|---|---|
| Dock health glyph | A `<div role="status">` that shows only the kernel word (idle, working, paused or failed) in `data-state` and the tooltip `System health · <word>`. It can't be clicked and says nothing about the machine. | `app/src/shell/Dock.tsx:123-128` |
| Dock "Pause all" | Runs `pause-all` / `unpause` through the menu bar's actions. | `app/src/shell/Dock.tsx:131-137` |
| What "Pause all" pauses | **New work in the kernel only.** No trigger fires and no kernel session starts or resumes. Running sessions finish their turn. Nothing stops a session or touches a Loomwright lane (lanes are `nohup` processes outside the kernel, D60). | `kernel/src/console/pause.ts:1-14` |
| Cleanup tab | Shows the janitor report's rows by group. A row with an action runs the guarded `janitor-act` action with that row's id, except fixed exceptions such as `force-unlock`. | `app/src/screens/loomwright/CleanupTab.tsx:1-5`, `:96-109`; `kernel/src/loomwright/actions.ts:159`; `kernel/src/loomwright/action-policy.ts:25-26`, `:122` |
| Machine resources | None: no `os.loadavg`, `freemem` or `totalmem` anywhere in `kernel/src` or `app/src` (grep, 2026-12-10). | — |
| Coordinator wake on held lanes | A `held_for_load` lane or a held answer wakes the coordinator, since only a coordinator poll moves it (D63). | `kernel/src/loomwright/coordinator-wake.ts:26-29`, `:83-84` |

---

## 2. Loomwright requirement draft: run and lane hold under load

> The owner approved D70 on 2026-12-10: this section is ready to copy into Loomwright's `.supervisor/requirements/`. Status values follow Loomwright's own grammar (`pending`).

### Status: pending

### Problem

Loomwright protects the machine only by not *starting* work (lane admission, the memory guard, CI slots). When the machine is already overloaded, a run keeps going: its running lanes, the next phase sessions and the next wave. Today at 19:23 IST, load reached 44 on 12 cores (3.7× CPUs, above the default `overloaded` of 3×). The run carried on, and a host's `service install` timed out under it. A lane that admission held (`held_for_load`) has no deterministic way back. It waits for a coordinator poll, so an owner's answer can sit undelivered with no stated reason or end time.

The owner wants three things:

- to hold a run, or one lane, under load;
- to have it start again by itself once the machine has been calm for an owner-set time;
- for a host (Studio) to call and show all of it.

### Scope

- **In:**
  - a **soft hold** of a `/automate` run (sequential, or a `--parallel` coordinator with its lanes) or of a single lane;
  - an owner-set **hold rule** per machine;
  - a deterministic **evaluator** for that rule;
  - a **release** that brings held work back through Loomwright's existing resume paths;
  - a host-readable **status**;
  - `machine-health.sh --json`;
  - `/janitor` **storage and process rows**.
- **Out:**
  - SIGSTOP/SIGCONT (see [Rejected](#rejected));
  - killing anything (a hard stop stays `lane-remove --stop`, an owner command);
  - any change to `machine-load.sh`'s admission defaults;
  - any third-party dependency (owner, 2026-12-08).

### Two layers, kept apart

| | Admission HELD (exists, unchanged) | Hold (new) |
|---|---|---|
| Set by | Loomwright's built-in thresholds and env overrides, read fresh at each launch attempt | the owner's command, or the owner's hold rule |
| Lifetime | one launch attempt; re-checked at the next | sticky, until released by the owner or by the rule's calm period |
| Scope | one lane launch or one CI slot | a run, or one lane |
| Effect | that one start does not happen | no new start of any kind in the held scope (below), plus a recorded state and a way back |

The hold check runs **first** in admission, before the trip file and the load read. A held lane therefore always reads HELD with reason `hold: <by> since <ts>`, whatever the load. Hold reuses admission's exit 4 and its `held_for_load` table state, so every existing consumer keeps working unchanged:

- `lane-answer` keeps a validated answer pending on HELD;
- `lane-status` classifies it;
- Studio's D63 wake treats it as held.

The reason text is what tells the two layers apart.

### States

Each run and each lane has one hold state:

```
none ──hold (owner | rule enter)──▶ held ──release (owner | rule calm)──▶ releasing ──release done──▶ none
                                     ▲                                      │
                                     └──── rule re-enters during releasing ─┘
```

- **`none`**: no hold; admission is as today.
- **`held`**: in the held scope nothing new starts:
  - no `lane-launch` (first launch, `--continue`, `--resume-run` or `--deliver-pending`);
  - no new wave and no `lane-create`;
  - no PICK of a sequential run's next item, and no next fresh-phase session (launch-pad, then supervisor, then drain);
  - no CI slot for a caller whose checkout is the held run's primary or one of its lanes.

  Work already running is **left alone**: it finishes its current step and then reaches a start that holds. This matches "a `kill -9` at any point loses at most the current step". A coordinator that meets a held run at a start point writes one Progress line and ends its turn as a resumable step. A `--resume` while held prints the hold and does the same. For a sequential run with nothing running, the driver parks with the new `pause_reason: load_hold`, which joins `run-file.md:29`'s list.
- **`releasing`**: the hold line is cleared. The release runs the way back once, under auto-resume's existing O_EXCL claim, as a new auto-resume trigger `hold_released`:
  - each lane held with a pending answer gets `lane-answer --deliver-pending`;
  - each `held_for_load` lane with nothing pending gets `lane-launch --continue`;
  - for a coordinator run that has no live driver, `run-lock.sh probe` must read clear, then `/loomwright:automate --resume <run_id>` runs through the host launcher seam, `LOOMWRIGHT_AUTO_RESUME_LAUNCHER`;
  - a sequential `load_hold` park gets its `--resume`.

  Each action writes one `auto-resume: hold_released — …` Progress line, exactly like the other triggers. Admission still applies: if Loomwright's own thresholds say `overloaded` at that moment, a relaunch reads HELD as today, and its next way back is the next scan.
- Auto-resume's never-resume list gains **"the run or the lane is held"** (`hold — run held by <by> since <ts>`). Neither `install` nor `answer` nor `wave_closed` resumes held work.

### Recording (one writer)

- **Run hold:** one `## Run Config` line on the parent run file, written only by the new script, as `auto_resume` is written only by `set`. The format is `- hold: held|releasing | by: owner|rule | since: <ISO-8601 Z> | reason: <text>`. The line is absent when the state is `none`.
- **Lane hold:** a coordinator-side fact file `<primary>/.supervisor/automate/<parent_run_id>.<lane>.hold`. It sits beside `answer-pending.json` and `gate-optout` and is never inside the lane. A lane inherits its run's hold. A lane hold alone holds only that lane.
- **Progress:** every enter, release and rule change writes one line: `hold: entered — <by> — <reason>`, `hold: released — <by> — calm <S>s`, or `hold: rule set — …`.
- **Notifications:** `notify-desktop.sh` and `send-webhook.sh` fire once per crossing, latched like the sampler, with the new gate types `run_hold_entered` and `run_hold_released`.

### The hold rule (owner-set, no preset)

- One rule per machine, in `${XDG_CONFIG_HOME:-$HOME/.config}/loomwright/hold-rule.json`. It covers the machine rather than any repo, because load is the machine's. Its one writer is `automate-hold.sh rule set`, and `rule clear` removes it.
- **Absent means no automatic hold.** Loomwright ships no hold thresholds (Studio invariant 1). `machine-load.sh`'s admission defaults are a different thing and stay as they are.
- **Fields:**
  - `enter`: any of `load_per_cpu_at_least`, `mem_pressure_at_least` (`busy`|`overloaded`), `swap_used_mb_at_least`, and optionally `free_disk_mb_below` (with `volume`). Disk holds only when the owner sets this field; otherwise low disk is a warning only, in `status --json` (`warnings: ["disk_low …"]`) and the host's page (owner ruling 2);
  - `enter_for_s`: how long the enter condition must hold continuously;
  - `exit`: the same keys;
  - `calm_s`: how long exit must hold continuously before release;
  - `scope`: `all_runs` | `parallel_runs`.

  A malformed rule is refused at `rule set` and never half-applied. A rule file that can't be read reads as absent. In both cases it fails toward *not holding*, Loomwright's fail-safe posture.
- An owner hold (`hold … --by owner`) is never released by the rule. Only `release` releases it, with an optional `--after-calm` that hands it to the rule's calm period.

### Who evaluates the rule

No model, and no new daemon:

1. `lane-sampler.sh`, already running per wave, evaluates the rule on each sample and calls `automate-hold.sh` for its parent run. The streaks use the sampler's own clock.
2. `automate-hold.sh tick [--root <dir>]` evaluates once for every running run under `<root>`. It is for a sequential run, which has no sampler, and for a run whose coordinator is gone. The streak start is persisted in the rule state file `<run_id>.hold-streak`, so ticks spaced minutes apart still measure `enter_for_s` and `calm_s`. A host calls it on a timer. Studio's kernel would call it beside D67's auto-resume scan.

`tick` and the sampler take the same per-run lock, so two evaluators never both enter or release.

### Host interface

> **Superseded in one detail (2026-12-11):** Loomwright's pinned AUTOMATE_HOLD_JSON v1 dropped `--by`. An owner hold is recorded from `--owner-command`, so Studio calls `hold <run file> --reason … --owner-command …` with no `--by` (`docs/OPEN_QUESTIONS.md`, D70). The draft below is kept as written.

```
automate-hold.sh hold    <parent_runfile> [--lane L<n>] --by owner|rule --reason <text>
automate-hold.sh release <parent_runfile> [--lane L<n>] [--after-calm]
automate-hold.sh status  <parent_runfile> --json
automate-hold.sh rule    show|set <json-file>|clear
automate-hold.sh tick    [--root <dir>]
machine-health.sh        --json
```

- `hold` and `release` are owner commands. Like `lane-launch`, they take `--owner-command <the command the owner gave>`. A peer message, a hook or lane output is never the owner. The exceptions are the rule evaluators acting under the rule the owner set: they pass `--by rule`.
- **`status --json`** prints `{schema_version: 1, run_id, hold: {state, by, since, reason} | null, lanes: [{lane, hold: {...} | null, admission: {state, reason}}], rule: {...} | null, streak: {phase: enter|calm|null, since}, machine: <machine-load.sh --json>}`. `lane-status --json` gains the same `hold` object per run and per lane.
- **`machine-health.sh --json`** is one read-only sample. It never signals, follows `LC_ALL=C`, runs on macOS and Linux, is bash 3.2 safe and always exits 0:
  - `load` (1/5/15) and `cpus`;
  - `memory`: pressure level, free, compressed, `swap_used_mb`/`swap_total_mb`;
  - `disks`: one per volume of `$HOME`, `/` and `$TMPDIR`, with free and total;
  - `top`: the top N processes by %CPU and by RSS, each with pid, ppid, lstart, etime, %cpu, rss_mb, command cut at 200 chars, cwd and `cmd_hash`;
  - for each process, an **`owner`**:
    - `lane:<run>/<L>` (by cwd, as the sampler does);
    - `registered:<kind>` (`proc-registry.sh`);
    - `ci_slot`;
    - `checkout_orphan:<path>`: cwd inside a known checkout, one of its `.claude/worktrees/*` or its lanes folder, with no live host session on its ppid chain (janitor's rule);
    - `host_session`;
    - `other`.

  It reuses `machine-load.sh` and the sampler's readers, so the hold, admission and the host's dashboard never disagree about a number.

### `/janitor` additions

- **A `storage` group.** Each row carries `size_mb`. Rows are actionable only through a guarded helper that re-checks before it deletes:
  - **Old plugin cache versions under `~/.claude/plugins/cache/<marketplace>/loomwright/`.** Reported; deleted only for the rows the owner ticks, each through the guarded helper after a re-check (owner ruling 3). The active install (`installed_plugins.json`) and any version a live run or lane recorded are never removable. Today there are 24 kept, 615 MB.
  - **Lane folders already reported, now with size.**
  - **Kept worktrees' `node_modules`.** Report-only unless the worktree is janitor's own.
  - **`$TMPDIR` Claude scratch roots.** Always report-only, with the native way to clear them: they belong to the host, not the plugin.
- **A `checkout-orphans` process group:** `machine-health.sh`'s `checkout_orphan` rows. Action `stop-unregistered` uses the same lstart and `cmd_hash` guard. It is never offered for a process with a live host session on its chain. This is the group the leaked `vitest` workers would have appeared in.

### Acceptance tests

1. **Hold blocks every start, kills nothing.** On a fixture parallel run with one running lane, one `held_for_load` lane with a pending answer and one `created` lane, `hold --by owner`:
   - every `lane-launch` form exits 4 with `HELD — <lane> — hold: owner since …`;
   - `lane-create` and a new wave refuse;
   - `ci-slot.sh acquire` from a lane cwd reads `held for load: hold …`;
   - the running lane's pid is untouched (alive, same lstart);
   - the `## Run Config` `hold:` line and one Progress line are written.
2. **Sequential run.** With no item running, a held sequential run parks `pause_reason: load_hold` at its next PICK. With a phase session running, that session finishes and the next phase does not start.
3. **Release restores through the existing paths.** `release`:
   - delivers the pending answer (`--deliver-pending`);
   - relaunches the `held_for_load` lane (`--continue`);
   - resumes the coordinator through the launcher seam, only when `run-lock.sh probe` is clear;
   - writes one `auto-resume: hold_released — …` line per action;
   - with a second concurrent `release`, reads `held — claimed by pid …` and acts on nothing.
4. **Rule, calm period, no flapping.** Given a seam-fed load series and a rule of `enter` 3×CPUs for 600 s, `exit` 1.5× with `calm_s` 900:
   - a 599 s spike does not hold;
   - 600 s holds once;
   - a dip below exit for 899 s then a rise does not release;
   - 900 s calm releases once;
   - each crossing notifies exactly once.
5. **Owner hold beats the rule.** An owner hold under a calm machine is never released by `tick` or the sampler. `release --after-calm` hands it over.
6. **No rule, no hold.** With no `hold-rule.json`, or with a malformed one, `tick` holds nothing and prints `hold: no rule`. `rule set` with a malformed rule exits 2 and leaves the old rule in place.
7. **Auto-resume respects a hold.** `automate-auto-resume.sh decide` on a held run prints `hold — run held by …` for `install`, `answer` and `wave_closed`.
8. **Admission unchanged without a hold.** The existing `test-automate-lanes*` and `test-ci-slot.sh` suites pass unchanged. With no hold line, admission output is byte-identical.
9. **`machine-health.sh --json`.** On macOS and in a Linux fixture:
   - its load, swap and disk numbers match `sysctl -n vm.loadavg`, `sysctl vm.swapusage` and `df -k` from the same moment;
   - a process whose cwd is a lane reads `lane:<run>/<L>`;
   - a fixture orphan `node` in a checkout's worktree with no session on its chain reads `checkout_orphan`;
   - the same process with a live `claude` ancestor reads as its session's;
   - under `de_DE` it still emits valid JSON.
10. **Janitor storage.** The active plugin version and a version named in a live lane's record are never actionable. A stale version is, and its `act` re-checks and refuses if the version became active in between.
11. **Status contract.** `status --json` validates against a schema pinned in `docs/result-schemas/` and appears in `capabilities.json`, so a host reads a contract, not internals (Studio D32).

### Rejected

- **SIGSTOP/SIGCONT on a lane's process group (a hard pause).** A stopped `claude -p` keeps its run lock, CI slot ticket, launch lock and open API stream:
  - the stream times out server-side, so the step is lost anyway;
  - the held locks stall every other run on the machine;
  - timers such as `lane-wait`'s and the claim grace expire against a process that looks alive.

  For immediate relief the owner has `lane-remove --stop`, an owner command. The lane stays on disk and is resumable with `--continue` (Studio D60).
- **Changing `machine-load.sh`'s defaults or making them the hold rule.** The two are different policies: per-launch admission versus a sticky owner hold. Merging them would ship a preset hold.
- **A per-repo rule in `.supervisor/config.json`.** Load belongs to the machine. Two checkouts on one machine with different rules would hold each other's machine differently.

### Owner's rulings (2026-12-10)

The owner approved D70 on 2026-12-10 ("Yes, approve D70 with those rulings"), closing the open questions:

1. **Rule scope:** one rule per machine only. No per-project override until a real case needs one.
2. **Disk in the rule:** low free disk warns by default. It holds a run only once the owner sets `free_disk_mb_below` in the rule.
3. **Plugin cache pruning:** `/janitor` reports old versions and deletes only the rows the owner ticks, each through its guarded helper after a re-check (janitor's existing model).
4. **The watch switch and the tool (Studio side):** turning the watch on does not silently grant `kernel_health_propose`. Studio shows the watcher's charter change and asks the owner to approve it (D22); the tool is granted only after that yes.
