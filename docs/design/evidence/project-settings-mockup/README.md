# Project settings mockup: review, structure and build plan

Status: approved by the owner on 2026-12-24 with all three recommendations: Cleanup moves into Settings, the Manager's past answers move to Insights, and Loomwright writes the plain question titles. No app code is built yet; it waits for PRs 596 and 597. Mockup: `docs/design/mockups/project-settings.html` (one file; its token block is the output of `node app/scripts/tokens.mjs`). Pictures of the main states are beside this file.

## What is wrong today

Read on `main` at f9deb55f, Loomwright 19.1.0, and a read-only look at the owner's store on 2026-12-24.

1. **The questions list works against the owner.** 6 kinds can be ticked and 40 cannot, so 40 greyed boxes show (`ProjectSettings.tsx` `kindRows`). With auto mode on, all 46 still show although none applies. The heading "Only you answer these (40)" is then false: the Manager has answered such kinds many times (AUT-DISMISS 27, LP-SCOPE 19, AUT-WAIVE 13).
2. **Codes stand in for questions.** Loomwright's catalog prints a purpose line per code; `parseCatalog` (`kernel/src/loomwright/gate-catalog.ts`) reads past it, so Studio never shows it. Those lines are written for developers, so they help but are not plain titles.
3. **The merge choice is a picker among nine equal rows,** and what it covers is in About. `merge: auto` with `wave: off` merges each lane's own PR (`_lanes_auto_merge`, `automate-lanes.d/wave-mode.sh`); a wave PR always stays the owner's. The run file's `mode: safe` line doesn't decide it for lanes: only an explicit auto-merge flag there does, then the project setting.
4. **One line is wrong.** `LaneDefaultSetting.tsx`'s About says "each lane … opens its own PR; nothing merges by itself". With merging on automatic, it does.
5. **The answers list is cut without saying so.** `managerAnswers` returns the newest 100; 169 are recorded.
6. **The Setup mark can be impossible to clear.** `readinessCount` counts `unknown` as not ready, and where a version's pinned setup list has the `providers` module, that check is always `unknown` because Studio never runs it.
7. **Cleanup doesn't say how old its list is.** The stored report was a day old and from Loomwright 18.34.0 while 19.1.0 was installed. Rows that one click clears together (6 branches, 9 worktree records) each have their own Run.
8. **Two things are called cleanup:** the tab, and the setting "Cleanup after a merge".

## Structure

One **Settings** entry on the strip, with a side list: Merging and lanes, Manager and questions, AI for each step; then, under Upkeep, Setup checks and Cleanup. Strip: 10 entries to 7.

- The setup count stays on the strip, on Settings. Cleanup's count shows only in the side list, because leftovers are not a problem.
- Rejected: Settings plus "Project health" (Setup and Cleanup). They have different rhythms, and Studio already has a System health page (D70).
- Rejected: one long page. It buries the merge choice.
- Only the open section mounts, so only it reads: 7 polled reads in the busiest section, against 13 on Run settings today.

**Addresses don't change.** Each section keeps its own route: `run-settings`, `ai-routing`, `cleanup`, `setup`, plus a new `manager`. Old links, kernel links to Cleanup and Setup, and Back (D191) work with no redirects. An old `run-settings` link opens Merging and lanes; the links that say "pick a Manager" move to `manager`. Back names the section.

## Decisions this would amend (one new record, number taken at build time)

- **D139:** the merge choice and "who answers" become full-width choices with their consequence in view, not a picker in the control column. Every other setting keeps the row.
- **D130:** the words that decide who merges move out of About and are rewritten. About text elsewhere may be reworded, never dropped.
- **D99, D119, D151, D172, D175, D80:** labels only. Values, keys, routes and "Studio proposes no default" are unchanged.
- **D65:** the tick list is hidden, not lost, while auto mode is on. What auto mode does is unchanged.
- **D147:** the tab becomes a section, and its stages fold.

D56, D57, D64, D90, D92, D100, D120, D190 and D191 stand as they are.

## Build plan

After PR 596 and PR 597 have merged. Three app PRs, in order:

1. **One Settings tab.** `route.ts`, `ProjectTabs.tsx`, `place-name.ts`, a new `SettingsArea.tsx`, `loomwright.css`; split `ProjectSettings.tsx` into the merging and manager sections with the same rows; repoint `ManagerStatus.tsx`, `PageStart.tsx`, `ReadyCheck.tsx`, and wording that names the old tabs in `model.ts`, `approvals/QuestionCard.tsx`, `approvals/StandingAnswer.tsx`, `health/HealthActions.tsx`, `kernel/src/health/*` and `kernel/src/loomwright/actions.ts`. The decision record. No setting changes look.
2. **Merging and lanes, Manager and questions.** `MergeSetting.tsx`, `WaveSetting.tsx`, `CleanupSetting.tsx`, `PathListSetting.tsx`, `LaneDefaultSetting.tsx`, the manager section, `StandingAnswers.tsx`; the history moves to `InsightsTab.tsx`. Small kernel reads: `gate-catalog.ts` keeps the purpose line, and the answers route gives a total and older pages (`question-routing.ts`, `console/loomwright.ts`, `contract.ts`).
3. **AI, Setup checks and Cleanup.** `AiRoutingTab.tsx`, `SetupTab.tsx`, `CleanupTab.tsx`, `model.ts`: folded stages, fix-first order, a count of only what can be fixed, the report's age, rows cleared together shown together.

Separate, in Loomwright: a short plain title per question in `lane-policy.sh catalog`. PR 2 doesn't wait for it: until then a kind shows its purpose line, with the code small beside it.

## Limits of the mockup

- The question titles are proposed wording, derived from the catalog's purpose lines. Loomwright does not have them yet.
- The setup checks and the standing answer are examples. The settings, answer counts and leftovers were read from the owner's store.
- The limits of a small clash are described, not editable, in the mockup. They stay editable in the app.
- Loading, unknown and failed states are not drawn. Their words are in the next section, in the loading style of PR 596.
- The 37 old Loomwright versions still clear one at a time. Clearing them together would be a new function.

## When a section doesn't know

One rule for every section: **a value, a count or "nothing here" shows only after a read that said so.** Four states stay apart, and each has its own test:

- **Reading:** no answer yet. No value, no control, no count.
- **Can't read:** the first read failed. Says so, gives the reason, offers "Try again".
- **Old:** an earlier read worked and the newest one failed. Keeps the value, says when it was read, and offers "Try again". Today the settings rows show the old value with no sign of this (`read.lastOk` is used and `read.latest` is ignored once there is a value).
- **Not supported:** this Loomwright doesn't have it. Says so with Loomwright's reason, as today.

| Section | Reading | Can't read | Old |
|---|---|---|---|
| Who merges a PR | Reading who merges this project's PRs… | Can't read who merges this project's PRs, so don't assume they wait for you. | Read at 14:05. It may have changed since. |
| Leftovers, clashes, PRs from lanes, lanes at once, path lists (each row by itself) | Reading this setting… | Can't read this setting. What Loomwright will do is not known here. | Read at 14:05. It may have changed since. |
| Manager | Reading the Manager… | Can't read who the Manager is. This does not mean there is none. | Read at 14:05. It may have changed since. |
| Who answers a run's questions | Reading who answers… | Can't read who answers, so auto mode may be on or off. | Read at 14:05. It may have changed since. |
| Kinds of question | Reading the kinds of question… | Can't read Loomwright's list of questions. Your saved ticks are kept. | not used: the kernel answers with a list or a reason |
| Standing answers | Reading the standing answers… | Can't read the standing answers. Some may still be in use. | Read at 14:05. It may have changed since. |
| The Manager's answers, in Insights | Reading the Manager's answers… | Can't read the Manager's answers, so the count is not known. | Read at 14:05. Newer answers may be missing. |
| AI for each step | Reading which AI runs each step… | Can't read which AI runs each step. It may not be Claude. | Read at 14:05. It may have changed since. |
| AI on this Mac | Looking for AIs on this Mac… | Can't tell which AIs are on this Mac. | Looked at 14:05. It may have changed since. |
| Setup checks | Checking the setup… | The check failed, so nothing here is known to be ready. | The last check failed. These results are from 14:05. |
| Cleanup | Looking for leftovers… | Can't read the leftovers. There may be some. | The last read failed. This list may be out of date. |

Two more, which are neither a failure nor "all fine":

- **Setup never checked** (after Studio starts): "Not checked since Studio started", with "Check now". "All ready" shows only after a finished check with nothing to fix.
- **Cleanup never read:** "Not looked for yet", with "Look now". "Nothing left to clear" shows only after a good report with no rows.

**Counts.** On the Settings tab and in the side list a missing count is never drawn as zero or as blank-and-fine. Setup says "Not checked" or "Check failed", Cleanup says "Not read", and a stale count is not shown as current. On the strip, where there is room only for a mark, an unknown setup shows a neutral "?" whose spoken name is "Setup not checked", not the attention number.

**Saving** is off while a value is unread. While it is old, saving stays possible, and the row shows what Loomwright confirms afterwards.
