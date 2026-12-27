# Loomwright contract v2: the cockpit fields

The optional fields of Loomwright's `capabilities.json` that the Loomwright cockpit reads (lc-1, [D53](../decisions/D53.md)). They say what each command changes, which read-only reports and guarded actions an install has, how its setup is checked, and which signals say what to run when. The base contract (required fields, host switch, refusals) is in [loomwright.md](loomwright.md#the-contract).

- **Every field here is optional.** A contract without any of them parses exactly as before.
- **`contract_schema_version` stays 1.** These fields are additions a reader may ignore, not a new schema.
- **The names follow the owner's Loomwright PR A/B** (the PRs that add these fields to Loomwright's generated contract). When that PR merges, this page and `kernel/src/loomwright/cockpit-contract.ts` are updated to its final names.

Code: `kernel/src/loomwright/cockpit-contract.ts` (types, the parsers, `PINNED_COCKPIT_CONTRACTS`, `resolveCockpitContract`), called from `parseLoomwrightContract` in `contract.ts`.

## Parsing: drop, never throw

A required base field that is wrong is a `LoomwrightContractError`. A cockpit field never is. Each one is built field by field, so unknown fields are dropped, and:

- **A wrong-typed field** of an entry is dropped, and the entry keeps its default for it (`null`, `false` or `[]`, listed below).
- **A wrong-typed entry** (not an object, or a required field such as `name` or `script` missing or wrong) is dropped whole. So is a later entry repeating an earlier one's `name` (`id` for signals).
- **A section of the wrong type** (`reports` that is not an array, `setup` that is not an object) is dropped whole and reads as declared and empty (`[]`, or `setup` with `report: null` and no modules), so the pinned table never fills it: its key is present, so the contract has declared it. The same holds for the command effects: a command whose `effect` or `exclusive` key is present with the wrong type (`"effect": 42`, `"effect": "network"`) has that value dropped and noted, and still declares the command effects.

Each drop adds a note (`reports[3].script: must be install-relative, not absolute`) to the parsed contract's `cockpit.dropped` and writes one warning line (the `warn` option of `readLoomwrightContract` / `parseLoomwrightContract`; default stderr): `Loomwright at <install>: capabilities.json cockpit field dropped: <note>`. Warnings go out only after the whole contract has parsed, so a refused contract warns nothing.

**Scripts.** A report's or an action's `script` is install-relative. It is dropped when it contains a control character (a NUL, say), when it is absolute, when it has a `..` segment (`/` or `\` separated), or when `isInsideResolved(resolve(install, script), install)` is false. That is the kernel's one admission containment check (`kernel/src/protected-paths.ts`): it compares resolved paths, so a script that is a symlink to a file outside the install is dropped, and one that links to a file inside is kept. The cockpit code has no second containment check.

**On the parsed contract.** A command's `effect`, `exclusive` and `interactive` are keys on its `commands[]` entry, present only when the contract declares them well typed (a command without them still has exactly `name` and `description`, plus `needs` when declared). The four sections are on a new `cockpit` key: `{reports, actions, setup, signals, command_effects_declared, dropped}`, each section `null` when not declared (its key absent), and empty when its key is present with the wrong type. `command_effects_declared` is `true` when any `commands[]` entry carries an `effect` or `exclusive` key, well typed or not; it lives on `cockpit`, not on the entries, so an entry without the fields keeps exactly its keys.

## Fields on `commands[]`

| Field | Type | Meaning |
|---|---|---|
| `effect` | `"read"` \| `"local-write"` \| `"outward"` | What running the command changes: nothing; files on this machine only; or something outside it (a push, a PR, a comment, an issue). The strongest effect any path of the command has. |
| `exclusive` | boolean | One run per checkout: the command takes the checkout's run lock. |
| `interactive` | boolean | The command asks the owner questions while it runs. |
| `needs` | object | Unchanged: what running it needs ([loomwright.md](loomwright.md#what-a-command-needs-item-20c)). |

```json
{ "name": "automate", "description": "Generic automation engine", "effect": "outward", "exclusive": true, "interactive": true }
```

**Per-command declarations (owner, 2026-12-11).** Studio derives each command start's session policy from these, and keeps its hand-kept script lists only for an install that declares none (`kernel/src/loomwright/action-policy.ts`, `cockpitStartPolicy`):

| Field | Type | Meaning |
|---|---|---|
| `effect_by` | object, word → effect | The effect of a start that names that flag, subcommand or module word; `default` is a start naming none. Loomwright 18.16.0 already publishes it. A start takes the strongest effect of the words it names; a plain value (`main`) never counts. |
| `subcommands` | array of words | The subcommand or module words the command takes (`setup`'s modules). The action card offers them as a picker. 18.16.0 already publishes it. |
| `scripts` | array of `scripts/<path>` | Every Loomwright script the command runs whatever its args, kept relative to `scripts/` (a subfolder such as `scripts/adapters/pr-claim.sh` included). Any other form (absolute, a `..` segment, outside `scripts/`) is dropped. |
| `scripts_by` | object, word → array of `scripts/<path>` | The scripts a start naming that word adds; a start naming none, or an unknown word, gets every word's. |
| `approval_steps` | array of `{script, why, except?}` | A call of `script` needs the owner's approval unless its first argument is in `except` (no `except`: every call; a call with no argument is never exempt). The gate holds it as one approval card. One script's entries merge, exempt only where every entry exempts, and a fixed hold is never loosened. It only holds a script the start already runs; it never admits one. `why` is one of `user_settings`, `memory_branch`, `egress`, `file_borne_commands` (or several joined by `\|`), each shown in plain words; another string is shown as written. |

The declaration narrows and never widens the safety kernel: a script in `NEVER_ADMITTED_SCRIPTS` (it runs `eval`, can break the run lock, starts its own `claude`, merges past the kernel, or an owner ruling refuses it) is never admitted, and a start that needs one is `policy_blocked`. A script in `HELD_LOOMWRIGHT_SCRIPTS` (`bash -c` of file-borne lines, project code, persistent memory, outward posts, user-scope config) is always held for approval, whatever the declaration says. A fixed subcommand denial (`meta-sync.sh push` and the rest) stays a denial, never a card.

```json
{ "name": "setup", "effect": "outward", "effect_by": { "base-branch": "local-write", "default": "outward" }, "subcommands": ["base-branch", "providers", "statusline"],
  "scripts": ["scripts/setup-status.sh"], "scripts_by": { "base-branch": ["scripts/setup-base-branch.sh"], "statusline": ["scripts/setup-statusline.sh"] },
  "approval_steps": [{ "script": "scripts/setup-statusline.sh", "why": "user_settings", "except": ["status"] }] }
```

## `reports[]`

A read-only report: a script under the install that prints JSON and changes nothing. The kernel runs it as a plain subprocess (D53).

| Field | Type | Meaning |
|---|---|---|
| `name` | string, required | The report's id, unique in the list. |
| `script` | string, required | Install-relative path (see Scripts above). |
| `args` | string[] (default `[]`) | Its arguments. |
| `schema_version` | non-negative integer \| `null` \| absent (`null`) | The version of the JSON it prints. |
| `typical_seconds` | non-negative integer \| absent (`null`) | How long a run usually takes. |
| `host_mode_safe` | boolean \| `"unknown"` (default `"unknown"`) | Whether it may run with the host switch on. |
| `scope` | string \| absent (`null`) | What it reports on, for example `checkout` or `machine`. |

```json
{ "name": "backlog", "script": "scripts/automate-helpers.sh", "args": ["backlog", "--json"], "schema_version": 1, "typical_seconds": 4, "host_mode_safe": true, "scope": "checkout" }
```

## `actions[]`

A guarded action: a script under the install that acts on rows of a report.

| Field | Type | Meaning |
|---|---|---|
| `name` | string, required | The action's id, unique in the list. |
| `report` | string \| `null` \| absent (`null`) | The report whose row ids it takes; `null` (Loomwright's `automate-hold`, `automate-release`): it takes no row ids. |
| `script` | string, required | Install-relative path (see Scripts above). |
| `args` | string[] (default `[]`) | A template: `<ids>` stands for the picked row ids, and any other `<name>` for the `needs_input` field of that name. |
| `effect` | `"read"` \| `"local-write"` \| `"outward"` \| absent (`null`) | What it changes. `null` means unknown, and a caller treats it as the strongest. |
| `manual_only` | boolean (default `false`) | Only the owner may start it. |
| `never_from_host` | boolean (default `false`) | It must not run with the host switch on. It wins over `manual_only`: Studio's action runner never starts it, for the owner, Wright, a signal or a session, in any mode (D225). |
| `owner_tap_only` | `true` \| absent | D225: only a card's own press may start it, so the action runner refuses it exactly as it refuses `never_from_host`. An older contract has no such field. A value of the wrong type counts as `true`, with a warning, since reading it as "off" would let the action run. |
| `needs_input` | string[] (default `[]`) | The input fields the owner must fill. |
| `refuses` | string \| absent (`null`) | One line: what it refuses to do. |

```json
{ "name": "janitor-act", "report": "janitor", "script": "scripts/janitor-report.sh", "args": ["act", "--confirm", "<ids>"], "effect": "local-write", "manual_only": true, "never_from_host": false, "needs_input": [], "refuses": "acts only on the picked row ids; never merges or pushes" }
```

## `setup`

How the install's optional setup is checked: one status report and its modules.

| Field | Type | Meaning |
|---|---|---|
| `report` | string \| absent (`null`) | The status report's `name`. |
| `modules[]` | array (default `[]`) | One entry per module: `name` (string, required, unique), `fix` (string or `null`: the command or action that fixes it), `needs_owner_input` (boolean, default `false`) and `input_is_secret` (boolean, default `false`: the owner's input is a secret, so it is never shown or logged). |

```json
{ "report": "setup-status", "modules": [{ "name": "webhook", "fix": "setup", "needs_owner_input": true, "input_is_secret": true }] }
```

## `signals[]`

A condition on a report's output that says what to run.

| Field | Type | Meaning |
|---|---|---|
| `id` | string, required | The signal's id, unique in the list. |
| `report` | string, required | The report whose output it reads. |
| `field` | JSON pointer (RFC 6901), required | Where in that output, for example `/totals/unknown`. |
| `op` | `eq` \| `ne` \| `gt` \| `gte` \| `lt` \| `lte` \| `empty` \| `non_empty`, required | The comparison. |
| `value` | number for `gt`/`gte`/`lt`/`lte`; string, number or boolean for `eq`/`ne`; none (`null`) for `empty`/`non_empty` | What it compares against. |
| `severity` | `"info"` \| `"attention"` \| `"blocked"`, required | How urgent it is. |
| `resolve` | `{action, args}` or `{command, args}`, required | What to run: an action's or a command's name (exactly one), with string `args` (default `[]`). |
| `explain` | string \| absent (`null`) | One line for the owner. |

```json
{ "id": "backlog-unknown", "report": "backlog", "field": "/totals/unknown", "op": "gt", "value": 0, "severity": "attention", "resolve": { "command": "backlog", "args": ["--unknown"] }, "explain": "Some items have no readable state." }
```

Cross-references (a signal's `report`, an action's `report`, a `resolve` target) are not checked when the contract is parsed: the cockpit engine checks them where it uses them.

## Resolution: contract, else the pinned table, else nothing

`resolveCockpitContract(contract)` gives the cockpit Studio reads, one section at a time:

1. **A section the contract declares** (its key present, even with the wrong type, which reads as empty) comes from the contract alone, every entry `source: "contract"`. Nothing is merged from the pinned table, so a contract that declares one report has one report. The command effects count as declared when any command carries an `effect` or `exclusive` key, even with the wrong type (`cockpit.command_effects_declared`); then every command is `source: "contract"`, and one that gives no well-typed value reads `effect: null` / `exclusive: null`, never the pinned value. `interactive` alone does not declare them (the pinned table has no `interactive`), so a command declaring only `interactive` keeps the pinned `effect` and `exclusive` with `source: "pinned"` and its own `interactive`.
2. **Otherwise, the pinned row** for the install's exact `plugin_version` in `PINNED_COCKPIT_CONTRACTS`, every entry `source: "pinned"`.
3. **Otherwise, nothing:** empty lists, `setup: null`, and each command's `effect`, `exclusive` and `source` `null`.

`cockpit_status` says which held for the reports, actions, setup and signals: `declared` (the contract declares any of them), `pinned` (Studio's pinned row for the exact version, or one the owner's Catch up adopted), or `unchecked`. For an `unchecked` install the report tabs say "Studio hasn't checked Loomwright <version> yet", never "does not declare" or a worst-case guess. Command effects are separate: 18.16.0 declares them, so its commands resolve from the contract while its cockpit is `unchecked`.

**The pinned 18.3.0 row.** 18.3.0 declares none of these fields, so the row was read by hand from that install (`/Users/<name>/.claude/plugins/cache/atelier/loomwright/18.3.0/`), one source comment per entry in the code:

- Reports (each `host_mode_safe: "unknown"`): `backlog` (`scripts/automate-helpers.sh backlog --json`), `janitor` (`scripts/janitor-report.sh --json`), `feature-scorecard` (`scripts/build-feature-scorecard.sh --json`), `curation-status` (`scripts/curation-status.sh status --json`), `machine-load` (`scripts/machine-load.sh --json`) and `loop-evidence` (`scripts/build-loop-evidence.sh --jsonl`).
- Action: `janitor-act` (`scripts/janitor-report.sh act --confirm <ids>`, report `janitor`, manual only).
- Commands: each of the 22 commands' `effect` and `exclusive`, read from its doc in `commands/`. The effect is the strongest any documented path has: a command whose branch-mode publish pushes (`/backlog --verify`, `/orchestrator`, `/product-owner`) is `outward`; `/propose` is `local-write`. `/automate`, `/autonomous` and `/supervisor` take the run lock and are `exclusive`.
- Signals: janitor `/summary/actionable` `gt 0`, backlog `/stale_runs` `non_empty`, backlog `/totals/unknown` `gt 0` and backlog `/totals/follow_up` `gt 0`.
- No `setup`: 18.3.0 has no single setup status.

Honest limit: the pinned command effects are a reading of prose docs, and a later doc change is not seen until the contract declares them. The contract supersedes the row section by section as soon as it does.

## What reaches a model

`kernel_loomwright_capabilities` adds `command_effects` (`{name, effect, exclusive, source}` per command) and `reports`, `actions`, `setup_modules` (`{name, source}`) and `signals` (`{id, source}`). No `script` or `args` reaches a model: the only path in the output stays `install_path` ([loomwright.md](loomwright.md#the-kernel_loomwright_capabilities-tool)).
