# Pause

Part of [Phase 5 features](../ARCHITECTURE.md#phase-5-features). Built and documented by **item 05** (pause new work, without killing running sessions), in the console's `pause.ts` part (`kernel/src/console/pause.ts`). While paused, no trigger fires and no session starts or resumes. Sessions that are already running finish their turn. The state is durable in the events log, as the kill switch's is.

**Routes:** `POST /pause` and `POST /unpause`. `POST /resume` also releases a pause, and `GET /status` gains `paused` (and, with D51, `pause_origin` while paused). **CLI:** `studio pause` and `studio unpause`.

**Contract types it fills** (`app/src/api/contract.ts`): `PauseResponse`, `StatusBody.paused`, `StatusBody.pause_origin` and `ResumeResponse`.

It is a mechanism (invariant 1), and only the owner controls it (invariant 3): no tool or handler can pause or release. One due work may engage it, never release it: the owner's [away setting](#away) (D51), which is off unless the owner turns it on. Only the owner's `POST /unpause` and `POST /resume` release a pause, whoever began it; the rail denies a session's `studio unpause` and `studio resume` (`pause_release_blocked`, see [approvals](approvals.md)). The pause is the menu bar's "Pause all" (owner decision 2026-10-20). The kill switch (`POST /stop-all`, `studio stop --all`) is unchanged: it is still the immediate stop and kill of everything. Pausing never calls it.

## The state

Two events in the append-only `events` log, each with payload `{by: "owner", via}` and actor `kernel`:

- `pause_engaged`: appended by every `POST /pause`, so every call is audited, even on a kernel that is already paused. The away setting's trip appends the same kind with payload `{by: "away", via: "away", seen_at, ask_id}` ([Away](#away)).
- `pause_released`: appended by a `POST /unpause` or `POST /resume` that finds the kernel paused. A release with nothing to release appends nothing.

The kernel is paused exactly when the latest of the two is `pause_engaged` (`pauseState` / `isPaused`, read the same way as `killSwitchState`). `since` is the first `pause_engaged` after the last release. Nothing holds it in memory, so a restart (launchd's KeepAlive, a crash, `kill -9`) never releases it: a new kernel over the same data dir is still paused. `PauseState` is exactly `{paused, since}`; who began the pause is a separate read, `pauseOrigin`, which returns the `by` of that same first `pause_engaged` (`away`, else `owner`) and `null` when not paused. `GET /status` carries it as `pause_origin` only while paused.

`via` is `cli` when the request body is `{"via": "cli"}`, which `studio pause` and `studio unpause` send, and `api` otherwise. The app sends no body (the contract declares none), so its pauses record `api`. A release by `POST /resume` takes `via` from the `x-studio-client` header, as `POST /sessions/:id/abandon` does. The `studio` CLI sends it (`cli`) on every request (D51), so `studio resume`'s releases record `cli`; the app's record `api`.

## The routes

| Route | Change | Answer |
|---|---|---|
| `POST /pause` | Appends `pause_engaged`. | `200 {paused: true}` |
| `POST /unpause` | When paused: appends `pause_released` and wakes the work the pause parked (see [Admission](#admission)). Otherwise nothing. | `200 {paused: false}` |

Both answer the contract's `PauseResponse`. Both run their change through the request's `serialized`, the API server's one POST queue, so a pause never interleaves with a stop-all, resume, abandon, or a session's stop or kill. A request with no queue (a composition that gives none) answers `503 {error: "serialized_unavailable"}` and records nothing. Any other failure is rethrown, so the API answers `500 {error: "internal_error"}` and records a `route_failed` event naming the `console` contributor. The change is a few store reads and one transaction, so it holds the queue only briefly.

`GET /status` has `paused: true | false`. It is always present on this kernel; the contract marks it optional for kernels from before item 05.

## The CLI

`studio pause` and `studio unpause` are the part's contributed subcommands. Each sends one `POST` with `{via: "cli"}`. On `200` it prints the state and exits 0. On any other answer it prints `studio: kernel API answered <status> to POST <path>: <error>` on stderr and exits 1, and with arguments it prints its usage and exits 2.

`studio status` prints a `paused:` line (`paused: no`, or `paused: YES, …` naming `studio unpause` and `studio resume`), and `studio status --json` has the field. An away pause's line names its origin: `paused: YES (the away setting paused it: you were not seen), …`; an owner pause's line is unchanged. A daemon from before item 05 sends no `paused`, so no line is printed.

`studio resume` reads `GET /status` just before its `POST /resume`, because the answer (`{engaged: false}`) doesn't say what was released. With a pause it prints `pause released: new work runs (the kill switch was already off)`, or, with the kill switch engaged too, `kill switch off and pause released: …`. Otherwise it prints `kill switch off: the event loop is running`, as before. The read is best effort: if it fails, the resume goes ahead and its own answer decides the exit code and any error line. A pause sent by another client between the two requests is released but not reported.

## What a pause does

### Triggers

The loop keeps running while paused (unlike the kill switch), so due triggers are still processed. A due instant that falls inside a pause window, from the first `pause_engaged` after a release to the next `pause_released` (still open while paused), is recorded and never fired. So is any instant processed while the kernel is paused, even one that came due just before the pause and hadn't been processed yet, so nothing fires during a pause. Each instant is counted for the kill switch first, then the pause, else it fires:

- If every due instant fell inside a kill-switch or pause window, the trigger gets `last_result = missed_kill_switch` when any fell inside a kill-switch window, else `missed_paused`, and one `trigger_missed` event (`reason: kill_switch` or `paused`, carrying `missed_paused` when non-zero). A `once` trigger is then spent. Nothing is posted and no message is queued.
- If some fell outside, it fires once, and `trigger_fired` also carries `missed_paused` (the count left unfired).

The instant's work step is done either way, so an instant recorded during a pause is never fired after the release. A `cron` trigger's next instant after the release fires as usual. The playbook-not-enabled check still comes first. The trigger rules are in [triggers](triggers.md#missed-fires).

### Admission

The kernel's admission check (`admissionFor` in `kernel/src/kernel.ts`, wired with `isPaused` over the kernel's store) refuses every session start and resume while paused, with reason `paused` and `retryAt: null`. It refuses before the budget is asked, so a paused refusal writes no `admission_refused` event and no `notify`. Every start and resume goes through it: the brain's start and its resume of an interrupted session, playbook runs, delegation, dry runs and the session manager's auto-resume retries.

`POST /ask` still answers `202` and queues the message, because the brain doesn't check the pause. Its message waits. When the loop delivers the event, the refusal parks it under the loop's usual rule: one `event_parked` (`reason: paused`), no second notify, and the brain message is `parked`. With no `retryAt`, the park lasts `DEFAULT_PARK_MS` (1 h).

The release wakes the parked work in the same transaction as `pause_released`: every `pending` queue row whose latest `event_parked` has `reason: paused` and whose `not_before` is later than the release gets `not_before` set to the release time, so it runs on the next tick. A row parked again for another reason since (for example `cap_parked`) keeps its later `not_before`.

**Long pauses:** a row parked by a pause is redelivered every `DEFAULT_PARK_MS` while the pause lasts and parked again, with another `event_parked` each hour and never a notify. A pause shorter than an hour parks each event once.

### Running sessions

Nothing in the pause path calls `stopSession`, `stopAll` or `loop.stop()`. A session whose stream is live finishes its turn and ends with its own outcome (for example `completed`), and no `session_stop_requested` is written.

An auto-resume retry (the session manager asking admission again before attempt 2 or later of a resume) is a new launch, so a pause refuses it. The session goes back to `interrupted` (`reason: admission_refused`, `refusal: paused`, `retry_at: null`) and stays resumable. It is never `failed`.

## Resume

`POST /resume` releases the kill switch when it is engaged (`kill_switch_released` and `loop.start()`, as before) and also releases the pause when paused (`pause_released` and the wake above), because the owner chose that resume clears it. It still answers `{engaged: false}` (`ResumeResponse`). With both engaged, one `POST /resume` releases both and `GET /status` then shows `kill_switch.engaged: false` and `paused: false`. With only a pause, it releases the pause.

## Away

Built by D51, in the console's `away.ts` part (`kernel/src/console/away.ts`). The owner can let scheduled work pause itself when they have been away a long time: every scheduled fire is real spend on the owner's API key (D42, invariant 9). It is off by default and ships no threshold (invariant 1). The kernel owns the timer and the state (invariant 2), and it reuses the pause above: there is no second pause state, flag or table.

**Routes:** `GET /away`, `PUT /away` (`{after_days, wait_hours}`), `POST /away/off`, `POST /away/keep` ("Keep running"); each answers `{away: AwayState | null}` (`null` while off). `GET /status` gains `away` (only while the setting is on) and `pause_origin` (only while paused). **CLI:** `studio away` (show), `studio away set <days> <hours>`, `studio away off`, `studio away keep`. **Contract types** (`app/src/api/contract.ts`): `AwaySetting`, `AwayAsk`, `AwayState`, `AwayResponse`, `PauseOrigin`, `StatusBody.away` and `StatusBody.pause_origin`.

### The setting

`<dataDir>/config/away.json` holds `{"after_days": N, "wait_hours": H}`: ask after N days without an owner act, pause H hours after the ask. Both must be whole numbers of at least 1 (at most 3650 days and 8760 hours, a bound on the date math, not a default); anything else, a missing field or an extra key is `400 invalid_input` with a `message`, and nothing is stored. No file means off. A file that is unreadable or not a valid setting (a hand edit gone wrong) also reads as off: the kernel never guesses a threshold. `PUT /away` writes the file and marks the owner seen, so a new away period starts; `POST /away/off` removes it and the seen file. Each change appends one `away_setting_changed` event (`{after_days, wait_hours}`, both `null` for off; an off while already off appends nothing). Turning it off never releases a pause.

The files are under `config/`, which the rail protects from every session (`PROTECTED_DATA_DIRS`): a Write, Edit or Bash command naming `config/away*.json` is denied `protected_kernel_path`. The away part has no tools, so no session reads or writes the setting through the kernel, and the rail denies every `studio away …` (`away_setting_blocked`, see [approvals](approvals.md)).

### Seen

`<dataDir>/config/away-seen.json` holds `{"seen_at": "<iso>"}`, the last owner act, written atomically and only while the setting is on. "Seen" is strict (the owner's amendment to D51): only an owner act the kernel can attribute marks it.

- The API server's seen hook (`noteOwnerSeen` in `kernel/src/api/server.ts`) runs just before a `2xx` answer to an authenticated request that is not a `GET` or `HEAD`, and marks `seen_at` as the request's arrival time when `countsAsOwnerSeen` says it is an owner act: any app request (no `x-studio-client: cli` label), on any route; and a `studio` CLI request (`x-studio-client: cli`, which the CLI now sends on every request) only on an approval decision (`POST /approvals/:id/approve|deny`), a chat message (`POST /ask`), `POST /pause`, `POST /unpause` or `POST /resume`. A failed write never changes the answer.
- **The session marker.** The kernel sets `STUDIO_SESSION_ID=<session id>` in the environment of every process it spawns for a session, at a start and at every resume attempt (`SessionManager`'s spawn, set last so an inherited value never wins; `STUDIO_SESSION_ENV` in `kernel/src/sessions/kernel-env.ts`, a name no Loomwright contract may use). The `studio` CLI forwards it as the `x-studio-session` header. A request carrying that header is never counted as seen, on any route, `POST /pause` included, and one that would change the setting or answer its ask (`PUT /away`, `POST /away/off`, `POST /away/keep`) is refused `403 session_refused` before routing.
- `GET /status` polling, the app being open, an agent's tool calls, sessions, delegations and `kernel_notify` never touch it: they are not requests to the API at all, and only the seen hook and the away routes call `markOwnerSeen`.
- The away write routes mark it themselves: a set (`PUT /away`) and Keep running (`POST /away/keep`, `409 away_off` while off) are owner answers, and a marked request never reaches them.

### Ask, trip and release

The part's one due work (`awayDueWork`) runs every loop tick and reads everything fresh, from the files and the `events` log:

1. Setting off: nothing, ever.
2. No seen marker yet (a setting written by hand): the tick writes `seen_at` = now, which starts the period, and nothing else. It never asks at once.
3. Already paused (by the owner, or an earlier away pause): nothing.
4. Before `seen_at + after_days`: nothing.
5. No ask yet this period (no `away_ask_posted` whose `seen_at` is the current one): one notification with source `kernel:away` through `recordNotification` (so the notifier's at-most-once delivery and its `loomwright-studio://notifications/<id>` deep link apply) and one `away_ask_posted` event (`{seen_at, pause_at}`, `pause_at` = now + `wait_hours`), in one transaction. The body names `seen_at`, the `pause_at` time, and says that any action in Studio, or Keep running (Settings, or `studio away keep`), keeps scheduled work running. Later ticks during the wait record nothing.
6. At or after the ask's `pause_at`: the existing `pause_engaged`, payload `{by: "away", via: "away", seen_at, ask_id}` (`ask_id` is the `away_ask_posted` event's id), and nothing else.

Any counted owner act moves `seen_at`, so a new period starts and nothing of the old one fires: an act during the wait means no pause lands. After an away pause, an owner act (Keep running, a chat message, a set, another `POST /pause`) starts a new period but does not release the pause: only `POST /unpause` and `POST /resume` (the app's release and `studio unpause` / `studio resume`) release it, exactly as for an owner pause, and the release is recorded `{by: "owner", via}`. No away code path calls `stopSession`, `stopAll`, `loop.stop()` or `releasePause`; running sessions finish their turn as under any pause.

Because the state is the files and the `events` log, a restart during the wait does not re-send the ask, and the pause lands once the stated `pause_at` has passed; a restart after the pause leaves the kernel paused, with origin `away`.

### Honest limits

- **Tick granularity.** The pause lands on the first loop tick at or after `pause_at`, not to the second; after a long kernel downtime the first tick posts the ask (the kernel never pauses without having asked first), and the pause follows `wait_hours` later.
- **A CLI-only owner is seen less.** Under the strict rule, an owner who uses only the `studio` CLI is seen only through approval decisions, chat messages (`studio ask`), pause, unpause and resume (and `studio away set` / `keep`). Other CLI verbs (`studio stop --all`, `studio playbooks …`, `studio triggers …`) do not count. The cost of a false "away" is one question (the kernel asks first); a false "present" would silently defeat the safeguard.
- **A release the kernel did not count.** The rail denies a session's direct `studio unpause` and `studio resume` (`pause_release_blocked`). If a pause is still released by a request that did not move `seen_at` (a session reaching the release indirectly, with the marker), the next tick engages the pause again for the same ask: only the owner's own act ends the period.
- **The marker is a label, not a credential.** It works because the CLI forwards it from its environment. A session process that unsets or overrides `STUDIO_SESSION_ID` before running `studio`, or calls the API another way, is not marked; the rail's word-level reading has the same limit as the approval decision block (`env studio …`, `sh -c`, a script, or a raw `curl` with the token, the wa-f limit). Such an indirect release without the marker both releases the pause and counts as seen, so it also restarts the away period. Whether the Agent SDK's Bash tool passes the spawned process's environment through to the commands it runs is NEEDS VERIFICATION ([OPEN_QUESTIONS](../OPEN_QUESTIONS.md)).
- **Raw `curl`.** A request to `/away` needs the API bearer token, which lives in the Keychain, so the rail has no command word to deny; the existing wa-f token limit ([OPEN_QUESTIONS: "wa-f: a session that reads the Studio API token can decide an approval"](../OPEN_QUESTIONS.md)) applies unchanged. D51 records this as a deviation from the requirement's "denied by the rail".
