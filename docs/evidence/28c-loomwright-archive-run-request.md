# Request to Loomwright: a sanctioned `archive-run` helper (Studio item 28c)

**From:** Loomwright Studio, phase 8 item 28c, owner decision 2026-12-03 ("Loomwright helper").
**Measured against:** Loomwright 18.3.0 (`~/.claude/plugins/cache/atelier/loomwright/18.3.0`).

## The gap

`/automate`'s start globs every `.supervisor/automate/*.md` run file not stamped `## Status: done` (`skills/automate-loop/resume.md` §4 step 1). With one incomplete run it asks `AUT-RESUME` (Continue / Start new / Archive). Its `auto` tier can answer Continue. A session that can't ask fails closed with `resume_requires_flag_non_interactive`. The **Archive** answer has no helper: `automate-next-step.sh` `ns_resume_choice archive` only reports "archive the run file … then start a new run or stop", and the model carries that out by hand.

Studio needs to retire a stranded or paused run on the owner's click, from outside any `/automate` session. By its own invariant, Studio never edits or moves Loomwright's run files. So today the retired run stays incomplete for Loomwright. In the phase 8 walk on 2026-12-03, run `20261124-133823` (`## Status: running`, no live lock holder) blocked every later ticket run.

## What Studio asks for

One helper that does what the Archive answer does, callable outside a session. For example:

```
automate-helpers.sh archive-run <automate_dir> <run_id> [--reason <text>]
```

- **Effect:** after it succeeds, `resume-glob` (with or without `--finalize`) no longer lists the run, and no `/automate` start asks `AUT-RESUME` about it. How it does this (moving the run file and its sidecars into an archive folder, or a terminal stamp) is Loomwright's choice. It should be the same thing the Archive answer does, so there is one way to archive.
- **Refuses, writing nothing,** when the run lock has a live holder (`run_lock_held`), when the run id names no run file (`run_not_found`), or when the run is already done (`run_done`). One machine-readable outcome line, for example `archive-run: archived <run_id>` or `archive-run: refused <reason>`, and a documented exit code for each case.
- **Idempotent:** a second call on an archived run answers `archived` again, or a distinct `already_archived`. It never errors.
- **Leaves alone:** PRs, branches, worktrees and requirement files. Archiving says "this run is over", nothing else.
- **Discoverable through the contract:** listed in `capabilities.json`, so Studio can find it and check it is present, rather than relying on a path inside the plugin's internals. This could be a new `scripts` or `helpers` entry, or a field Loomwright prefers.

## How Studio will use it

On the owner's Retire, after Retire's own checks pass, Studio calls the helper in the checkout and records the outcome on its `automate_run_retired` event. If the active install's contract has no such helper, Retire tells the owner plainly that the run is still open for Loomwright. Studio's own readers already treat a retired run as gone (28c kernel half, `readActiveRunState`).

## How to check it

In a scratch checkout, create a run file at `## Status: running` with no lock, call `archive-run`, then confirm `resume-glob --finalize` lists nothing and `/automate --backlog <path> --non-interactive-fallback` starts a new run rather than stopping `resume_requires_flag_non_interactive`.
