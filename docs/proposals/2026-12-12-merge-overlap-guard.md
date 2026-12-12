# Accepted proposal (D80): warn before a merge into the base branch breaks a live parallel wave

- **Status:** accepted. The owner approved **D80** on 2026-12-12 ("Approve D75", given before the renumbering to D80) with both recommendations in §5: `refuse` acts only on a real git conflict, and the build order is Parts A to E.1, then E.2, E.3 and E.5, then Studio. **Amended by the owner the same day: a real conflict is graded `simple` or `complex`, and `refuse` holds only `complex`**, which the owner approved the same day ("D80 yes") ([the amendment](#amendment-2026-12-12-conflicts-are-graded-not-rigid)). Parts A to E.1 are being built in Loomwright PR [#1168](https://github.com/vikashruhilgit/loomwright/pull/1168), not merged yet.
- **Date:** 2026-12-12.
- **Asked by:** the owner's direction that a merge into a repo's base branch must not silently break a running parallel `/automate` wave.
- **Read against:**
  - Studio `main` at `be5d1ffe`;
  - Loomwright `main` at `74679da7` (18.17.0).

Loomwright paths below are relative to the `loomwright/` plugin folder in that repo. Studio paths are relative to this repo.

## Amendment 2026-12-12: conflicts are graded, not rigid

The owner's direction, after reading D80 as approved: a conflict is not a reason to stop by itself. Git and the lane's next base merge resolve most of them, so the response should follow how complex the conflict is.

- **The check grades every real conflict.** `git merge-tree --write-tree` already writes each conflicted file, with its markers, into the scratch repo. `merge-overlap` reads each file's hunk count and its largest hunk from there.
  - `simple`: within the owner's line. By default that is at most 2 conflicted files, at most 3 hunks in all, and no hunk over 20 lines (both sides counted).
  - `complex`: beyond any of those, or a conflicted file with no text hunk (binary, modify/delete).
  - `clean` and `unknown` are as before.
- **The line is the owner's policy**, set per repo next to the mode: `merge-overlap-policy set <mode> [--simple-max-files N] [--simple-max-hunks N] [--simple-max-hunk-lines N]`. Loomwright only measures and reports (invariant 1).
- **`refuse` now holds only `complex`.** A `simple` conflict is allowed under every mode. Its notice gives the size and says the lane resolves it at its next base merge. `warn` and `off` are unchanged.
- **The grade is a measure, not a verdict.** One small hunk can still be a semantic clash, so the notice always lists the files.
- **New `MERGE_OVERLAP_JSON` keys** (additive, still v1): `conflict_grade` at the top and per lane, `lanes[].conflict_files` (`{path, hunks, max_hunk_lines}`), and `policy.simple`.

**Measured on the run's real heads.** For each pair below, the lane's head is the one just before it merged `main` to absorb the side PR:

| Side PR → lane | Lane head | Conflict | Grade (default line) |
|---|---|---|---|
| #1150 → #1155 (L6) | `a186331` | 5 files, 5 hunks, one of 65 lines in `automate-lanes.d/scope.sh` | **complex** |
| #1157 → #1155 (L6) | `e9ce8a2` | 1 file (`test-automate-next-step.sh`), 2 hunks, at most 5 lines | simple |
| #1157 → #1152 | `a7adbf2` | 1 file (`result-schemas/schema-versioning.md`), 1 hunk, 3 lines | simple |

At the final PR heads all three pairs merge cleanly, because each lane had already merged `main` in by then. So under `refuse` only #1150 would have been held, and it is the one that cost the lane a separate merge-and-fix commit (`8d096b3`).

**Where the build differs from §3 and §4, to be read over them:**
- **The policy lives per repo outside every checkout** (`~/.claude/loomwright/merge-overlap/policy/<owner>__<name>.json`), not as a key in `.supervisor/config.json`. `/automate`'s single-drain toggle restores that file byte for byte, which would wipe an owner's setting mid-run.
- **The live-wave index is in the same store**, under `live-waves/`.
- **The owner's one-PR go-ahead is a command**, `merge-overlap-policy accept <pr> --owner-command '<cmd>'`, used once and recorded on the run file. It replaces the `LOOMWRIGHT_MERGE_OVERLAP_ACCEPT` environment token, which any agent could have typed.
- **A wave's own PRs are read from its run files** (each lane's `## Current` PR and the `wave built` lines), not from the index.
- **`lane-status --json` gains `scope` only with `--scope`.** Building it runs the planner once per lane, which a status poll should not pay for.
- **The guard always carries `"onFailure": "block"`**, not only under `refuse`. Every error path inside it is answered, so a crash or timeout is the only thing that leaf catches.

This file has four parts:

1. [The evidence](#1-the-evidence): two merges in one run, with no warning before either.
2. [What exists today](#2-what-exists-today-checked-in-code): Loomwright already reads every lane's file set. Nothing compares that set with a PR that is not part of the wave.
3. [The Loomwright requirement draft](#3-loomwright-requirement-draft-merge-overlap): a `merge-overlap` helper, a guard on `gh pr merge`, the merge gate, `/janitor`, and the lane scope in `lane-status --json`. It is ready to copy into Loomwright's requirements folder.
4. [The Studio side](#4-the-studio-side): how Studio shows the result and sets the policy. It builds nothing of its own.

The decision text is D80 in `docs/DECISIONS.md`.

---

## 1. The evidence

Run `automate-2026-12-09-005520` on `vikashruhilgit/loomwright`, a parallel wave driven through Studio:

| When (UTC) | PR merged into `main` | Files that collided | What it broke |
|---|---|---|---|
| 2026-12-10 15:18 | #1150 (`fix/lane-scope-question-held-answer`, 16 files) | With L6's PR #1155: `automate-lanes.sh`, `automate-lanes.d/scope.sh`, `automate-lanes.d/status.sh`, `guard-lane-wait-armed.sh`, `lane-status-json.md`, `ARCHITECTURE_CONTRACTS.md`, `skills/automate-loop/lanes.md` and two lanes test parts (9 files) | L6's PR #1155 went into conflict. L6 escalated, and getting the head-moved park out needed a new Loomwright fix (#1158) |
| 2026-12-11 01:52 | #1157 (`claude/automate-hold-machine-health-d89b82`, 44 files) | With L6: `automate-lanes.sh`, `automate-lanes.d/status.sh`, `automate-next-step.sh`, its test, `lane-status-json.md` and `lanes.md` (6 files). With L5's PR #1152: `capabilities.json`, `RESULT_SCHEMAS.md`, `schema-versioning.md` and `vendor-coupling-manifest.json` (4 files) | Lane PRs #1152 (L5) and #1155 (L6) went into conflict again |

The shared files are the intersection of each PR's final file list (`gh pr view --json files`, `changelog.d/` left out), read on 2026-12-12.

Both merges were made by the owner's GitHub account from a Claude Code session working in another checkout, not from the wave's own checkout (`~/studio-work/loomwright`). Neither the session nor Loomwright nor Studio said that a live lane was editing the same files. The owner learned of it only when the lanes parked. #1164 (2026-12-11 17:44) was merged the same way during the same wave. All of these were plain `gh pr merge` calls from side sessions, so a guard on that command covers the path that actually did the damage.

**Reviewed by the run-watcher session** (2026-12-12), which watched this run end to end. Its points are folded in below: a check after the merge as well as before it, generated files, refuse acting only on a real conflict, liveness checked at read time, the wave's own PRs skipped by recorded number rather than by branch pattern, a short timeout, and the policy copied into the index.

## 2. What exists today (checked in code)

### Loomwright compares lanes with each other, never with an outside PR

- **Each lane's declared set is already read deterministically.** `_lanes_declared` (`scripts/automate-lanes.d/readiness.sh:266`) is the item's `## Touches` (through `plan-waves --touches`, companions included) plus the saved brief's paths (`_lanes_brief_paths`). `_lanes_is_declared` (`readiness.sh:327`) is the one path matcher. `changelog.d/` is exempt (`_lanes_sg_set`, `scope.sh:172`).
- **Lane against lane is checked twice:** before a lane codes (`lane-scope-check`, `_lanes_sg_check`, `scope.sh:214`, which raises `AUT-OVERLAP` in the inbox) and again at `wave-build` (`_lanes_wave_overlap`, `automate-lanes.d/wave.sh`).
- **The only base-branch checks come after the merge.** `fleet-closeout` reports `main_red after <sha>` once the last lane is removed (`skills/automate-loop/lanes.md`, wave close step 6), and #1158 settles a lane whose owner moved its head. Part S's `wave-plan` (`wave.sh:454`) sets the conflict rules for the wave's own lane merges at `wave-build`. None of them looks at a PR from outside the wave before it merges.
- **No check reads a PR that is not a lane's.** No script takes a PR number and the live lanes and compares them.
- **`gh pr merge` has no guard.** The plugin's `PreToolUse[Bash]` guards are `guard-test-integrity.sh` and `guard-finalize-publish.sh` (push and `gh pr create`). A `gh pr merge` in any session goes straight through.
- **A live wave can't be found from another checkout.** `lane-status --list` lists coordinator runs under one `--root`. `proc-registry.sh` records lane processes with `--repo`, but a lane parked READY has no process. So a session in a different clone of the same repo has no way to learn a wave is live.

### Studio shows lanes, and has two merge surfaces

- The Lanes page reads `lane-status --json` (`kernel/src/loomwright/lanes.ts`, `app/src/screens/loomwright/LanesTab.tsx`).
- The merge check (`kernel/src/automate/merge-check.ts`) decides `go | wait | park` before Loomwright's `--merge-parked` gate runs. The merge approval card (`app/src/screens/approvals/MergeApprovalCard.tsx`) shows the facts of a pending merge approval.
- Studio's own sessions can't merge: `gh pr merge` is `merge_blocked` in every session (D40). So the merges in §1 happened outside Studio.

---

## 3. Loomwright requirement draft: merge overlap

### Status: pending

### Touches

- `loomwright/scripts/automate-lanes.sh` (the subcommand list and header)
- `loomwright/scripts/automate-lanes.d/overlap.sh` (new)
- `loomwright/scripts/automate-lanes.d/status-read.sh` (`lanes[].scope`; `_lanes_lane_json`, which builds each `lanes[]` object, lives here, while `status.sh` holds the run-level document)
- `loomwright/scripts/automate-lanes.d/create.sh`, `wave.sh` (the live-wave index: write and clear)
- `loomwright/scripts/guard-merge-overlap.sh` (new) and `loomwright/hooks/hooks.json`
- `loomwright/scripts/automate-helpers.sh` (`gate-eval` reads the check)
- `loomwright/scripts/janitor-report.sh` (a report-only row)
- `loomwright/docs/result-schemas/merge-overlap-json.md` (new), `lane-status-json.md`, `loomwright/capabilities.json`
- the tests and goldens for each, and `changelog.d/merge-overlap-guard.md`

### Problem

A PR merged into the base branch while a parallel wave runs can change files a live lane is editing. The lane's PR then conflicts, or builds on a base that moved under it, and the owner finds out only when the lane parks. Loomwright already knows every lane's files. It never compares them with an incoming PR, and nothing runs at the moment of the merge.

### Goal

Before a PR merges into a repo's base branch, compare its changed files with every live lane's files, and show the overlap: the lane, its PR, the shared files and whether git sees a real conflict. Whether that only warns or refuses the merge is the owner's policy, set per project, `warn` by default. Never block without saying why and how to go ahead.

### Part A: the lane's files in `lane-status --json`

Each `lanes[]` object gains `scope`, read with no network:

```json
"scope": {
  "read": "ok",
  "declared": ["loomwright/scripts/automate-lanes.d/scope.sh", "…"],
  "changed": ["loomwright/scripts/automate-lanes.d/status.sh", "…"],
  "base": "main",
  "merge_base": "<sha>"
}
```

- `declared` is `_lanes_declared`'s set (Touches plus the saved brief), `changelog.d/` exempt, as `_lanes_sg_set` reads it. **The saved brief matters most.** A held lane plans far beyond its Touches (in this run L7's saved plan had 23 files outside Touches, raised as `AUT-OVERLAP`), and held lanes are the long-lived ones (L7 and L9 were held about 8 hours). On Touches alone the guard would be blind for most of such a lane's life.
- `changed` is what the lane has really touched: `git diff --name-only <merge_base>..HEAD` in the lane clone, plus any uncommitted path (`git status --porcelain`), `changelog.d/` exempt.
- `read` is `ok` or `unreadable`. When it is `unreadable`, `declared` and `changed` are `[]` and a `why` string says what failed. A removed or abandoned lane has `scope: null`.
- Every other key keeps its value and order (the existing goldens stay byte-identical apart from the new key).

### Part B: the live-wave index

A session in another clone needs to find a live wave in the same repo. One small file per live run:

- `${XDG_STATE_HOME:-$HOME/.local/state}/loomwright/live-waves/<parent_run_id>.json`, holding `{schema_version: 1, repo: "<owner>/<name>", primary, parent_run_id, base, written_at}`.
- `lane-create` writes it with the first lane and adds each lane's branch and, once it exists, its PR number. `wave-build` adds each wave PR's number and branch (wave branches were rebuilt as `-r5`, `-r6`, `-r7` in this run, so a name pattern is not reliable). `fleet-closeout` deletes the entry when it releases the lock, and `lane-remove` drops its lane from it.
- The entry also carries a copy of the project's policy (Part D), so a session in another clone does not have to read another checkout's config to know it.
- **Liveness is checked at read time, never trusted from the file.** This run logged `fleet closeout leaks: found — worktrees`, and an escalated lane can leave its brief behind (LW 17.36.2), so an entry cleared only at `fleet-closeout` would give phantom warnings for ever. A reader counts an entry as live only when the primary exists, the parent run file is not `## Status: done`, the lane table exists, and at least one lane path exists in a live table state. A lane is counted only when its own path exists and its state is live. Anything else is reported as `stale` (with the reason), never as live, and never deleted by the reader. `/janitor` offers a row that drops a dead entry, through its guarded helper after D71's check.
- **Honest limit:** a wave started before this ships has no entry. The guard then finds it only through `--root <primary>`. Studio passes its live runs' primaries itself (§4), so a Studio-driven wave is covered either way.

### Part C: `automate-lanes.sh merge-overlap`

```
merge-overlap <pr> [--repo <owner/name>] [--root <primary>]... [--json]
```

READ-ONLY. `<pr>` is a number or URL.

1. **The PR's files.** `gh api --paginate repos/<repo>/pulls/<n>/files` (not `gh pr view --json files`, which stops at 100). It also reads the PR's base and head branch.
2. **The live lanes.** Each `--root` plus every live index entry whose `repo` matches, deduplicated by primary. Only waves whose `base` is the PR's base count. Each live lane's `scope` comes from Part A.
3. **What it skips.** The PRs the index records for the wave (its lane PRs and wave PRs, matched by number, or by branch when no number is recorded yet), because a lane PR or a wave PR merging is the wave's own close. Lane-into-lane `serialize` merges are local `git merge` calls, not PR merges, so the guard never sees them.
4. **Generated files.** A shared path listed in the project's `.agent/generated-files.tsv` (the table #1167 adds: `loomwright/capabilities.json` here, which conflicted on every wave-build retry from `-r5` to `-r7` and is in nearly every PR) is reported as `regenerated at wave-build`, not as an overlap, and does not count towards the policy. Without that table every path is compared. `changelog.d/` stays exempt.
5. **The comparison.** A file overlaps a lane when it is in that lane's `declared ∪ changed`, judged with `_lanes_is_declared`.
6. **A real conflict, when it can be read.** For an overlapping lane with a pushed head, `git merge-tree --write-tree <pr-head> <lane-head>` in the lane clone after a `git fetch` of the PR head. The result is `conflict: yes | no | unknown`. `unknown` is git older than 2.38, a fetch that fails, or a lane with nothing pushed. A held lane has no head yet, so its result is always `unknown`. This result is what `refuse` acts on (Part D).
7. **A short time budget.** All network reads together stop at a fixed budget (about 10 seconds). Running out reads as `unreadable` for the part not read, so `gh` or merge-tree latency can never stall a session or a drain.

Text output, one line per finding, then a summary line:

```
overlap — L6 (PR #1155) shares 6 files with PR #1157: automate-lanes.sh, automate-lanes.d/status.sh, automate-next-step.sh, … — conflict: yes
overlap — L5 (PR #1152) shares 3 files with PR #1157: RESULT_SCHEMAS.md, schema-versioning.md, vendor-coupling-manifest.json — conflict: unknown — regenerated at wave-build: capabilities.json
merge-overlap: PR #1157 into main overlaps 2 live lanes of automate-2026-12-09-005520 (1 conflict) — policy: warn
```

`clear — PR #<n> into <base> shares no file with any live lane (<k> lanes read)` when there is none, and `no live wave for <repo> on <base>` when nothing is live.

`--json` prints the `MERGE_OVERLAP_JSON v1` document (pinned in `docs/result-schemas/merge-overlap-json.md`):

```json
{"schema_version":1,"pr":1157,"repo":"vikashruhilgit/loomwright","base":"main","state":"conflict",
 "policy":{"mode":"warn","source":"default"},
 "waves":[{"parent_run_id":"automate-2026-12-09-005520","primary":"/…","found_by":"index"}],
 "lanes":[{"lane":"L6","run":"automate-2026-12-09-005520","pr":"https://github.com/…/pull/1155",
           "shared":["loomwright/scripts/automate-lanes.sh","…"],"regenerated":[],"conflict":"yes"}],
 "unreadable":[], "stale":[]}
```

- `state` is `clear`, `overlap`, `conflict`, `unreadable` or `no_live_wave`. `conflict` is an overlap where at least one lane reads `conflict: yes`. Each lane entry also lists its `regenerated` paths apart from `shared`.
- `unreadable` means the PR's files or the index could not be read, or the budget ran out. One lane whose scope can't be read is listed under `unreadable` with its reason, and the rest are still compared. Exit 0 for every state; exit 1 only on usage.
- `policy` is the strictest mode among the live waves' projects (Part D), with `source` `config` or `default`.

### Part D: the policy, per project

- One key in the primary's `.supervisor/config.json`: `"merge_overlap": "warn" | "refuse" | "off"`. Missing means `warn`. Any other value reads `warn`, and the output says the value was not understood.
- The wave being protected owns the policy: the check reads it from each live wave's index entry (a copy of the primary's value), so it does not matter which checkout does the merge.
- **What each mode does:**
  - `warn`: any shared file, and any `conflict: unknown`, is shown, and the merge goes on.
  - `refuse`: only a `complex` conflict refuses (amended, above). A `simple` conflict, or a shared file with `no` or `unknown`, is shown as under `warn`. Refusing on `unknown` would block every PR that shares a file with a held lane for hours, and owners would turn the guard off.
  - `off`: nothing is checked.
- One writer: `automate-lanes.sh merge-overlap-policy set <warn|refuse|off> --root <primary> --owner-command '<cmd>'`, which writes the config key and the live index entry together. With no owner command it exits 3 `BLOCKED`, as `automate-hold.sh` does. No agent sets it on its own (Studio invariant 1).

### Part E: where it runs

1. **A guard on `gh pr merge` in any Claude Code session** (`guard-merge-overlap.sh`, `PreToolUse[Bash]`). This is what would have caught both merges in §1. It runs `merge-overlap <pr>` on a `gh pr merge` command line (and on `gh api …/pulls/<n>/merge` with `-X PUT`). It runs as a plugin hook, read-only, so it is not a Bash call that Studio's coordinator command policy has to allow (that policy is tight in lane and coordinator sessions), and its time budget keeps it from stalling a drain.
   - `off`, `clear`, `no_live_wave`: allow, silently.
   - `warn` with an overlap: allow, and put the overlap lines in front of the session and the owner (the hook's context and message output) so the merger sees which lane and files are at risk before going on.
   - `refuse` with a `complex` conflict (amended, above): deny, with the overlap lines and the ways to go ahead in the reason: wait for the wave, set the project's policy to `warn`, or re-run the merge with `LOOMWRIGHT_MERGE_OVERLAP_ACCEPT=<pr>` in the command, which records `merge-overlap: owner accepted PR #<n> over L<k>` on the coordinator run file. A shared file without a known conflict under `refuse` is shown as under `warn`.
   - **Fail mode, per Loomwright's bimodal rule:** an `unknown` conflict verdict is never a failure: it warns. Only the check itself failing (the index or the PR's files unreadable, the budget run out) is a failure. Under `warn` it allows and says `merge-overlap could not check: <why>` (fail SAFE, never silent). Under `refuse` it denies with that reason (fail CLOSED). The hook carries `"onFailure": "block"` only under `refuse`, and never `|| true` while it can deny.
   - **PR text is data (invariant 3, added 2026-12-12 after #440's review).** The overlap lines carry the PR's file paths, which its author chose, and the model quotes `additionalContext` verbatim. So overlap paths reach a model only inside an untrusted-data wrapper: everything bound for the model (`additionalContext`, a deny's reason) carries them inside one `<untrusted-data source="merge-overlap">` block, with `&`, `<` and `>` escaped so an embedded closing tag cannot end the block early. Control characters and newlines inside a path are replaced, so a path can't forge a line of its own, and each path is capped at 200 characters. `systemMessage` reaches only the owner and stays plain text, cleaned the same way. The same rule holds wherever else overlap paths reach a model: the gate's park and progress lines (E.2), which the driver's model reads; `/janitor`'s open-PR rows (E.3), which its session reads; and the after-merge "main moved under L<k>" line (E.5), which a resuming lane or the coordinator reads, since its paths come from PRs someone else merged. On the Studio side, `kernel_automate_merge_check`'s answer carries the lanes' paths to the calling session's model, so it sanitizes in two named steps, since `wrapUntrusted` alone only defuses the wrapper tag: first, parsing Loomwright's document (`kernel/src/loomwright/merge-overlap.ts`, its `line()` helper; the file arrives with Studio PR [#454](https://github.com/vikashruhilgit/loomwright-studio/pull/454), not merged yet) replaces every control character and newline in a path with a space, so a path is one line with no control byte; then the park detail and `overlap.lanes` are capped at 200 characters a path and go through the kernel's own `wrapUntrusted` (the same wrapper every prompt uses), which defuses any `untrusted-data` tag inside, so an embedded closing tag can't end the block; the cockpit's routes and the Lanes page keep the structured facts, which no model reads.
   - **Verified 2026-12-12 (Claude Code 2.1.333):** an exit-0 allow output with `additionalContext` and a top-level `systemMessage`, and no `permissionDecision`, lets the merge run, shows the text to the model and shows `PreToolUse:Bash says: <text>` to the owner (`docs/OPEN_QUESTIONS.md`, D80). `warn` uses that shape. It is pinned in Loomwright's `docs/HOOKS.md` with a fixture.
2. **The `--auto-merge` / `--merge-parked` gate** (`gate-eval`). A sequential run's merge into a base that a parallel wave also builds on is the same risk. `gate-eval` reads `merge-overlap --json` itself (the gate stays self-resolving). Under `refuse` a `complex` conflict parks `merge_overlap`, and so does a check that failed. Otherwise it records one Progress line and goes on. This adds no override to conditions 6 and 7, and no new merge executor.
3. **`/janitor`:** a report-only row per open PR into a live wave's base that overlaps a live lane (`open PR #<n> overlaps L<k>: <files>`), and a row per stale live-wave index entry (remove through its guarded helper, after D71's check).
4. **The review drain** (`/review-pr`): no change. It never merges, so it has no merge to warn about.
5. **After the merge, for every merge path.** A merge from GitHub's web UI, the mobile app or a terminal without the plugin never passes the hook. So the lane side checks too: when `wave-build` stops on `merge_conflict`, and when a lane's drain or settle path parks on a conflict or a moved base, they run `merge-overlap --landed <lane>`. It lists the PRs merged into the base since the lane's merge-base (`gh api` on the base's merge commits, within the same budget) and their shared files with the lane. The park then reads `main moved under L6: #1157 shared automate-lanes.sh, …` instead of a bare conflict. This is a report on the park line, not a repair.

### Acceptance tests

- **The evidence case as a fixture:** a wave with L5 and L6 whose scopes hold the §1 files. `merge-overlap` on a PR with #1157's file list reports both lanes, their PRs and the shared files. With merge-tree, it reports `conflict: yes` for a lane whose head edits the same lines.
- A PR that shares only `changelog.d/` files with a lane is `clear`.
- A lane PR or wave PR of the live run is skipped. So is the lane whose own PR is being merged.
- A wave on another base branch is not counted.
- A session in a second clone finds the wave through the index alone. With the index entry removed, it finds it through `--root`. With neither, it prints `no live wave`.
- A stale index entry (primary gone, or run done) is listed under `stale` and never as live.
- A lane whose Touches can't be read makes the state `unreadable`, never `clear`.
- The guard: `warn` with an overlap allows and prints the overlap. `refuse` with a `complex` conflict denies with the ways to go ahead, and with a `simple` one allows and prints its size. `refuse` with only shared files, or with `conflict: unknown` (a held lane), allows and prints the overlap. `refuse` with the check failing denies. `warn` with the check failing allows and says it could not check. `off` allows silently. `LOOMWRIGHT_MERGE_OVERLAP_ACCEPT=<n>` allows and records the line. A check slower than the budget reads `unreadable`, never hangs.
- A shared path in `.agent/generated-files.tsv` is reported `regenerated at wave-build` and never makes the state `overlap`. Without that table it is compared as usual.
- A held lane whose saved brief plans a file outside its Touches overlaps a PR that touches that file.
- A wave PR rebuilt under a new `-r<k>` branch is still skipped, because the index records its number.
- An index entry whose lane paths are all gone, or whose run is done, is `stale`. A lane in a live entry whose path is gone is not counted.
- `--landed <lane>` names the PRs merged since the lane's merge-base and their shared files. The `wave-build` `merge_conflict` stop and a drain's conflict park carry that line.
- `gate-eval` under `refuse` parks `merge_overlap` on a `complex` conflict or a failed check. With shared files only, it merges and records the line. A caller's `ctx.json` carrying an overlap verdict is refused as a gate-owned key.
- The policy writer refuses without an owner command (exit 3). An unknown stored value reads `warn` and says so.
- `lane-status --json` goldens gain `scope` and nothing else changes.
- **PR text is data (invariant 3):** a crafted path holding `</untrusted-data>`, a newline followed by an instruction-like line, a control character and a tail past 200 characters, put through every model-facing surface (the guard's `additionalContext` and deny reason, the gate's park and progress lines, the after-merge line, `/janitor`'s open-PR row and Studio's `kernel_automate_merge_check` answer), stays inside exactly one untrusted-data block: its closing tag escaped, no line of its own, no control byte, cut at 200. With the escaping removed, the test fails.

### Not in scope

- Stopping a merge made in GitHub's web UI, or by a tool that doesn't load the plugin. Nothing local runs at that moment, and a GitHub-side check can't see local lanes. Part E.5 names such a merge on the lane's park afterwards.
- Rebasing or repairing a lane after a merge (the owner's fix, then #1158's settle path).
- A semantic overlap (a PR that changes a function a lane calls, in a file the lane doesn't touch). The check is by file, like every other lane overlap check.

---

## 4. The Studio side

Studio calls and shows Loomwright's check. It computes no overlap itself.

- **The kernel** reads `merge-overlap --json` when the active install declares `MERGE_OVERLAP_JSON v1` in `capabilities.json`, always passing `--root` for each of its own live runs' primaries, so a Studio-driven wave is found even without the index. Without the declaration, nothing is shown, and the Lanes page says so once ("this Loomwright doesn't check merges against lanes; update to …").
- **The Lanes page:** each live lane shows its files (from `lanes[].scope`) and, on a slow timer, any open PR into the base that overlaps it: `PR #1157 (not in this wave) shares 4 files with L6: …, conflict: yes`. The open PRs are listed through Studio's existing GitHub read (connector optional, invariant 5). With no GitHub connector, the row says the open PRs can't be read.
- **The merge surfaces:**
  - `kernel_automate_merge_check` (`merge-check.ts`) adds `merge_overlap` to its reasons. Under `refuse` a `complex` conflict (or a failed check) answers `park: merge_overlap`. Otherwise it answers `go` and carries the overlap.
  - The merge approval card shows an "Overlaps live lanes" row with the lanes, PRs and files, or "No live lane shares a file", or "Couldn't check: <why>". Approving still only lets Loomwright's gate run (invariant 4).
- **The policy setting:** the project's settings page shows "When a merge overlaps a live lane: Warn (default) / Refuse / Off". Saving calls Loomwright's writer with the owner's own command (as D70's hold rule does). Wright or the Manager may propose a value only as a visible draft.

---

## 5. Questions for the owner

1. **What does `refuse` act on?** *Answered, then amended: only a `complex` conflict (the amendment above).* Recommended at first, as the run watcher argued: only a real git conflict (`conflict: yes`). Shared files and `unknown` warn under every mode. A held lane is always `unknown`, so refusing on `unknown` would block every PR that shares a file with a held lane for hours. The other choice is any shared file, which is simpler but would refuse often in a wave like this one.
2. **Build order?** Recommended: Loomwright Parts A to E.1 in one PR (the guard is what would have stopped §1), then E.2, E.3 and E.5, then Studio's PR. Part C's generated-file rule reads #1167's table, so it lands after #1167 or treats a missing table as "compare everything".
