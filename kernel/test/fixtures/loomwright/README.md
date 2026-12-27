# Loomwright contract fixtures

Modelled on the real Loomwright 17.2.0 `capabilities.json` (`contract_schema_version` 1): a subset of its agents, commands, skills, result schemas and hooks, with every field shape kept, including the fields the adapter drops (`generated_by`, an agent's `tools`/`model`, a hook's `script`/`matcher`/`writes`).

| File | What it is |
|---|---|
| `capabilities.json` | Valid. Host switch `LOOMWRIGHT_HOST_MODE` / `LOOMWRIGHT_HOST_STATE_DIR`. |
| `capabilities-renamed-host-switch.json` | Valid. Host switch renamed to `TEST_HOST_FLAG` / `TEST_HOST_STATE`; version `17.2.0-renamed-test`. |
| `capabilities-no-host-switch.json` | Valid, but no `host_switch`; hypothetical version `17.1.0-test` (every real contract so far, 17.0.2 and 17.2.0, has one). |
| `capabilities-cockpit-full.json` | Valid 18.3.0 declaring every optional cockpit field ([contract v2](../../../../docs/architecture/loomwright-contract-v2.md)): command `effect`/`exclusive`/`interactive`, `reports`, `actions`, `setup`, `signals`. Resolves from the contract alone. |
| `capabilities-cockpit-partial.json` | Valid 18.3.0 declaring only `reports`: its reports come from the contract, every other section from the pinned 18.3.0 table. |
| `capabilities-cockpit-bad.json` | Valid 18.3.0 with wrong-typed cockpit entries and fields, and scripts that are absolute, contain `..` or escape through a symlink (`scripts/escape.sh`, which the test creates). Each is dropped with a warning; none throws. |
| `capabilities-cockpit-update.json` | `capabilities-cockpit-full.json` as version `18.4.0` with one setup module more (`statusline`) and `lane-remove`'s effect `local-write` → `outward`: the version watcher's update pair (lc-4). |
| `cockpit-18.18.0.json` | The `reports[]` and `actions[]` of the real Loomwright 18.18.0 `capabilities.json`, copied verbatim (2026-12-13). `machine-load` and `loop-evidence` carry `schema_version: null`, `automate-hold` and `automate-release` carry `report: null`, as Loomwright's contract allows. |
| `setup-review-first-approval.json` | What the real `config-integrity.sh review --json` printed on 2026-12-27 (Loomwright branch `combine/setup-approve-and-test-fix`, `c0f7ba0f`) for a throwaway home and project with no approved file, cut to its MCP server, hook and project and user instruction rows, with `counts` cut to match (D225). The token in it is made up. |

The cockpit fixtures are hand-written: no real Loomwright contract declares cockpit fields yet (18.3.0 has only `name` and `description` per command).

A 17.0.0-style install (no `capabilities.json` at all) is `writeLoomwrightInstall(dir, null)` in `helpers.ts`, which also writes fake installs and a fake `installed_plugins.json` under a temp dir. No test reads the real `~/.claude/plugins/installed_plugins.json`.

| File | What it is |
|---|---|
| `run-file-write-session-734.json` | The live case for D127: Studio session 734's one Write of a new run's first run file on Loomwright 18.28.0 (2026-12-17, tool_use_id `toolu_01G5X2EVGJXjyE6mVNBi2MVb`), read with `sqlite3 -readonly` from `session_output` (seq 68), recorded `deny` / `loomwright_run_state`. Its Run Config line carries 18.28.0's `(source: …)` markers. `file_path` is scrubbed to `{{CHECKOUT}}`; the content is verbatim. |
