# Per-command declarations in Loomwright's capabilities.json (2026-12-11)

Status: built in Studio (#432) against the shape loomwright#1162 merged to Loomwright `main` (`9b275405`, 2026-12-11;
its `capabilities.json` is identical to `ce8295e8`, the head the live evidence used). When a released Loomwright
ships it, diff the published `commands[]` entries against §2 below, and the parser
(`kernel/src/loomwright/cockpit-contract.ts`, `parseCommandDeclarations`) and its fixture
(`kernel/test/loomwright-declared-policy.test.ts`, `fixtureContract`) against both.

## 1. Why

The owner (2026-12-11): Studio reads what Loomwright declares about itself, not hand-kept lists, and never tells the
owner to "run it yourself". On the installed 18.16.0 every command already carries `effect`, `exclusive`, `effect_by`
and `subcommands` (published since Loomwright 123bcd6, 2026-12-09). Studio read only the coarse `effect`, so
`setup base-branch` ran as outward under the automate run policy, which admits none of setup's scripts. The scripts a
command runs, and which of its calls need the owner's approval, were Studio's own tables.

## 2. The shape Studio reads

Each `commands[]` entry, beside `effect`, `exclusive`, `effect_by` and `subcommands`:

```json
{
  "name": "setup",
  "scripts": ["scripts/setup-status.sh"],
  "scripts_by": { "base-branch": ["scripts/setup-base-branch.sh"], "help": [], "statusline": ["scripts/setup-statusline.sh"] },
  "approval_steps": [
    { "script": "scripts/setup-memory.sh", "why": "memory_branch", "except": ["check"] },
    { "script": "scripts/setup-statusline.sh", "why": "user_settings" }
  ]
}
```

- `scripts`: plugin-relative paths under `scripts/`, subfolders allowed (`scripts/adapters/usage-budget.sh`). Studio
  admits each by its exact path under the active install. Absent: Studio's pinned fallback lists.
- `scripts_by`: module word → scripts (today only `setup`; `[]` for a module that runs none; no `default` key). A start
  naming module M gets `scripts` + `scripts_by[M]`; a start naming none, or an unknown word, gets every module's.
- `approval_steps[]`: `{script, why, except?}`, one entry per (script, why). A call of `script` needs an approval card
  unless its first argument is in `except`; no `except` means every call, and a call with no argument is never exempt.
  `why` ∈ `user_settings | memory_branch | egress | file_borne_commands`.

## 3. What Studio does with it (the safety kernel stays fixed)

- A start's effect is the strongest `effect_by` among the first argument (a module or subcommand word) and any flags.
  A later plain value never counts, so a branch named `memory` cannot widen `setup base-branch`.
- A declared read or local-write start runs exactly its declared scripts, over a floor of the read-only helpers. The floor keeps the script list non-empty, which keeps the run-state guard and checkout confinement on. An outward start keeps its run policy's scripts.
- A declaration narrows, never widens: `NEVER_ADMITTED_SCRIPTS` (eval, force-unlock, scripts that start `claude` or
  merge, the 28q budget adapter) stay out. One blocks the start only when it is the command's own engine (janitor's
  `janitor-report.sh`); any other is refused per call, as on today's runs. `HELD_LOOMWRIGHT_SCRIPTS` are held on
  every call whatever `except` says. One script's entries merge, exempting only what every entry exempts.
- An approval step is held by the rail as one approval card (`loomwright_step <script> <arg>: <why>`), checked after
  every rail denial, so a merge, a protected path or a fixed subcommand denial (`meta-sync.sh push`) still wins.

## 4. Honest limits

- Loomwright derives `scripts` from what each command doc names. A script run only by a skill or agent the command
  loads is not listed, so Studio denies it until Loomwright declares it: the narrow direction.
- The Manager can't approve these cards under Auto; no such mechanism exists (D65 covers questions only).
