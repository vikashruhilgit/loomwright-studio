# The parallel coordinator's commands on Loomwright 18.17.0, decided once (D84)

**Date:** 2026-12-12. **Install read:** `~/.claude/plugins/cache/atelier/loomwright/18.17.0`. The files read:
- `skills/automate-loop/lanes.md`;
- `commands/automate.md` and `skills/automate-loop/*.md`;
- `scripts/automate-lanes.sh` (its header and `lanes_main`) and `scripts/automate-lanes.d/{relay,scope,status-read}.sh`;
- `scripts/automate-helpers.sh` `main`.

**Studio policy judged:** `AUTOMATE_PARALLEL_RUN_POLICY` (`kernel/src/automate/launch.ts`) and `COORDINATOR_ALLOWED_SUBCOMMANDS` / `COORDINATOR_DENIED_SUBCOMMANDS` (`kernel/src/sessions/loomwright-scripts.ts`). The gates are the session gate's 25c confinement and the lane-integration gate (`kernel/src/loomwright/lane-integration-gate.ts`).

**Why.** Run automate-2026-12-09-005520 stalled four times. Each stall was one command shape Studio refused. Each fix admitted only the shape that had just failed:
- lane-sampler (#446);
- `git -C <lane> merge` (#448);
- an unlinked relay coordinator (#450);
- `lane-answer` on stdin (this one).

This file decides every shape the protocol can issue, once.

**The done-gate.** `kernel/test/coordinator-wave-replay.test.ts` replays one full wave of the lines below through the real session gate: the SessionManager's PreToolUse hook, under the frozen coordinator policy pinned to its run. Any deny fails it. A second case replays the refused rows and expects a deny for each.

`<H>` is `bash <install>/scripts/automate-helpers.sh`, `<L>` is `bash <install>/scripts/automate-lanes.sh`, and `<S>/x.sh` is `bash <install>/scripts/x.sh`. `<rf>` is the parent run file, `<lane>` a lane directory, and `<cmd>` the owner's command.

## Verdicts

| # | Command, exact shape | Where the protocol issues it | Verdict |
|---|---|---|---|
| 1 | `<H> init-check --parallel N [--auto-merge]` | INIT, refusals first | admitted (helpers' denylist) |
| 2 | `<H> lane-info` | INIT | admitted |
| 3 | `<H> meta-entry`; `<S>/meta-sync.sh pull --branch <b>` | per-wave 1; SessionStart | admitted; `meta-sync.sh push` is also the coordinator's (D60 e) |
| 4 | `<S>/run-lock.sh acquire --owner "automate-lanes:<run>" --session-id "<sid>"` and `release --owner …` | INIT, wave close, parks | admitted; `--force-unlock` refused |
| 5 | `<H> pick-guard <automate_dir>` | §4 start, §6 PICK | admitted |
| 6 | `<H> closeout-others <automate_dir> [--record <rf>]` | per-wave 2 | admitted |
| 7 | `<S>/automate-auto-resume.sh set <rf> pause_after_wave on` | INIT, with `--pause-after-wave` | **was refused (script not listed); now admitted, `set` only.** `fire` and `scan` start `claude` (invariant 2) and stay refused |
| 8 | `<S>/automate-next-step.sh --resume <automate_dir> [--run <id>] --session-id <sid>`; `<rf> --resume`; `<rf> --start pick\|run\|drain --session-id <sid>`; `<rf> --result '<json>' --mode safe --session-id <sid>` | §4 resume; every driver call | admitted under the `automate_run` profile. `--merge-parked`, `--trust-unprotected`, `--auto-merge` and `--mode auto-merge` are refused (D44) |
| 9 | `<L> lane-status <rf> [--verbose] [--json] [--watch] [--inbox [--json]] [--leaks [--snapshot]] [--resources [--json]] [--tokens]`; `lane-status --list [--json] [--root <dir>] [--all]` | per-wave 3, 5, 8; RESUME | admitted |
| 10 | `<H> plan-waves <rf> --max N` | per-wave 4 | admitted. **`<L> plan-waves …` is no `automate-lanes.sh` subcommand** (event 108383: Studio refused it, and LW would have printed its usage). LW names the script in `lanes.md` (LW PR #1170) |
| 11 | `<H> current-wave <rf> --wave <k> --items <i1,i2>` / `--wave null` | per-wave 4, 6, budget park | admitted |
| 12 | `<S>/lane-policy.sh wave-set <rf> <code>=<label> …` | per-wave 4 (owner's answers only) | admitted |
| 13 | `<S>/automate-budget.sh fit --run-file <rf> --run-id <run> --max N --session-log <f> --write -- <items…>` | per-wave 6 | admitted (`fit` only) |
| 14 | `<L> lane-create <rf> <item> <n> --parallel N [--max-tokens T] [--cheap]` | per-wave 6 | admitted |
| 15 | `<L> lane-launch <lane> --owner-command '<cmd>' [--continue \| --resume-run <id> [--owner-note-file <path>]] [--without-gate-optout] [--no-cheap]`; `--host-denied '<reason>'` | per-wave 6, stalls, died, notes | admitted |
| 16 | `<S>/lane-sampler.sh --parent-run-id <run> --parent-pid <digits>` (background) | per-wave 7 | admitted, own run only (#446). `$PPID` is refused |
| 17 | `<L> lane-wait <rf> [--interval S] [--timeout S]` (background) | per-wave 8 | admitted |
| 18 | `<L> lane-answer <lane> <id> --owner-command '<cmd>' --answer '<label>' [--note-file <path>]` and `--answers-file <path>` | relay `awaiting_input` | **LW shape (LW PR #1169)**: Studio admits it unchanged, since it is a plain script call. This is the long-term form |
| 19 | `echo '<JSON>' \| <L> lane-answer <lane> <id\|scope_hold> --owner-command '<cmd>'` | the 18.17.0 relay (stdin only) | **Studio admission now** (event 112425 was refused). It is admitted for the coordinator only, as exactly this shape:<br>- a single-quoted JSON object with an `answers` object and no backslash;<br>- the right side is the coordinator's admitted `automate-lanes.sh` or `automate-helpers.sh` `lane-answer`, not `--deliver-pending` and not a flag answer.<br>Reason `loomwright_lane_answer_stdin`. It can be dropped once Studio's oldest supported LW carries row 18. The here-string `<<<` (event 112428) stays `bash_unparsed` |
| 20 | `<L> lane-answer <lane> --deliver-pending --owner-command '<cmd>' [--without-gate-optout]` | `answer_pending`, `lane-wait: deliver` | admitted |
| 21 | `<L> lane-answer <lane> scope_hold --owner-command '<cmd>' --answer '<label>' [--via <client>]` (row 19's stdin form on 18.17.0) | 8a, the owner's re-gate answer | as rows 18 and 19. The kernel's own card answer (#447) runs it itself, outside the session gate |
| 22 | `<L> lane-scope-check <lane\|L<n>>` | 8a | admitted (read-only). With LW PR #1170, a serialized lane's first line is `waiting — … no owner question …` |
| 23 | `<L> lane-scope-decide <lane> continue\|serialize\|defer\|drop\|revise [--after L<m>] [--gate AUT-OVERLAP\|LP-SCOPE\|AUT-DRIFT]… [--owner-command '<cmd>']` | 8a, `no_pr_stop` | admitted |
| 24 | the integrate merge `lane-scope-decide … serialize` prints: `git -C <lane> merge --no-ff <40-hex sha> -m "<msg>"` | 8a Serialize, once the other lane reads `ready_for_release` | **Studio admission (#448)**: exactly this shape, in a live lane of a run this session coordinates (D82). LW keeps printing the merge rather than running it. Its AG6 invariant (no lane subcommand merges) stays: reopening it is LW's call, and the printed line is already one plain command. On 18.17.0 the printed form is a bare `git merge …` "in `<lane>`", so coordinators chain `cd <lane> && git merge … 2>&1 \| tail` first, every time, and are refused (events 111967, 112263, 112543) before retrying with `git -C`. **Fixed at the source in LW #1170**: the line is printed as `git -C <lane> merge --no-ff <sha> -m "<msg>"`, with "run the next line as it is (one command, no cd, no pipe)", and 8a says the same. Studio keeps refusing the chain |
| 25 | `<H> lane-drain-check <lane>` | single-lane park | admitted |
| 26 | `<H> lane-convert-ready <lane>` | step 9 and 10 | admitted |
| 27 | `<H> lane-remove <lane> [--stop] [--abandon]` / `<L> lane-remove …` | `gone` lane, abandon | admitted |
| 28 | `<S>/automate-wave.sh wave-build <rf> [--wave-branch <name>]` (background); `<H> wave-build …` | step 9 | admitted. Its push and PR open go without a card (D60 e) |
| 29 | `<L> wave-plan <rf> [--wave-branch <name>]` | step 9 fallback | admitted (read-only) |
| 30 | `<H> fleet-closeout <rf>` / `<L> fleet-closeout <rf>` | step 10 | admitted |
| 31 | `<H> trail-pr <rf> --reason skipped\|done`; `<S>/automate-trail.sh sweep` (dry) | drop, run end; fleet-closeout 6 | admitted |
| 32 | `<H> closeout <rf> <item> <pr> --no-trail`, `finalize-empty <rf> [--no-trail]` | inside `lane-convert-ready` | not the coordinator's own call (the script runs them). Admitted via the helpers anyway |
| 33 | `<H> current-set <rf> --pause-reason budget_deferred\|token_ceiling …`, `queue-checkoff …`, `progress-append …` | budget and ceiling parks | admitted |
| 34 | `<H> gate-eval …` | never the coordinator's | **refused** (the plugin's one `gh pr merge`, D40) |
| 35 | `phase-launch` / `phase-answer` / `phase-wait` / `phase-check` / `relay-hook` | a lane's own, never the coordinator's | **refused** |
| 36 | `lane-req-drift` / `lane-req-version` / `lane-req-carry` / `validation-runnable` | not issued by the coordinator protocol (`lane-scope-check` and the lane's GATE call them internally) | refused through `<L>` (not listed). `validation-runnable` is admitted through `<H>`. No change: nothing asks for them |
| 37 | read-only pipes between steps: `grep -n x <rf> \| head`, `cat <f> \| wc -l`, `<L> lane-status <rf> --json \| jq …` | not protocol, but every round (events 112173, 112360) | **Studio admission** (`bash_read_pipeline`), every run policy:<br>- two to four stages joined by a single `\|`;<br>- the first stage is `grep cat ls head tail wc jq` or `bash` (an admitted script call), each later stage is `grep head tail wc jq`;<br>- every stage is allowed by the same policy on its own, confined and railed stage by stage.<br>`tee`, `sort -o`, `xargs`, `sh`, a redirect, `;`, `&&` and `2>&1` stay refused (event 112407 stays refused) |

## The two decisions this file records (D84)

**`lane-answer`'s stdin (row 18 / 19): both. The LW shape is the long-term fix, and Studio admits the 18.17.0 shape now.**
- **Why both.** The wave-3 lanes still run 18.17.0, and L9 will ask questions after its release (`lanes.md` names the SUP-OVERLAP ask). So the coordinator must be able to answer now.
- **Why the LW shape is still preferred.** With `--answer` installed, Studio's admission is dead weight, and the strict gate needs no pipe.

**Read-only pipe noise (row 37): admitted with a reader whitelist, not instructions.**
- **Instructions were tried and failed.** The run prompt's script note (`admittedScriptsNote`) already says "no `;`, `&&`, `|`". Coordinators 505, 509 and 510 piped anyway, in every round.
- **The admission adds no capability.** It allows nothing a stage could not do alone. Every later stage only reads its input, and the rail still reads every word, stage by stage.

## The phantom question (item 5)

Coordinator 509 raised AUT-DRIFT for L9 (card #138) while L9 was waiting on L8 after Serialize. That wait had nothing to answer. Its own transcript (`studio.db` `session_output`, read-only) shows the path it took:
1. `lane-status <rf>` (event 112372) printed `L9  scope_hold …`. The plain line has no wait marker, so it reads exactly like an undecided hold.
2. Step 8a told it to run `lane-scope-check` on a `scope_hold` lane. It printed two overlaps, a `drift — … (unrecorded..c37343b20225)` line and four `widening` lines (event 112380).
3. `lane-status --inbox --json` (event 112385) listed L9 under `questions` with header `scope_wait` and `options: []`. The text said to re-run the serialize "once L8 reads ready_for_release", while L8 already did.
4. 8a maps a `drift` to the AUT-DRIFT question. The coordinator asked it, even noting "L8 is now ready_for_release, L9 was serialized behind it". Managers 506 and 510 then answered questions on it ("continue anyway", then "Revise"). `lane-answer` refused the result, since nothing in it was answerable.

So **Loomwright's output led it there.** The plain line did not name the wait, 8a did not exclude a serialized lane, and the inbox text was not state-aware. The fix is at the source (LW PR #1170):
- a waiting lane's `lane-status` line reads `scope_hold (waits for L8 after Serialize, no owner question: re-run the serialize now | … once L8 reads ready_for_release or closes out)`, and the wait also releases when L8 has already closed out (`awaiting_go`, or `done`), which `lane-scope-decide` now takes like `merged`;
- `--json` carries `scope_wait: {after, ready}`;
- the inbox row says "no owner question" and names the serialize re-run, "now" once L8 reads `ready_for_release`;
- `lane-scope-check` prints a `waiting —` line first;
- 8a says a serialized lane is not re-gated.

On Studio's side, PR #447 (merged) gives a `scope_wait` lane no card, no Manager wake and no "Serialize again" offer: `scopeHoldView` reads it not answerable, waiting for L8, and `question-routing.ts` refuses an answer with "there is nothing to answer". The live #138 case is pinned in `kernel/test/lane-scope-hold.test.ts`. The re-run is the coordinator's mechanical step, under the owner's resume command.

## Merge order

- **LW #1170** touches none of the wave-3 lanes' declared files, and **LW #1169** touches two of L7's (`automate-next-step.sh`, its fresh-phase `then` text, and the `automate-helpers.sh` header), so whichever lands second rebases:
  - L7: `remove.sh`, `automate-helpers.sh`, `automate-next-step.sh`, `per-item-loop.md`, new test parts;
  - L8 #1166: `capabilities.json`, `build-capabilities.sh`, `CAPABILITIES_CONTRACT.md`;
  - L9: plain-language skill, `janitor.md`, `prompt-token-budgets.json`.

  They carry fragments and no bump, so `capabilities.json` and the version lines do not move. They still change the protocol the live coordinator reads, so they **merge after wave 3 merges**.
- **The Studio PR** can merge now. It only widens what the gate admits on 18.17.0, by exact shapes.
