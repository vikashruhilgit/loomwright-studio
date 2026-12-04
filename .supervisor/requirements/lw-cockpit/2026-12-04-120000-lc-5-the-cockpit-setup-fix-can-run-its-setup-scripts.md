# lc-5 — The cockpit's setup fix can run its setup scripts

**As the** owner,
**I want** a readiness check's "Open setup" fix to actually set things up when I run it,
**so that** a run that says `done` really changed what it says it changed, and a fix that cannot work is never offered as one that can.

## Why
Observed live on 2026-12-04 (`docs/evidence/lc-2-cockpit-engine.md` §"Base branch"). The kernel and app were built from `main` at `2bbcfe6`, and a fresh clone of loomwright-studio was saved as a workspace:
- Readiness read `base_branch` `missing`, and its "Open setup" fix opened the `setup` card with `base-branch` in Args.
- In Ask, Run raised approval card 80, and the owner approved it once.
- Run 1 ended `done`, session 305, $0.44. The session reported "nothing was changed … `bash …/setup-base-branch.sh status` was refused with `bash_prefix_not_allowed`". `.supervisor/config.json` was still absent.

The cause is in `kernel/src/loomwright/action-policy.ts`. `setup` is a `local-write` command, but `COCKPIT_LOCAL_WRITE_SCRIPTS` admits none of its scripts. Its comment says `setup` "names none", because the hand grep matched only `scripts/<name>.sh` paths, and 18.3.0's `commands/setup.md` names its scripts bare: `setup-base-branch.sh`, `setup-memory.sh`, `setup-routing.sh`, `setup-statusline.sh`, `seed-rules.sh`, `add-rule.sh`, `send-webhook.sh`, `set-otel-resource-attrs.sh`. The forced-Manual guard `COCKPIT_COMMAND_SCRIPT_NEEDS` lists only `janitor`, so `setup` is neither admitted nor forced Manual. Every readiness "Open setup" fix (`base_branch`, `setup:base-branch`, `setup:providers-routing`, `setup:statusline`) leads to a run that spends tokens and changes nothing.

## Acceptance criteria
1. Given a fresh clone with no `.supervisor/config.json`, when the owner runs the `setup` action with `base-branch` from the cockpit (in Ask, after approving once), then the run's session may call the setup scripts its module needs, `.supervisor/config.json` gains `.base_branch`, the run ends `done`, and readiness then reads `base_branch` `ok` by itself.
2. Given the pinned Loomwright version, a kernel test reads each cockpit-runnable command's `commands/<name>.md` from the fixture install, matching script names both as `scripts/<name>.sh` and bare `<name>.sh`. Every script it names is either admitted by that command's cockpit policy or listed in `COCKPIT_COMMAND_SCRIPT_NEEDS`, so a missed script fails CI instead of failing a live run.
3. Any setup script the owner decides the cockpit should not run is listed in `COCKPIT_COMMAND_SCRIPT_NEEDS`. A readiness fix whose action is then forced Manual (`policy_blocked`) shows a plain Manual step naming the command to run. It never offers a run that cannot complete.
4. A command run whose session reports it changed nothing because a call was denied does not read as a plain `done` on the card. The outcome says the run was blocked and names the denied call. (How it's shown is the owner's call: a distinct status, or `done` with a blocked marker.)

## Non-goals
- Admitting `janitor-report.sh` or `proc-registry.sh`. Those stay out (lc-2).
- Changing Loomwright's setup command.

## Owner decisions
- (open) Which setup modules the cockpit may run. `base-branch`, `routing` and `statusline` write only the project's `.supervisor/config.json` or its own status-line setting. `seed-rules`/`add-rule` write `.agent/rules/`, `send-webhook` sends outward, and `set-otel-resource-attrs` writes telemetry config. The PO default is to admit the four config writers and force the rest Manual.
- (open) AC4's status shape.

## Priority: MVP
Readiness is the owner's onboarding path, and today its main fix silently does nothing.

## Validation (must pass before merge)
1. **Static — kernel tests:** `cd kernel && npm ci && npm test`, including the AC2 needs-coverage test against the 18.3.0 fixture.
2. **Running system — the installed app:** repeat the 2026-12-04 walk on a fresh clone: `base_branch` `missing`, "Open setup", run in Ask, approve once, then `ok`. Record the run, its session and `.supervisor/config.json` in `docs/evidence/`.

## Depends on
none

## Touches
kernel/src/loomwright/action-policy.ts
kernel/src/loomwright/actions.ts
kernel/test/loomwright-actions.test.ts
kernel/test/fixtures/loomwright/
docs/architecture/loomwright-cockpit.md
docs/evidence/

## Status: pending

<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-12-04T14:08:49Z
- **Brief:** unknown
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/366
