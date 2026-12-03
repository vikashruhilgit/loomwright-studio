# 28a — A disabled Loomwright install never blocks a session

**As the** owner,
**I want** the kernel to pick the Loomwright install that Claude Code actually loads, ignoring one I have disabled,
**so that** keeping a disabled fallback install (or any second marketplace I switched off) never refuses every session, Wright's chat included.

## Why
Phase 8 exit walk, 2026-12-02 (kernel `93d09b1b`, crew `p8-26-1`, sandbox base `c7b28b0`), walk step 1. The first Wright session after the reinstall was refused: `session_refused` `loomwright_not_found` / `ambiguous_install` (events 51524–51526). `~/.claude/plugins/installed_plugins.json` lists two user-scope installs: `loomwright@atelier` 18.3.0 and `loomwright@atelier-local` 18.1.2 (a local clone lw-dev keeps as a fallback since 2026-11-29). `~/.claude/settings.json` has `enabledPlugins: {"loomwright@atelier": true, "loomwright@atelier-local": false}`, and `claude plugin list` reports atelier `✔ enabled`, atelier-local `✘ disabled`, so Claude Code loads exactly one.

Mechanism: `resolveLoomwrightInstall` (`kernel/src/loomwright/active-install.ts`) counts every `loomwright@<marketplace>` entry in `installed_plugins.json` and never reads `enabledPlugins`. A disabled install is still a candidate, two user-scope candidates are `ambiguous_install`, and every session is refused. No test had a disabled second install, so phase 2–8 tests could not see it.

## Owner decisions
- 2026-12-02: "Yes, file 28a" — the walk stops at step 1; nothing is patched by hand (runbook Findings rule); fix, reinstall, re-walk.

## Acceptance criteria
- [ ] Given two user-scope Loomwright installs where `enabledPlugins` in the user settings beside `installed_plugins.json` (`~/.claude/settings.json`) sets one to `false`, when a session resolves its install, then the enabled one is chosen, not `ambiguous_install`.
- [ ] Given a `projectPath`, the effective enabled state of a key follows Claude Code's settings precedence: the project's local settings over its shared project settings over the user settings; only an explicit `false` excludes an install (a key absent everywhere stays a candidate, as today).
- [ ] An install disabled everywhere it applies is `not_installed`, and the message names the installs skipped as disabled.
- [ ] A settings file that exists but is unreadable, not JSON, or has a non-object `enabledPlugins` or a non-boolean value for a `loomwright@…` key fails closed with a new reason `plugin_settings_unreadable` (mapped to `loomwright_not_found`) naming the file; a missing settings file is not an error.
- [ ] A configured `loomwrightPath` still wins over everything, unchanged.
- [ ] Tests cover the exact 2026-12-02 shape (atelier enabled + atelier-local disabled → atelier), all-disabled, project/local override, and each fail-closed case.

## Non-goals
- Changing or uninstalling anyone's plugin installs.
- Re-checking the walk order and D45 lists against Loomwright 18.3.0 (the active install is now 18.3.0, not the 18.1.2 they were probed on); that becomes 28b only if the re-walk shows a mismatch.

## Priority: MVP
Blocks phase 8 walk step 1 (and every later step): no session can start.

### Assumptions
- Defect evidence: observed (events 51524–51526; `installed_plugins.json` and `settings.json` read; `claude plugin list`).
- Absent-means-enabled matches today's behaviour; whether Claude Code treats an installed key missing from `enabledPlugins` as enabled is not verified and not changed here.

## Validation (must pass before merge)
1. `cd kernel && npm test`.
2. Running system: after reinstall, `GET /status` reports Loomwright 18.3.0 at the atelier path, and a Wright chat session starts (no `session_refused`).

## Depends on
none

## Touches
kernel/src/loomwright/active-install.ts
kernel/src/loomwright/contract.ts
kernel/src/sessions/loomwright-path.ts
kernel/test/loomwright-adapter.test.ts
docs/architecture/loomwright.md


<!-- loomwright:requirement-closeout -->
## Status: done
- **Completed:** 2026-12-03T10:44:41Z
- **Brief:** unknown
- **PR:** https://github.com/vikashruhilgit/loomwright-studio/pull/343
