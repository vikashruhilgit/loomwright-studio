# lc-2: the Loomwright cockpit engine (host-mode probe and live walk)

Story: `2026-12-03-lc-2-loomwright-cockpit-engine`, acceptance criteria AC1 (the host-mode probe) and AC14 (the live walk).

Everything here was observed on 2026-12-03 against the active Loomwright 18.3.0 install (`/Users/<name>/.claude/plugins/cache/atelier/loomwright/18.3.0`). The checkouts were fresh clones of `vikashruhilgit/loomwright-studio` at `b040e7b`, made under the session scratch dir in `/private/tmp`, which is outside the folders macOS protects (D31). The one exception is the `setup-providers.sh check` run under AC1, observed on 2026-12-04 on a fresh clone at `2bbcfe6` under `~/studio-work` (also outside the protected folders), as its own paragraph says. No step spent Claude tokens. No step touched a `vendsy/*` repo. Every script ran under a bounded timeout. The home directory is written `/Users/<name>` and the scratch dir `<scratch>`.

Verdict:

- **AC1: observed.** `setup-providers.sh check`, `owner-pending` on 2026-12-03, was run on 2026-12-04 (see below).
- **AC14: partly observed.** The probe, the refresh with its overview counts, and the readiness check's `missing` then `ok` were observed. The two `owner-pending` steps were walked live on 2026-12-04. `/loomwright:backlog` in Auto passed. The base branch fixed through the cockpit's own setup action **failed**: the run reports `done`, but its session is denied the setup script, so nothing changes (filed as lc-5). One step, the Ask run of a janitor row, is **unreachable under the 18.3.0 pin** and is not claimed done; the section below says why and what unblocks it.

## AC1: the host-mode probe

A probe script (not committed) ran each pinned 18.3.0 report and each setup status script twice in the clone: once plain, and once with the contract's host switch (`LOOMWRIGHT_HOST_MODE=1`, `LOOMWRIGHT_HOST_STATE_DIR=<scratch>/probe/out/host-state`, read from the install's `capabilities.json` `host_switch`). Each run used the exact script and args the pinned contract declares (`kernel/src/loomwright/cockpit-contract.ts`) or that readiness runs (`PINNED_SETUP_STATUS` in `kernel/src/loomwright/readiness.ts`). The cwd was the clone and the timeout was 900 s (`perl -e 'alarm 900; exec …'`). Around each run the probe recorded:

- `git status --porcelain` before and after;
- `git status --porcelain --ignored` before and after;
- every file in the clone (outside `.git`) newer than a marker touched just before the run.

| Script (args) | Mode | Exit | Time | Output shape | `--porcelain` before / after | `--ignored` | Files written | host_mode_safe |
|---|---|---|---|---|---|---|---|---|
| `automate-helpers.sh backlog --json` (backlog) | plain | 1 | 0.1 s | empty stdout; stderr `backlog: no .supervisor/requirements/ under the root` | 0 / 0 lines, same | same | none | true |
| | host | 1 | 0.1 s | same | 0 / 0, same | same | none | |
| `janitor-report.sh --json` (janitor) | plain | 0 | 50.6 s | JSON object: `generated_at, groups, primary, schema_version, summary`; `summary` = `{"rows":25,"actionable":1,"by_action":{"reap":1}}` | 0 / 0, same | same | none | true |
| | host | 0 | 51.1 s | same | 0 / 0, same | same | none | |
| `build-feature-scorecard.sh --json` (feature-scorecard) | plain | 0 | 0.7 s | JSON object: `error, features, needs_emitter, schema_version, since, status, unregistered`; `"status":"ok","error":null` | 0 / 0, same | same | none | true |
| | host | 0 | 0.7 s | same | 0 / 0, same | same | none | |
| `curation-status.sh status --json` (curation-status) | plain | 0 | 0.8 s | JSON object: `commands, jq, schema_version, thresholds_unvalidated` | 0 / 0, same | same | none | true |
| | host | 0 | 0.7 s | same | 0 / 0, same | same | none | |
| `machine-load.sh --json` (machine-load) | plain | 0 | 0.0 s | JSON object: `busy_at, cpus, load1, load_per_cpu, mem_pressure, mem_source, overloaded_at, state` | 0 / 0, same | same | none | true |
| | host | 0 | 0.0 s | same | 0 / 0, same | same | none | |
| `build-loop-evidence.sh --jsonl` (loop-evidence) | plain | 0 | 0.0 s | JSONL, 2 lines: `{heal_signal_trend, rubric_column, type}`, `{notes, type}` | 0 / 0, same | same | none | true |
| | host | 0 | 0.0 s | same | 0 / 0, same | same | none | |
| `setup-base-branch.sh status` | plain | 0 | 1.1 s | text, 4 lines; `config .base_branch: absent (no config.json)` | 0 / 0, same | same | none | true |
| | host | 0 | 1.3 s | same | 0 / 0, same | same | none | |
| `setup-memory.sh check` | plain | 0 | 0.4 s | text, 77 lines; `Memory readiness: configured` | 0 / 0, same | same | none | true |
| | host | 0 | 0.3 s | same | 0 / 0, same | same | none | |
| `setup-routing.sh status` | plain | 0 | 0.8 s | text, 26 lines; `config .routing: absent (no config.json)` | 0 / 0, same | same | none | true |
| | host | 0 | 0.8 s | same | 0 / 0, same | same | none | |
| `setup-statusline.sh check` | plain | 0 | 0.0 s | text, 8 lines; reads `~/.claude/settings.json` (outside the checkout) | 0 / 0, same | same | none | true |
| | host | 0 | 0.0 s | same | 0 / 0, same | same | none | |
| `setup-providers.sh check` | plain | 0 | 3 s | text, 21 lines: one row per provider (claude, codex, copilot, cursor, gemini, grok), each `=> not usable` with its reason | 0 / 0, same | same | none | true |
| | host | 0 | 3 s | same; only the `date:` line differs | 0 / 0, same | same | none | |

The host-state dir was still empty after every host-mode run. No script wrote to it or to the checkout.

What the probe changed in the kernel:

- **No writer was found, so the set of probe-found unsafe reports stays empty.** `HOST_MODE_UNSAFE_REPORTS["18.3.0"]` in `kernel/src/loomwright/reports.ts` is `[]`. The mechanism is pinned in `kernel/test/loomwright-reports.test.ts`: the set is frozen, and a report named in it for the install's version is skipped (`host_mode_unsafe`) and never run, while other versions are unaffected. There is no unsafe report to name for the owner's Loomwright side.
- **A good feature-scorecard run prints `"error": null`.** The engine read any top-level `error` key as a failure, so it recorded every good run as `report error: null`. `parseReportOutput` now treats only a non-null `error` as a report error, pinned in `loomwright-reports.test.ts`.
- **backlog exits 1 on a checkout with no `.supervisor/requirements/`.** This repo gitignores `.supervisor/`, so a fresh clone has none. That is the report's own answer, not a write. The engine records it as `failed` with the stderr line as the reason, and the run in the walk below that has the folder reads backlog `ok`.

**Run 2026-12-04** on a fresh clone of `main` at `2bbcfe6` under `~/studio-work`, plain and then with `LOOMWRIGHT_HOST_MODE=1 LOOMWRIGHT_HOST_STATE_DIR=<scratch>/lc2-state`. Both exited 0 in 3 s. `git status --porcelain --ignored` was the same before and after, and the host-state dir stayed empty. The two outputs differ only in their `date:` line. No provider was usable on this machine: `claude` and `grok` read `not_logged_in` in the isolated HOME, `cursor` reads `not_logged_in_isolated (ok in your shell)`, and `codex`, `copilot` and `gemini` aren't installed. So no headless smoke and no permission probe ran, and no tokens were spent. **Honest limit:** the smoke and permission-probe paths, the only ones that make a model call, were not exercised. They write only under a `mktemp -d` dir and an isolated HOME, never the checkout, as the script's own header says, so `host_mode_safe: true` holds for the checkout. A machine with a provider logged in would cover those paths as well.

The earlier recipe, kept for that rerun:

`setup-providers.sh check` starts each provider's CLI headless to test it, which can spend tokens. Readiness never runs it (`setup:providers` reads `unknown`, "not run"). To close it:

1. `git clone https://github.com/vikashruhilgit/loomwright-studio.git /tmp/lc2-providers && cd /tmp/lc2-providers`
2. `git status --porcelain --ignored > /tmp/before.txt`
3. `time bash ~/.claude/plugins/cache/atelier/loomwright/18.3.0/scripts/setup-providers.sh check`, then again with `LOOMWRIGHT_HOST_MODE=1 LOOMWRIGHT_HOST_STATE_DIR=/tmp/lc2-state` in front.
4. `git status --porcelain --ignored | diff /tmp/before.txt -`. Record the output shape and the time here, plus whether anything changed. A change means it is `host_mode_safe: false`.

## AC14: the live walk

The walk drove the built engine in process, not a running daemon. The kernel was built from this branch (`node scripts/build.mjs --out-dir <scratch>/kdist2`). A script (not committed) then imported the build and called the real route handlers: `POST /workspaces`, `POST /loomwright/workspaces/:id/refresh`, `GET /loomwright/overview`, `GET /loomwright/workspaces/:id` and `POST /loomwright/workspaces/:id/readiness`. It used a fresh data dir and the real 18.3.0 install, `gh` and git. Its session manager refuses every start, so no session could run and no token could be spent. That is why every session step below is `owner-pending`.

### A save, a refresh and the overview (observed)

On a fresh clone (`<scratch>/walk2-clone`, no `.supervisor/` at all):

```
git status --porcelain --ignored before (lines): 0
POST /workspaces answered in ms: 3
readiness right after the save: {"running":true,"result":null}
POST refresh answered in ms: 8
POST refresh: {"status":200,"body":{"workspace_id":1,"started":["backlog","janitor","feature-scorecard","curation-status","machine-load","loop-evidence"],"joined":[],"skipped":[]}}
all reports finished and readiness done after s: 60
report backlog: {"status":"failed","reason":"exit 1: backlog: no .supervisor/requirements/ under the root","age_seconds":60,"has_result":false}
report janitor: {"status":"ok","reason":null,"age_seconds":0,"has_result":true}
signal hits: [{"id":"janitor-actionable","resolve":{"action":"janitor-act","args":[]},"source":"pinned"}]
janitor /summary/actionable: 1
readiness base_branch: {"state":"missing","evidence":"no .supervisor/config.json, so no base branch is pinned","fix":{"kind":"action","action":"setup","args":["base-branch"],"step":"Run Loomwright's setup for base-branch in this project."}}
readiness reports_first_run: {"state":"partial","evidence":"5 of 6 reports ran ok; backlog failed (exit 1: backlog: no .supervisor/requirements/ under the root)", …}
git status --porcelain --ignored after == before: true
```

The save answered in 3 ms while readiness still ran in the background (AC11). The refresh answered in 8 ms and the reports ran after it.

The same clone with an empty `.supervisor/requirements/` added, so that backlog runs, and a new data dir:

```
git status --porcelain --ignored before (lines): 1          (the "!! .supervisor/" line)
report backlog: {"status":"ok","reason":null,"age_seconds":56,"has_result":true}
janitor /summary/actionable: 1
backlog /totals/follow_up: 0
readiness reports_first_run: {"state":"ok","evidence":"all 6 reports ran: backlog, janitor, feature-scorecard, curation-status, machine-load, loop-evidence","fix":null}
git status --porcelain --ignored after == before: true
```

The overview showed janitor's actionable count (1) and backlog's follow-up count (0) with `git status` unchanged.

**Found by an earlier walk and fixed here.** The first walk, on a build before the fix, read `reports_first_run` as `4 of 6 reports ran ok; …; janitor has not run`. The cause was the check's refresh condition: it refreshed only when no report row existed. Five reports had finished, so it never waited for janitor, which was still on its 50 s first run. The check now waits for every report that never ran or is running now: it joins a running one and never starts it twice. `kernel/test/loomwright-readiness.test.ts` pins this with a deterministic test, where janitor finishes only after readiness has asked to wait. The test fails under each of two mutations: dropping the "running now" clause, and not awaiting the refresh. The two walks above are on the fixed build.

### Base branch: `missing`, then `ok` (observed by hand; the cockpit's own fix FAILS, 2026-12-04)

`base_branch` read `missing` on the fresh clone, with the fix `{kind: "action", action: "setup", args: ["base-branch"]}`. Loomwright's own setup script then set it by hand, and an on-demand re-run read `ok`:

```
setup-base-branch.sh set main (by hand): set: applied (created <scratch>/walk2-clone/.supervisor/config.json)
POST readiness: {"status":200,"joined":false,"running":true}
readiness base_branch after the fix: {"state":"ok","evidence":"base branch main is pinned"}
```

The re-run after a fix action's end, which is the automatic path, is pinned by `loomwright-readiness.test.ts` ("when a fix action's run ends, readiness runs again"). Running the fix through the cockpit, as the `setup` action, starts a Loomwright session and was not done. `owner-pending`:

1. Run the kernel (`studio` daemon) with this branch, and save a fresh clone outside `~/Documents` as a workspace in the app.
2. In the cockpit, open that workspace's readiness. `base_branch` reads `missing` with the fix "Run Loomwright's setup for base-branch in this project."
3. Start the fix in its mode (Manual answers a plain step; Ask or Auto starts the `setup base-branch` run). This spends tokens.
4. When the run ends, readiness runs again by itself. Record here that `base_branch` reads `ok` and that `GET /loomwright/action-runs/:id` shows the run `done`.

**Walked 2026-12-04: the cockpit's fix does not work.** Kernel and app were built from `main` at `2bbcfe6`, with a fresh clone at `7682520a` under `~/studio-work` saved as a workspace. Readiness read `base_branch` `missing` with "Open setup", and the link opened the `setup` card with `base-branch` in Args. With `setup` in Ask, Run raised approval card 80 (`Loomwright setup in loomwright-studio`, effect `local-write`), and the owner approved it once. Run 1 then ended with status `done`, session 305 (`claude-opus-5-5`, $0.44), but the session changed nothing:

```
completed: I couldn't check your base branch, and nothing was changed. A permission rule in this session blocks the setup script from running. The command `bash …/setup-base-branch.sh status` was refused with `bash_prefix_not_allowed`.
```

`.supervisor/config.json` was still absent afterwards, and readiness still read "5 of 11 ready".

**Cause.** `setup` is a `local-write` command, but `COCKPIT_LOCAL_WRITE_SCRIPTS` (`kernel/src/loomwright/action-policy.ts`) admits none of its scripts. The comment there says "`capability-check` and `setup` name none". It came from `grep -ohE 'scripts/[A-Za-z0-9_.-]+\.sh' commands/<name>.md`, but 18.3.0's `commands/setup.md` names its scripts bare: `setup-base-branch.sh`, `setup-memory.sh`, `setup-routing.sh`, `setup-statusline.sh`, `seed-rules.sh`, `add-rule.sh`, `send-webhook.sh`, `set-otel-resource-attrs.sh`. The "a policy that leaves out a needed script is forced Manual" guard (`COCKPIT_COMMAND_SCRIPT_NEEDS`) lists only `janitor`. So `setup` is neither admitted nor forced Manual: every readiness "Open setup" fix leads to a run that spends tokens, changes nothing and reports `done`. It is filed as `.supervisor/requirements/lw-cockpit/2026-12-04-120000-lc-5-the-cockpit-setup-fix-can-run-its-setup-scripts.md`.

### One janitor row in Ask (unreachable under the 18.3.0 pin)

AC14 asks for one janitor row run in Ask: a card, approved once, and the row gone on the next read. This build cannot reach it under Loomwright 18.3.0, and the earlier recipe here could not have succeeded. Both paths to it are closed:

- **The guarded action.** `janitor-act` (`janitor-report.sh act --confirm <ids>`) is `manual_only` in the 18.3.0 pin, so its mode is forced Manual whatever is stored: a start answers a plain step and runs nothing (pinned in `loomwright-actions.test.ts`). That is also where the pinned `janitor-actionable` signal resolves.
- **The `janitor` command.** It would run as a session under the `local-write` cockpit policy. That policy leaves out `janitor-report.sh` (its `act` runs any picked row, a `force-unlock` row included) and `proc-registry.sh` (it runs `eval`), and every other cockpit policy leaves them out too. `commands/janitor.md` in 18.3.0 names only those two scripts (and its own test script), so the session would be denied its first script call and could never complete. The pinned `backlog-stale-runs` signal resolves to this command.

The engine now fails closed on this instead of starting a doomed session. A command whose policy leaves out a script it cannot run without is always Manual, with `forced_manual: "policy_blocked"` in `GET /loomwright/workspaces/:id/modes` and in the start's answer, whose step names the missing scripts (`cockpitBlockedScripts` in `kernel/src/loomwright/action-policy.ts`). So an owner start of `janitor` in Ask or Auto, and the `backlog-stale-runs` signal's start, run nothing: no session, no card, no row. `loomwright-actions.test.ts` pins this ("policy_blocked: …").

What unblocks it, each a Loomwright change outside this PR:

1. Loomwright drops `manual_only` for `janitor-act`. The kernel already runs it through `actJanitor` row by row and refuses a `force-unlock` row. Then the Ask walk is: set `janitor-act` to Ask, start it with `{"input": {"ids": "<row id>"}}`, approve the card `once`, and record that the run ends `done` and the row is gone from janitor's next result (`summary.actionable` 0).
2. Or Loomwright admits a read-only `janitor-report.sh --json` for the command (a separate read entry point the cockpit policy could list) and keeps `act` in the kernel's guarded action. Then `janitor` no longer reads `policy_blocked`, and the Ask walk goes through the command.

Until one of them ships in a pinned or contract-declared version, this AC14 step stays unreachable and is not owner-pending.

**Superseded 2026-12-08 (owner decision, PR #392).** The kernel had read `manual_only` as "never runs from Studio", but contract v2 defines it as "Only the owner may start it". The owner chose the contract's meaning. An owner's own start of a `manual_only` action, such as the Cleanup tab's Run on a janitor row, now runs at once through `actJanitor`: the press is the consent, a fresh read comes first, and a `force-unlock` row is still refused. Wright's start answers the Manual step, a signal start runs nothing, the mode stays locked, and it never runs from a card or in Auto. The `janitor` command card points to the Cleanup tab (`handled_by`).

### `/loomwright:backlog` in Auto (observed 2026-12-04)

This spends tokens.

1. With the kernel running, set the `backlog` command to Auto for the workspace: `PUT /loomwright/workspaces/:id/modes` with `{"action": "backlog", "mode": "auto"}`.
2. Start it from the cockpit: `POST /loomwright/workspaces/:id/actions/backlog/start`.
3. Record here the run row (`GET /loomwright/action-runs/:id`, status `done`), its kernel session (the `loomwright_action_started` and `loomwright_action_ended` events, `source: "cockpit"`) and the session's tokens.

**Observed 2026-12-04** on the same build and workspace. The owner set `backlog` to Auto through the card's confirmation (`set_by` `owner`) and pressed Run. Run 2 ran with no args, `started_by owner`, `mode_at_start auto`, no approval. It ended `done` in session 306 (`claude-opus-5-5`, 07:33:53 to 07:37:08 UTC, $0.38 by the SDK's figure; tokens: 10 input, 1,657 output, 59,759 cache-create, 228,708 cache-read). Events 60918 `loomwright_action_started` (`run_id 2`, `action backlog`) and 60963 `loomwright_action_ended` (`status done`) both carry `source: "cockpit"`. Its outcome reports 640 items (232 done, 23 abandoned, 6 open, 5 proposed, 374 follow-up), the same as the report. The screenshot is `docs/evidence/lc-3-loomwright-screen/backlog-auto.png`.

## Reproducing

- Probe: `bash probe.sh <clone> <out>` writes `results.tsv` and the per-run before/after files. The script is in the session scratch dir and is not committed; its loop is described above.
- Walk: `node walk.mjs <kdist> <clone> <dataDir>`, with `<kdist>/node_modules` linked to `kernel/node_modules`. It is also uncommitted.
