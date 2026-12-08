# lc-3: the Loomwright screen (Validation 2)

Story: `2026-12-03-170200-lc-3-the-loomwright-screen-with-its-action-area-and-onboarding`, acceptance criterion AC13 (Validation 2).

Verdict: OWNER-PENDING for 2026-12-03-170200-lc-3-the-loomwright-screen-with-its-action-area-and-onboarding Validation 2

The verdict is not PASS because no step of Validation 2 was watched in the installed app. This work ran as a background worker with no app window, so it could not open Studio, save a second workspace, or take screenshots. One step can't be done at all under the 18.3.0 pin. The parts that could be checked without the app are recorded below as **observed**, with what was run. Each app step is **owner-pending** and lists its exact steps. No step here spent Claude tokens or touched a `vendsy/*` repo. The home directory is written `/Users/<name>` and the session scratch dir `<scratch>`.

## What was observed (not in the app)

### Backlog totals: the screen's reader vs `/loomwright:backlog --json` (observed)

On 2026-12-04 the 18.3.0 backlog report ran in this checkout, read-only. lc-2's probe showed it writes nothing (`docs/evidence/lc-2-cockpit-engine.md`, AC1):

```
bash /Users/<name>/.claude/plugins/cache/atelier/loomwright/18.3.0/scripts/automate-helpers.sh backlog --json > <scratch>/backlog.json   # exit 0
```

The script's `totals` were `{"done":230,"abandoned":23,"parked":0,"proposed":5,"follow_up":370,"brief_shipped":0,"merged_unstamped":0,"pr_open":0,"in_flight":1,"conflict":0,"open":6,"unknown":0}`, with `item_count` 635 and 2 `stale_runs`.

A temporary vitest file, deleted after it ran, fed that exact body to `readBacklog`, the function the Backlog tab renders from (`app/src/screens/loomwright/model.ts`):

```
itemCount 635 (script 635) · follow up 370 · unknown 0 · stale runs 2 (script 2)
totals == script totals: true
groups (state, total, items read): in_flight 1/1, open 6/6, proposed 5/5, follow_up 370/370, done 230/230, abandoned 23/23
```

So the tab's totals line would read `635 items · 370 follow up · 0 unknown · 2 stale runs` for this body. Done (230) and Abandoned (23) start collapsed (`ProjectTabs.test.tsx` pins the collapsed start). This shows the reader agrees with the script on the same body. It does not show the installed app rendering it; that is step 2 below.

### Janitor rows: which ones get a Run (observed)

`janitor-report.sh --json` also ran read-only in this checkout (exit 0, about 50 s). `readJanitor` and `janitorRowRun` read its body as 7 groups (processes 11 rows, locks 1, lanes 0, worktrees 1, stale-state 1, plugin-adjacent 0, not-the-plugins 8; one group's `rows` was `null` and read as 0). `summary.actionable` was 1, and exactly one row gets its own Run: its action is `reap`. Every other row's action is `none` and shows its reason instead.

### The app's tests and the pin mutations (observed)

`cd app && npm run typecheck && npm test` passed: 125 files, 3730 tests. `cd kernel && npm test` gave 6029 passed, 27 skipped and 1 failed. The failure was `integrations-mcp-oauth.test.ts` "closes the listener when the window expires", the known 40 ms-window load flake (`docs/evidence/kernel-mcp-oauth-window-load.md`). It passed when its file was re-run alone, and nothing this change touches in the kernel (the read-only cockpit projection: `kernel/src/loomwright/catalogue.ts`, two exports in `actions.ts`, response fields in `console/loomwright.ts`) is on its path.

Each app pin mutation in the job brief was applied one at a time, its named test was run, and the file was restored. All 9 made their test fail: the overview sort swap, outward-Auto with no confirmation, a field for a secret input, a failed report counted as 0, a hard-coded action list, every mode treated as Auto, the readiness link pointing at Backlog, a reason rendered with `dangerouslySetInnerHTML`, and the unregister dropped from the palette hook.

## Validation 2, step by step

### 1. The overview shows both saved workspaces (observed 2026-12-04)

1. Run the kernel (`studio` daemon) and the app built from this branch.
2. In Settings → Workspaces, save this repo's checkout and one other git checkout. Both must be outside `~/Documents`, `~/Desktop` and `~/Downloads` (D31). Each row's path cell shows "N of M ready" once readiness has run. Check that it links to `#/loomwright/<id>/setup`.
3. Open Loomwright in the sidebar (`#/loomwright`) and press Refresh all.
4. Record here that there are two rows, each with its repo, `Reports from Loomwright 18.3.0`, "Refreshed HH:MM, D Mon (… ago)", Running now, "N of M ready" and its attention counts. A workspace with a failed report (backlog fails with exit 1 on a checkout with no `.supervisor/requirements/`, as lc-2 found) shows the reason, never a 0.
5. Screenshot: `docs/evidence/lc-3-loomwright-screen/overview.png`.

**Live walk 2026-12-04.** Kernel and app built from `main` at `2bbcfe6`, service reinstalled, app packaged; Loomwright 18.3.0; workspaces `vikashruhilgit/loomwright-studio` (a fresh clone at `7682520a` under `~/studio-work`, with this repo's `.supervisor/requirements/` copied in so backlog has items) and `vikashruhilgit/studio-sandbox`. Saving the clone started its first refresh by itself. Two rows, each with its repo, `Reports from Loomwright 18.3.0`, "Refreshed 12:48, 4 Dec (just now)", Running now "Nothing running" and its attention lines. loomwright-studio read "5 of 11 ready" and "2 attention" (janitor leftovers, follow-up drafts); studio-sandbox read "Not checked yet" and "1 attention". All 12 report rows were `ok` in `loomwright_report_results`. Home paths in the screenshots are redacted to `/Users/<name>`.

### 2. Backlog totals beside `/loomwright:backlog --json` (observed 2026-12-04)

1. Open this repo's workspace, Backlog tab (`#/loomwright/<id>/backlog`).
2. In a terminal in the same checkout, run `bash ~/.claude/plugins/cache/atelier/loomwright/18.3.0/scripts/automate-helpers.sh backlog --json | jq .totals,.item_count`.
3. Record both here side by side: the tab's totals line and per-state list, and the script's `totals` and `item_count`. They must match. The cockpit's body is the one from the last refresh, so refresh first if the board has moved since.
4. Screenshot: `docs/evidence/lc-3-loomwright-screen/backlog.png`.

Observed: they match. The tab read "640 items · 374 follow up · 0 unknown · 0 stale runs" and `done 232 · abandoned 23 · parked 0 · proposed 5 · follow up 374 · brief shipped 0 · merged unstamped 0 · pr open 0 · in flight 0 · conflict 0 · open 6 · unknown 0`. The script in the same checkout printed:

```
{"done":232,"abandoned":23,"parked":0,"proposed":5,"follow_up":374,"brief_shipped":0,"merged_unstamped":0,"pr_open":0,"in_flight":0,"conflict":0,"open":6,"unknown":0}
640
```

### 3. One janitor row run from Cleanup in Ask (unreachable under the 18.3.0 pin)

This step can't be done under Loomwright 18.3.0, for the reasons lc-2 recorded in `docs/evidence/lc-2-cockpit-engine.md` §"One janitor row in Ask (unreachable under the 18.3.0 pin)":

- The guarded action `janitor-act` is `manual_only` in the 18.3.0 pin, so its mode is forced Manual whatever is stored. A start answers a plain step and runs nothing. On the screen, the `janitor-act` card's mode control is disabled with "Always Manual: Loomwright marks it as one only you run." The Run on Cleanup's `reap` row sends `POST …/actions/janitor-act/start {"input": {"ids": "<row id>"}}` and shows that step under the row (`ProjectTabs.test.tsx` covers the request and the step).
- The `janitor` command is `policy_blocked`: every cockpit session policy leaves out the scripts it needs. It is also always Manual.

So no Ask card can be raised for a janitor row. This step is not claimed done and is not owner-pending. It is unblocked when Loomwright drops `manual_only` for `janitor-act`, or admits a read-only janitor entry point (lc-2 lists both). Then the walk is: set `janitor-act` to Ask on its card, press Run on one Cleanup row, follow "Open approval card N" to `#/approvals/N`, approve it once, and record that the run reads Done on the row and the row is gone after the next refresh.

**Superseded 2026-12-08 (owner decision, PR #392; see lc-2's note of the same date).** `manual_only` now reads as contract v2 defines it, "only the owner may start it": the owner's own Run starts it at once, with no Ask card, and Wright's and a signal's starts still get the Manual step. So the Ask walk above can't happen by design, not only under the pin. The card's mode control now reads "Only you start it: Run starts it now. Wright and signals never do, and it has no Ask or Auto." Pressing Run on a Cleanup row runs `janitor-act` on that row now. `ProjectTabs.test.tsx` covers the request and the run's progress and outcome under the row. When the run ends, the kernel re-reads the janitor report, so the row drops off without a refresh. Observed 2026-12-08 on workspace 3 (Loomwright 18.11.0): run 7 `janitor-act act --confirm fin-723cf762`, `started_by: owner`, `mode_at_start: auto`, no approval and no session, outcome "done 1 of 1 rows", and the row was gone at the next read.

### 4. `/loomwright:backlog` in Auto (observed 2026-12-04)

1. Open the workspace's Actions tab and find the `backlog` card. Its badge reads "Pushes or opens PRs", because the 18.3.0 pin declares `backlog` `outward`.
2. Choose Auto. One dialog, "Let backlog run on its own?", names what it will do. Choose "Set to Auto". (Cancel writes nothing; `ActionCard.test.tsx` covers that.)
3. Press "Run backlog". The card shows "Run N: Running", then "Run N: Done" with the outcome and "Session S (Sessions)", without leaving the screen.
4. Record the run id, its outcome, the session id and its tokens, plus the `loomwright_action_started` and `loomwright_action_ended` events.
5. Screenshot: `docs/evidence/lc-3-loomwright-screen/backlog-auto.png`.

Observed: the owner chose Auto and confirmed "Set to Auto" (`loomwright_action_modes`: `backlog` `auto`, `set_by` `owner`), then pressed Run backlog. Run 2 ended `done` with no args: `started_by owner`, `mode_at_start auto`, no approval, session 306 (`claude-opus-5-5`, 3 min 15 s, $0.38 by the SDK's own figure). Events 60918 `loomwright_action_started` and 60963 `loomwright_action_ended` (`source: "cockpit"`, `status: "done"`). The card shows "Last run 13:03, 4 Dec: Run 2: Done · completed: The backlog has 640 items …" and "Session 306 (Sessions)". Its totals match step 2.

### 5. A missing Setup row opens its card (observed 2026-12-04)

1. On a workspace whose readiness has a `missing` check with an action fix, open its Setup tab. On a fresh clone, lc-2 saw `base_branch` read `missing` with the fix `setup base-branch`.
2. The progress reads "N of M ready", and the check shows its step and "Open setup".
3. Follow the link. It goes to `#/loomwright/<id>/actions?action=setup&args=base-branch`, and the Actions tab opens with the `setup` card marked and focused, its Args field holding `base-branch` (`LoomwrightScreen.test.tsx` covers a deep link landing on its card).
4. Screenshot: `docs/evidence/lc-3-loomwright-screen/setup-fix.png` (and the Setup tab before it, `setup-tab.png`).

Observed: the Setup tab read "5 of 11 ready", with `base_branch` **Missing** ("no .supervisor/config.json, so no base branch is pinned") and "Open setup". The link opened the Actions tab with the `setup` card marked and its Args field holding `base-branch`. Running that fix does **not** work; see lc-2's evidence, §"Base branch".

## Honest limits

- **Validation 2 status (2026-12-04).** Steps 1, 2, 4 and 5 observed; step 3 unreachable under the 18.3.0 pin, as above.
- **No mockup (D54).** D9 says hi-fi mockups come before screen code; D54 supersedes that clause for this screen only. No cockpit mockup exists in `docs/design/mockups/`, so the screen is built only from existing tokens and `app/src/components/`. The phase 7 polish gate (light and dark, keyboard) has not been walked in the app. Under D54 the screen is not done until a hi-fi mockup and that polish gate are approved.
- **Insights is filtered by `scope`.** Each report state on the two cockpit GETs carries its declared `scope` (read only). Insights shows a report whose scope is `project`, or null (the contract doesn't say; every pinned 18.3.0 report is null), that Backlog and Cleanup don't already show. Any other scope is left out.
- **The session link is not per-session.** A run's session links to the Sessions screen (`#/sessions`), because Studio has no per-session route yet.
