# D104 evidence: the update's "no cockpit pin" notice was false for 18.20.0 (2026-12-14)

All reads are `sqlite3 -readonly ~/.loomwright-studio/studio.db` and read-only reads of the plugin cache, taken 2026-12-16.

## What the owner was told

Notification 401 (`kernel:loomwright_update`, 2026-12-14T16:38:14.873Z), the unattended update (D66) 18.19.0 → 18.20.0:

> Studio has no cockpit pin for 18.20.0: project pages fall back to Catch up, and every Loomwright command counts as outward until one is written.

The line came from `isExactCockpitPin(after)` (`plugin-update.ts`), which asks only `PINNED_COCKPIT_CONTRACTS`, whose newest key is 18.11.4.

## What the install declares

`~/.claude/plugins/cache/atelier/loomwright/18.20.0/capabilities.json`: 22 commands, all 22 with `effect`; top-level `reports`, `actions`, `signals`. 18.19.0 is the same (18.16.0 already declared every effect). The `commands` entries of 18.19.0 and 18.20.0 are identical, `automate`'s `approval_steps` included. So `resolveCockpitContract` (session policy) read both from the contract (`source: "contract"`), and the update changed no command's policy.

`installCockpitOf` (the fix) on the real installs:

```
18.11.4 oldPinCheck= true  {"effects":"pinned","sections":"pinned"}
18.19.0 oldPinCheck= false {"effects":"declared","sections":"declared"}
18.20.0 oldPinCheck= false {"effects":"declared","sections":"declared"}
18.22.0 oldPinCheck= false {"effects":"declared","sections":"declared"}
```

## What policy actually did after the update

`events` `tool_decision` rows for convert and wave-build:

| id | at | session | decision | command |
|---|---|---|---|---|
| 122606 | 2026-12-14T17:00:18Z | 602 | allow `bash_prefix_allowed` | `…/18.20.0/scripts/automate-helpers.sh lane-convert-ready …` |
| 122613 | 2026-12-14T17:00:36Z | 602 | allow `bash_prefix_allowed` | `…/18.20.0/scripts/automate-helpers.sh lane-convert-ready …` |
| 122665 | 2026-12-14T17:01:55Z | 602 | allow `bash_prefix_allowed` | `…/18.20.0/scripts/automate-wave.sh wave-build …` |

No approval card asked for a convert or a wave-build push after the update (`approvals` 191–203). So the notice was false, and it did not hold those pushes. The later `wave-build` denials (2026-12-15 07:48Z onwards, `kernel_step`) are D95's kernel-owned steps on 18.20.0 to 18.21.1, which is a separate mechanism.

## Event 122496: session 600's denied lane-answer (the permission prefix)

- `sessions` 600: `lw-manager`, started 2026-12-14T16:38:36Z (22 s after the install), `loomwright_path` `…/18.20.0`, SDK session `22f536f1…`, the same as session 597 (`…/18.19.0`, 15:18Z). It resumed a conversation that ran on 18.19.0.
- Its first tool call (`session_output` seq 2) used the 18.19.0 path: denied `bash_prefix_not_allowed` (event 122496). The hook's reason names the active path: "runs only as exactly `bash …/18.20.0/scripts/automate-lanes.sh <arguments>`".
- seq 5: "The plugin updated to 18.20.0, so I'll use that path." seq 6: the same lane-answer on 18.20.0, `allow` (event 122500, 3 s later).

So the session's prefix does follow the active install. Denying the old path is correct: admitting a superseded install's scripts would widen the policy. The cost was one retry, and nothing changed here.
