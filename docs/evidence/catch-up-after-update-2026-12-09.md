# Catch up after a Loomwright update: what the click does (2026-12-09)

**Status:** investigation only. Owner decision 2026-12-09: automate nothing, record the findings. No decision entry.

## The question

On 2026-12-09, during parallel run `automate-2026-12-09-005520`, the owner updated Loomwright three times (18.11.7, 18.11.8, 18.11.9) and each time pressed **Catch up Loomwright &lt;version&gt;** on the Loomwright page. The ask (S3) was to catch up automatically whenever the pin check finds the new install fully readable. That ask assumed two things: until the click, every Loomwright command counts as an outward action, and the missing click blocked lane resumes. Neither holds in the code on `main` at c7d79fdb.

## What the click does

- `POST /loomwright/workspaces/:id/catch-up` (`kernel/src/console/loomwright.ts`, `catchUpRoute`) calls `applyCatchUp` (`kernel/src/loomwright/pin-adoption.ts`). That writes `<dataDir>/config/loomwright-pin-adoption.json`.
- It adopts entries from the newest cockpit pin (`PIN_CATCH_UP_FROM`, 18.11.4) in four kinds only: reports, guarded actions, signals and setup modules. An entry is adopted only when its script, plus every script and module folder that script runs (`PIN_SCRIPT_CLOSURE`), is byte-identical to 18.11.4 (`PIN_SCRIPT_SHA256`). Anything else is withheld, and the page names it.
- **It never changes command effects.** `resolveInstallCockpit` keeps the commands exactly as `resolveCockpitContract` resolves them. On a version with no pin, an effect is `null`, which runs as `outward` until a pin is written. D62 says the same ("treats every command as outward until a pin is written"), and so does the page's note (`catchUpNote`, `app/src/screens/loomwright/model.ts`). For `automate`, the pinned effect is already `outward`, and `effectRank(null)` equals `outward`'s rank. So an update neither broadens it nor resets its Auto mode (`cockpit-updates.ts`).
- **Who reads the adoption:** the readiness checklist (`readiness.ts`), reports (`reports.ts`), capabilities (`capabilities.ts`), Wright's guide context (`brain/context.ts`) and the Loomwright page. Nothing in the run launch path (`kernel/src/automate/launch.ts`), the coordinator wake (D63) or the lane answer path (`lane-view.ts`) reads it.

## What the live store shows (read-only, `~/.loomwright-studio`)

- Adoption rows: 18.11.5 at 02:55Z, 18.11.7 at 06:44Z, 18.11.8 at 10:18Z and 18.11.9 at 13:09Z. Each one adopted 4 reports, 0 actions, 0 signals and 5 setup modules.
- **All four were partial.** In each of 18.11.5, .7, .8 and .9, the closures of `scripts/automate-helpers.sh` and `scripts/janitor-report.sh` differ from 18.11.4. The other eight pinned scripts match. Those two closures pull in nearly every automate script, so they will differ on almost every release. That withheld `backlog`, `janitor`, `janitor-act` and all three signals each time.
- Around the four presses there was no denied or held `tool_decision`, no approval for a Loomwright command, and no action-mode reset. The day's 201 `admission_refused` events are all `agent_sessions_at_once`: the LW Manager's one-session limit, which is unrelated to catch-up.

The cause of the lane-resume stalls the run attributed to the click is **not identified**. Nothing found here links them.

## Options considered, for the record (not taken)

- **A. Catch up automatically when every pinned closure reads without error.** A missing or unreadable file, or one outside the install, keeps the button and shows the reason. Bytes that differ are withheld exactly as the click withholds them. Each automatic catch-up is recorded as an event with the version and the entries adopted. This widens nothing the click wouldn't: the adopted entries are the same bytes the 18.11.4 pin was read from. It would have fired on all four 2026-12-09 updates. But it would not have changed command effects, or anything on the run path.
- **B. Catch up automatically only when nothing is withheld.** It would have fired on none of the four. `automate-helpers.sh` and `janitor-report.sh` change nearly every release, so in practice it would rarely fire.

Neither option makes commands stop counting as outward. Only a cockpit pin for the version does that (D53, D62), or a contract that declares command effects. Making it automatic would let the kernel trust command effects nobody has read, which the safety kernel (invariant 3) forbids.

## Next step if this comes back

Find what actually held the lane resumes on 2026-12-09, from what the owner saw each time, before changing catch-up.
