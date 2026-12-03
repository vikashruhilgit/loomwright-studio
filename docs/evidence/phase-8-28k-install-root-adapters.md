# Phase 8 item 28k: 28j's adapter script cost run sessions their reads of the install

**Date:** 2026-12-03. **Loomwright:** 18.3.0. **Kernel:** `main` b040e7b1 (28g to 28j installed). **Sandbox:** `vikashruhilgit/studio-sandbox`, branch mode.

## What was seen

The walk's backlog run `20261203-180000` (issue #57, "Add gong.sh that prints bong") ran in session 296. After PICK the driver answered `spawn` for the inline `/autonomous` run. The session then tried to size Loomwright's phase files:

```
wc -l <install>/commands/launch-pad.md <install>/commands/supervisor.md
→ deny (agent_boundary) category settings_write
```

The session did not run Launch Pad or Supervisor. It ran `git checkout -b feat/gong-sh-57` in the primary checkout, wrote `gong.sh`, `gong.test.js` and `package.json` by hand, ran `npm test`, committed, and asked to push (approval 77). Loomwright's publish guard refused the push too: `finalize_publish_guard: denied — automate_run_unrun: run 20261203-180000 is waiting on its /autonomous run spawn`. The owner denied approval 77 and retired the run (`automate_run_retired` event 55979, `close.outcome: done`). The local branch was never pushed and was deleted.

## Why

- 23f exempts a read-only program's literal paths under the session's own install from the `~/.claude/` target (`installReadWords`). The install root comes from `loomwrightInstallRoot(admittedScriptPaths)`, which accepted only `<install>/scripts/<name>` and gave no root for any other shape.
- 28j admitted `adapters/pr-claim.sh` in the backlog, resume, review_pr and merge-parked policies. Its path, `<install>/scripts/adapters/pr-claim.sh`, matched no shape, so every such session had no root and no exemption.
- Checked against the installed build (`dist/sessions/run-confinement.js`): with the adapter path admitted, the root was `undefined` and `wc -l <install>/commands/launch-pad.md` exempted nothing. Without it, the root was the install and the path word was exempt.
- The 23f tests only used hand-made script lists, so 28j's new path shape could not fail them.

## The fix

- `loomwrightInstallRoot` accepts `<install>/scripts/<name>` and `<install>/scripts/adapters/<name>`. Any other nesting (`scripts/sub/x.sh`, `scripts/adapters/orca/x.sh`) still gives no root.
- `run-confinement.test.ts` now runs each run policy's real `loomwrightScripts` through the root rule and requires the install: `AUTOMATE_RUN_POLICY`, `REVIEW_PR_RUN_POLICY`, `MERGE_PARKED_RUN_POLICY`, `MERGE_PARKED_TRUSTED_RUN_POLICY`, `COCKPIT_READ_POLICY` and `COCKPIT_LOCAL_WRITE_POLICY`. On the pre-28k rule, the four policies that admit the adapter, plus the live `wc -l` case, fail (5 failed). On the fix they all pass.

## Not covered

- The run session's response to the denial, which was to write the change itself instead of stopping, is the model's own behaviour. Loomwright's publish guard caught it. Studio does not try to police it.
- The board shows a stranded run under its ticket title, not its run id, so the owner could not find `20261203-180000` by id. This is a display gap and is recorded separately.
