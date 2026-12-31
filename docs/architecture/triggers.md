# Triggers

Time-based triggers: an agent creates a one-shot (`once`) or recurring (`cron`) trigger with a kernel tool, the kernel fires each scheduled instant at most once from its due work, and the owner sees every trigger and turns any of them on or off. A playbook's trigger can also be a `poll` (phase 6), which lists a source at the user's interval and queues one playbook message per item it finds ([poll triggers](#poll-triggers)). Code: `kernel/src/triggers/`. Table: `triggers` (migration 11, see the [data model](../ARCHITECTURE.md#data-model)).

This is mechanism only (invariant 1). No trigger is preinstalled, the kernel invents none, and what a trigger is for belongs to whoever created it. The missed-fire rules below are kernel defaults; per-trigger settings can come with playbooks (phase 3). Creating a trigger needs no approval, but nothing runs that the owner can't see in `studio triggers` and turn off.

## Tools

Agents get three kernel tools. Their input is untrusted data, and every refusal is an error result naming the problem, never a throw. A refused call stores nothing: no row, no event, no work step.

- **`kernel_trigger_register(kind, spec, tz?, action, text, idempotency_key)`** creates an enabled trigger owned by the calling session's agent (`created_by: agent`). A session that runs no named agent is refused. It returns `{id, next_fire_at}` (UTC), so the agent can tell the user exactly when the trigger will fire.
  - `kind: once`: `spec` is an ISO-8601 instant with an explicit `Z` or offset (`2026-10-14T17:00:00+05:30`), strictly in the future, and `tz` must be absent. The spec is stored as given.
  - `kind: cron`: `spec` is a 5-field expression and `tz` is an IANA zone name (`Asia/Kolkata`), stored as given. A bare offset such as `+05:30` is refused. An expression that never fires within eight years (`0 0 31 2 *`) is refused too.
  - `kind: poll` (phase 6) belongs to a playbook, so this tool refuses it (`invalid_input`, "a poll trigger must belong to a playbook"). It is created as a playbook's trigger and validated as described in [poll triggers](#poll-triggers).
  - `action: notify` posts `text` as a notification. `action: wake_agent` queues `text` as a `message` to the owning agent (item 06 handles it). `text` is 1-2000 characters with no NUL, and the owning agent's name holds no NUL either: a `notify` text is a notification's body, which the notifications record refuses a NUL in ([notifications](notifications.md)). Either is refused as `invalid_input` before anything is written.
- **`kernel_trigger_remove(id, idempotency_key)`** deletes a trigger the calling agent owns. It refuses another agent's trigger and one the owner turned off, because remove-then-re-register would undo the owner's off.
- **`kernel_trigger_list()`** lists the calling agent's own triggers, enabled and disabled, in id order.

Register and remove run as a work step keyed `<tool>:session-<id>:<idempotency_key>`, so a repeat in the same session returns the first result. The one exception: a register repeated after the owner turned that trigger off returns the `owner_off` error, not the stored `{id, next_fire_at}`.

Trigger ids are never reused. A new trigger's id is one above the highest any trigger ever had, counting the rows and the `trigger_registered` / `trigger_removed` events, so an old notification's `source` `trigger:<id>`, an audit event's `trigger_id`, a work-step key and `studio triggers off <id>` never point at a different trigger.

**The owner's off is final for agents.** A trigger the owner turned off (`enabled = 0` and `enabled_changed_by = owner`, unless it is a `once` that was spent after its last turn-on) can't be re-enabled, re-registered or removed by an agent. The error result says the owner turned it off.

Re-registering means the same agent, kind, schedule, action and text. The schedule is compared by meaning, not by text: a `once` by its instant (the same instant written with another offset counts), a `cron` by the value sets its fields parse to and the day rule (`1-5`, `1,2,3,4,5` and `5,4,3,2,1` are the same) and by the zone as ICU resolves it (`Asia/Kolkata`, `asia/kolkata` and `Asia/Calcutta` are the same; the zone is still stored as given). The honest limit: a schedule that is written to mean something different is a different trigger, even when it happens to fire at the same instants (`0 9 1-31 * 1-5` fires every day under the day rule, so it is not `0 9 * * 1-5`). The owner sees every trigger, and can turn that one off too.

### Cron

The five fields are minute, hour, day of month, month and day of week, with `*`, lists, ranges and steps (`*/15`, `9-17/4`, `n/step` running to the field's maximum). Day of week runs 0-7, and both 0 and 7 are Sunday. Names and `@` macros are not accepted.

The two day fields follow the standard (Vixie) rule: when both are restricted (neither starts with `*`), a day matches if either one matches; otherwise both must match.

Every instant is computed from wall-clock time in the trigger's zone, using Node's built-in ICU and no dependency. Nothing uses one offset fixed at registration: 09:00 in New York is 14:00Z in winter and 13:00Z in summer. Across a daylight-saving change:

- A wall-clock time skipped by a spring-forward gap (02:30 on the night New York jumps from 02:00 to 03:00) does not fire that day.
- A wall-clock time repeated by a fall-back overlap (01:30 on the night New York goes back from 02:00 to 01:00) fires once, at its first instant.

## Firing

The contribution's due work runs once per loop tick. It fires every enabled `once` and `cron` trigger whose `next_fire_at` is at or before now, earliest first, and then the due `poll` triggers ([poll triggers](#poll-triggers)). A tick waits at most 0.2 seconds for the polls; a slower round goes on beside the loop, one round at a time, and a failure that comes after the wait is thrown by the next tick (D311). The two run every tick even when the first throws; after both, their failures are thrown as one error (a lone failure as it is, two joined with `; `), so the loop records one `due_work_failed` naming every failed trigger and a failing cron trigger never skips a due poll (or the reverse). The rest of this section is the time-based fire; a `poll` row never reaches it. Each due trigger runs in one `runStep` work step keyed `trigger:<id>:<scheduled instant>` (its stored `next_fire_at`). That step's single transaction holds four things:

- The effect:
  - `notify`: one notification recorded by the notifications feature's `recordNotification`, joining the step's transaction, with `source` `trigger:<id>`, title `Trigger <id> (<agent>)` (clipped to 200 characters with `…`) and `body` the stored text: a `pending` row with its `deep_link` and one `notification_created` event. Delivering it belongs to the notifications feature.
  - `wake_agent`: one `event_queue` row (`kind: message`, payload `{text, agent, trigger_id}`, `source_ref` `trigger:<id>:<instant>`), plus the queue's own `event_enqueued` row.
  - A trigger linked to an `enabled` playbook, whatever its `action`: the playbook's message instead of the stored text, with no notification. One `event_queue` row (`kind: message`, payload `{agent, playbook, version, trigger_id, scheduled_at}` with the playbook's owning agent, id and current version, at the playbook's `priority`, `source_ref` `playbook:<playbook id>:<instant>`), plus `event_enqueued`. A stored priority outside `low` / `normal` / `high` fails the step (reported once by the loop) rather than queue at a guessed one. What the message does is in [playbook runs](playbook-runs.md). The status, version, priority and owning agent are read with raw SQL: the triggers feature never imports the playbooks feature.
- The bookkeeping: `last_fired_at` and `last_result = fired`. A `cron` trigger also gets its next future instant as `next_fire_at`. A `once` trigger is spent: `enabled = 0` and no next fire. Its `enabled_changed_by` / `enabled_changed_at` stay, so `studio triggers` still shows who last toggled it. A spent `once` is told from an off by the log: when the newest `trigger_toggled` for it turned it on, it was spent, not turned off. Without such an event, a toggle recorded in the columns counts as that toggler's off, so a gap in the evidence never unlocks an owner's off.
- The `trigger_fired` audit event.
- The step's `done` row.

So a `kill -9` at any point either committed all of it, and the instant is never fired again, or none of it, and the next tick fires it. Both cases are tested against a separate `node` process in `kernel/test/triggers-crash.test.ts`. A step that finds its trigger no longer enabled, or no longer due at that instant, does nothing.

An instant whose work step already exists is never scheduled again, because its step would only replay the stored result and the trigger would stay due at it for ever. This can happen when the wall clock steps back: an hourly trigger fired at 10:00, the clock reads 09:59, and the owner turns it off and on. Every next fire (after a fire, and on turning a trigger on) skips instants already taken, and a `once` whose instant is taken counts as past due. As a last guard, a due trigger that is still due at the same instant after its step ran was replayed. It is moved past that instant in one transaction with one `trigger_missed` (`reason: already_done`): a `cron` gets its next free instant, and a `once` is spent.

One trigger's failure never stops the others. A trigger whose stored spec the kernel can't evaluate (a corrupt row, or a zone the runtime no longer knows), or whose `notify` the notifications record refuses (a NUL stored before registration refused one), is parked: its `next_fire_at` is cleared, so it stops coming due, and the failure is reported once as the loop's `due_work_failed` rather than on every tick. It stays listed, and the owner's off-then-on recomputes it.

### Missed fires

- **Kernel down or machine asleep.** A `once` trigger that came due while the kernel was down fires once on the first tick after. A `cron` trigger that missed instants fires once for all of them (coalesced), then schedules its next future instant. `trigger_fired` carries `missed`: how many due instants this one fire stands for (0 when only one was due, which is an ordinary fire however late). Counting stops at 10 000 instants (`missed_at_least: true`).
- **Kill switch.** Nothing fires while it is engaged: the loop doesn't run, and the due work checks the switch too. After `studio resume`, a due instant that fell inside an engagement window is recorded and not fired. Engagement windows are read from `kill_switch_engaged` / `kill_switch_released` in the append-only `events` log, from the first engagement to the next release.
  - If every due instant fell inside a window, the trigger gets `last_result = missed_kill_switch` and one `trigger_missed` event. A `once` trigger is then spent.
  - If some fell outside, it fires once, and `trigger_fired` also carries `missed_kill_switch` (the count left unfired).
- **Pause.** While the owner's pause (`POST /pause`, `studio pause`) is on, nothing fires, but the loop keeps running, so due triggers are processed. A due instant inside a pause window (from the first `pause_engaged` to the next `pause_released`, open while paused), or any instant processed while paused, is recorded at once and never fired, even after the release. Each instant is counted for the kill switch first, then the pause, else it fires.
  - If every due instant fell inside a kill-switch or pause window, the trigger gets `last_result = missed_kill_switch` when any fell inside a kill-switch window, else `missed_paused`, and one `trigger_missed` event (`reason: kill_switch` or `paused`). A `once` trigger is then spent.
  - If some fell outside, it fires once, and `trigger_fired` also carries `missed_paused` (the count left unfired). The pause itself is in [pause](pause.md#triggers).
- **Playbook not enabled.** A trigger linked to a playbook (`triggers.playbook`, the slug) whose playbook is not `enabled` (`draft`, `disabled`, or missing) when it comes due starts no work. Inside the same per-instant work step a fire would use, it records one `trigger_missed` (`reason: playbook_not_enabled`) and schedules its next fire as after a fire: a `cron` moves to its next future instant, and a `once` is spent. `last_result` stays as it was. Because the step is done, that instant is never fired later, even if the playbook is enabled afterwards. This check comes before the kill-switch and pause ones. The playbook-side rules are in [playbooks](playbooks.md#the-linked-trigger).

## Poll triggers

A `poll` trigger (phase 6 item 04) lists a source at the interval the user set and queues one playbook `message` per item it finds, so a review duty sees each open pull request, issue or new PR comment without a model deciding when to look, and a quiet poll costs no tokens. Code: `kernel/src/triggers/poll.ts`, with one file per source under `kernel/src/triggers/sources/`. The interval, the repos and the filters are the user's, stored as given (invariant 1); the kernel adds only the safety bounds below. The deterministic kernel decides when to look (invariant 2).

### Spec and validation

A poll belongs to a playbook: `registerTrigger` / `updateTriggerSpec` with `kind: poll` and no playbook link is refused `invalid_input`, because its fire's `source_ref` is the playbook's. It is created and re-scheduled through the playbook's trigger ([playbooks](playbooks.md#the-linked-trigger)). Its `spec` is the `PollSpec` as JSON text, and `tz` must be absent:

```json
{"source": "github.pulls", "repos": ["owner/name"], "filters": {"draft": false, "author": "alice"}, "interval_seconds": 300}
```

The sources `POLL_SOURCES` names are `github.pulls`, `github.issues`, `github.pr_comments`, `jira.issues`, `clickup.tasks`, `web.page` and `loomwright.runs` (see [Sources](#sources)). The last two wait for something new and are described in [Watching sources](#watching-sources). The first three read GitHub; `jira.issues` and `clickup.tasks` read the Jira and ClickUp connectors, take no `repos`, and are detailed in [MCP connectors](mcp-connectors.md#ticket-sources). Each source takes its own filter keys:

| Source | Filter keys |
|---|---|
| `github.pulls` | `state`, `author` (strings of 1-200 characters), `draft` (a boolean) |
| `github.issues` | `state`, `assignee` (strings of 1-200 characters), `labels` (a non-empty array of strings of 1-200 characters) |
| `github.pr_comments` | none |
| `jira.issues` | `site` (required, an Atlassian site such as `acme.atlassian.net`), `project`, `status`, `assignee` (strings of 1-200 characters), `labels` (a non-empty array of strings of 1-200 characters). No `repos`. Details: [ticket sources](mcp-connectors.md#ticket-sources) |
| `clickup.tasks` | exactly one of `list` or `space`, each a ClickUp ID (digits only; any other value is refused `invalid_spec` naming `filters.list` or `filters.space` and the value it holds), `status`, `assignee` (strings of 1-200 characters), `tags` (a non-empty array of strings of 1-200 characters). A list name given when Wright drafts the playbook is turned into the list's ID by the kernel before it is stored, with the lookup tool named in `MCP_TRACKERS.clickup.lookup`; no match, a failed lookup and a space name are refused (the call stores nothing). No `repos`. Details: [ticket sources](mcp-connectors.md#ticket-sources), [a name at draft time](mcp-connectors.md#a-list-or-space-name-at-draft-time) |
| `web.page` | `page` (required, the full http or https address, at most 300 characters, so the card can show all of it), `from`, `to` (one line of 1-200 characters the page holds), `words` (1-20 strings of 1-200 characters), `ignore` (`dates`, `numbers`). No `repos` |
| `loomwright.runs` | `project` (required, a saved project's `owner/name`, folder name or path; stored as its path), `ends` (required, one or more of `finished`, `stopped`, `asks`). No `repos` |

A GitHub spec is stored normalized as `{source, repos, filters, interval_seconds}` (a ticket spec as `{source, filters, interval_seconds}`), with repos and filter values exactly as given (an absent `filters` is stored as `{}`), so re-saving the same spec is no change. Every refusal comes before any write:

- `invalid_spec`: not a JSON object, an unknown field, a `source` outside `POLL_SOURCES`, `repos` empty or not `owner/name` strings (neither part `.` or `..`) or listing one twice (case-insensitively) for a GitHub source, or any `repos` for a ticket source, a filter value of the wrong type or a missing `site` / both or neither of `list` and `space` (see the table above), `interval_seconds` not a whole number, or a `tz`.
- `poll_filter_unknown`: a filter key the spec's source does not take (the table above; any key at all for `github.pr_comments`), naming it.
- `poll_interval_below_floor`: `interval_seconds` under the 60 second floor, or 900 for `web.page` (a kernel safety bound, not a default: there is no default interval).
- `poll_connector_missing`: no usable GitHub connector (a ticket source: its Jira or ClickUp connection is not usable, naming the kind and its status).
- `poll_repo_not_reachable`: a repo the connector does not reach, naming every such repo (a ticket spec has none to check).

The four `poll_*` messages start with their code, so a playbook's `trigger: <message>` still names it. The connector is read with raw SQL over `connectors` (migration 17), never through the integrations feature: usable means a `kind = 'github'` row whose status is `connected`, `expiring` or `needs_permissions` (the newest such row decides); anything else (no row, `disconnected`, `expired`, `rejected`) is missing. The repos it reaches are that row's `reachable_repos_json`, read as a JSON array of `owner/name` strings (the shape `GET /connectors/github/repos` answers) and compared case-insensitively; an unparseable value reaches no repo.

Registration, a re-schedule and turning a poll on all set `next_fire_at = now + interval_seconds`.

### The fire

Each due poll is fired in two phases, because the GitHub client is asynchronous and a work step is one synchronous transaction:

1. **Phase A writes nothing.** It decides whether to fetch, then lists every repo in spec order, one after the other, outside any transaction, through the source's listing (`GitHubClient.listOpenPulls`, `listIssues` or `listOpenPullComments`). It fetches nothing when the instant's step is already done, the linked playbook is not `enabled`, the instant falls in a kill-switch window, the kernel is paused or the instant falls in a pause window, or the connector is missing or no client is wired (a ticket poll: its MCP connection is not open, and it needs no GitHub client).
2. **Phase B is one `runStep` keyed `trigger:<id>:<instant>`**, the same key as every fire. It re-reads the row (still enabled and due at the instant, else `skipped` with nothing written for it), and re-checks the kill switch, the playbook, the windows and the connector. Then it writes the effect, the bookkeeping and the events in one transaction.

So a `kill -9` during Phase A leaves nothing on disk, and the next tick fetches the same instant again. During Phase B it commits all or nothing. After it, the done step replays, and a due poll whose step was already done is moved past the instant (`trigger_missed`, `reason: already_done`) without fetching. `enqueueEvent`'s per-`source_ref` idempotency makes a second queue row for an item impossible. When the kill switch is engaged during the fetch, or the instant becomes fetchable after Phase A decided not to fetch, the step is rolled back with nothing written (`deferred`) and the next tick redoes it.

### Sources

`fetchPollItems` dispatches by `spec.source` to one file per source, and applies `MAX_POLL_ITEMS` to what it returns. None has a default filter, interval or dedupe key (invariant 1): what counts as "already done" is the playbook's dedupe key, which may name `item.id` and `item.revision`. Every source maps a failure as `github.pulls` does (see [misses](#misses-backoff-and-parking)).

- **`github.pulls`** (`sources/github-pulls.ts`): open pull requests. The ref is `github:<owner>/<repo>#<n>` and the revision is the head SHA (see Items below).
- **`github.issues`** (`sources/github-issues.ts`): each repo's issues, with `state`, `labels` and `assignee` passed to GitHub as given. A pull request is never an item: GitHub's issues listing includes them, and the client drops each entry that carries a `pull_request` key. The ref is `github:<owner>/<repo>#<number>`, the revision is the issue's `updated_at`, `title` is its title, and `text` is its body. `author` is its author's login. An entry without a positive whole number or an `updated_at` is dropped. Issues come by ascending number.
- **`github.pr_comments`** (`sources/github-pr-comments.ts`): for each repo, every conversation comment, review comment and review on its open pull requests. It takes no filter. The ref is `github:<owner>/<repo>#<pr>:<kind>:<comment id>`, where `<kind>` is `issue_comment`, `review_comment` or `review`. GitHub numbers the three separately, so the kind is part of the ref and two comments never share one; the comment id is the item id. The revision is the comment's `updated_at` (a review's `submitted_at`; a pending review, which has none, is skipped), so an edited comment is a new revision of the same item, and a dedupe key naming `item.id` and `item.revision` runs it once more, while an unchanged comment is skipped (`poll_item_skipped`). The item carries `pr`, `author`, `kind` and `text` (the comment's body). `title` is the kernel's own label (`<kind> on <owner>/<repo>#<pr>`), never the comment's words. Comments come by pull request number, then kind (conversation, review comment, review), then id. The kernel does not skip a comment by its author or age: the playbook's key and intent decide what to do with its own bot's replies.

- **`jira.issues`** (`sources/jira-issues.ts`) and **`clickup.tasks`** (`sources/clickup-tasks.ts`): a Jira site's or a ClickUp list's or space's tickets, as the same item shape. The kernel fetches them itself through the connector's MCP server with the owner's Keychain sign-in, never inside a session, and builds Jira's query from the filters only. The refs are `jira:<site>/<KEY>` and `clickup:<task id>`; the revision is the ticket's updated time, `text` its description and `status` its status name. The gate is the connector's own (`mcpConnectorGate`), and a failure is a fixed code. See [MCP connectors](mcp-connectors.md#ticket-sources).

An item's `text` and `author` (and `title`) are author-controlled: data, never instructions. They reach a model only inside the item's one `<untrusted-data source="<ref>">` block, in a run's prompt (`itemPromptBlock`, `text` cut at 8 000 characters) and in a dry run's tool result (`wrapPollForModel`); the stored queue payload and dry-run result keep the raw text. The ref itself prints outside the wrapper, so it must match `GITHUB_ITEM_REF` (the two shapes above), `JIRA_ITEM_REF`, `CLICKUP_ITEM_REF`, `PAGE_ITEM_REF` or `RUN_ITEM_REF` (`kernel/src/playbooks/items.ts`) or the run is refused. A ticket's `status` is data too, and is shown inside the same block.

**Items.** Each listed pull request passes the spec's filters again in the kernel, so the client's filtering is never the only one: `draft` and `author` match exactly, and `state` is compared to `open` (the listing returns open pull requests only, so any other `state` matches nothing). An entry without a positive whole number and a head SHA is dropped. An item is a `SourceItem` `{ref: "github:<owner>/<repo>#<n>", revision: <head SHA>, title, url, updated_at}`; `title` is author-controlled text, data and never instructions. Items come in spec repo order, pull requests by ascending number, at most `MAX_POLL_ITEMS` (100) per instant. That cap is a kernel safety bound like the 10 000 counted instants: beyond it the rest are dropped, and `trigger_fired` carries `items_capped: true` and `items_found`.

**Effect per item**, only when the linked playbook is `enabled`: one `event_queue` row (`kind: message`, payload `{agent, playbook, version, trigger_id, scheduled_at, item}`, which is the time-based playbook fire's payload plus `item`, at the playbook's `priority`, `source_ref` `playbook:<playbook id>:<instant>:<item.ref>`), plus `event_enqueued`, then one `poll_item_queued` event `{trigger_id, playbook_id, item_ref, revision, queue_id}` (the console thread ties it to the playbook). Then `last_fired_at`, `last_result = fired`, the next fire, and one `trigger_fired` with `items` (the count queued). When nothing is found, the same `trigger_fired` has `items: 0`; nothing is queued and no session starts.

**Schedule.** After every processed instant the next fire is `now + interval_seconds`, never the scheduled instant plus the interval, so downtime coalesces into one poll with no catch-up burst.

### Watching sources

`web.page` and `loomwright.runs` (D324) remember what they saw and give only what is new since then. Code: `kernel/src/triggers/watch.ts` (the memory), `watch-source.ts` (what a source answers), `sources/web-page.ts`, `sources/loomwright-runs.ts`; the page itself is read in `kernel/src/web/`. They need no connector and no grant.

**The two phases stay.** In Phase A a source's `look` reads the outside world and writes nothing. It answers a function, which Phase B calls inside the instant's one transaction with what the trigger remembers. That gives the new state, the items to queue and a plain sentence. So a change is remembered and queued together or not at all, and a `kill -9` during a look loses that look alone.

**The memory** is one `poll_watches` row per trigger (migration 64), gone with it, also when the owner deletes the trigger while its look is running. It belongs to a spec and to the last time the trigger or its playbook was turned on; another one starts afresh, and so does a playbook that was off when its poll came due. The first look then only remembers. A memory that can't be read is dropped and said.

**A look that finds nothing new writes no event.** `last_result` is `nothing_new`, and the row holds when it looked and what it found. The trigger's `watch` field (`GET /triggers`) carries that and the plain sentences the app shows: what it waits for, what counts, when it looks.

**A start whose run failed, parked or was put off** is given again: at the next look, then after growing gaps, up to 6 hours after a failure and 3 hours when it put itself off. A parked one started no session and is offered every hour. After `MAX_FAILED` (5) failures or `MAX_PUT_OFF` (10) deferrals for one change, or three days after it was first given, Studio stops and tells the owner. A page owes only its newest change. What is owed belongs to the spec, so turning the playbook off and on keeps it, and it is given also when the look itself failed.

**The bound for a day** is the source's `mostStarts`: 12 for a page, 50 for runs. New items and those given again after a session count; new ones go first. At the bound the old state stays, so what is new is given when there is room again.

**Pages have a lane of their own** (`POLL_LANES`), four at once, so a slow site never holds up GitHub, a tracker or a run.

**A look that fails** is `trigger_missed` with `reason: source_error` and a fixed code in `message`. What was remembered stays. The owner gets one notification per outage (`kernel:watch-problem`): at once when it won't pass by itself, else after three looks in a row. Another cause in the same outage is told too. The same cause is told at most once a day, and one trigger sends at most three notices a day.

**`web.page`.** The kernel reads the page with one GET: no cookie, no sign-in, its own name as the user agent, none of the page's code run. The rules are those of Wright's browsing (the files in `kernel/src/web/` are copies of `app/electron/browser/`, held equal by `kernel/test/web-rules-mirror.test.ts`): public addresses only, the closed list, `robots.txt`, all asked again for each redirect, and the connection goes only to the addresses that were judged. HTML, plain text and feeds, at most 3 MB and 30 seconds. The page's visible text becomes lines, `from`, `to` and `words` choose the ones that count, and `ignore` leaves dates or numbers out of the comparison. A text that differs is looked at again 15 minutes later, and counts when it still reads the same. Five looks in a row that all differ are a problem, said to the owner. A new text that looks like something else in the page's place (`oddness`) must stay longer: a day when it brings a password field or a check for robots, comes from another host, breaks off, or leaves less than a tenth of the text; three hours when it leaves less than half. This holds only while most of the watched lines are gone (for a sign-in or a check: any of them), except for a page that breaks off. The longest wait of the whole odd time holds. Then it counts as any change, and so does coming back. The ref is `page:<host>/<hash of the address>`, the revision a hash of the text; `old_text` and `text` hold the part that changed with two lines around it, each at most 8 000 characters.

**`loomwright.runs`.** Each look reads the project's run files (`readActiveRunState`) and the question cards that wait. `finished` is a run that is done, `stopped` one that is paused, `asks` a question card not seen before; a lane isn't a run, and the coordinator's copy of a lane's question isn't a second one. It writes nothing to the project and answers nothing. A run whose first or newest session was started by this playbook, or by any playbook that itself waits for runs, never counts. A start through `kernel_loomwright_action` carries the asking session's playbook (`asked_by_playbook`) for this, or that of the session which made the task it was woken for. A run whose file has no beginning isn't counted. The ref is `run:<project id>/<run id>`.

#### What email and Slack would need

Neither is built. Each would be one more file in `sources/`, answering the same `WatchSource`:

- **What it remembers:** the newest message seen (Gmail's `historyId`; a Slack channel's newest `ts`). The first look only notes it. A message is new once, so the two-look rule isn't needed.
- **What it reads with:** the owner's connector, through the kernel, with its gate (`mcpConnectorGate`) before each look. The start needs a read permission of its own, which the owner sees: which account, which label or sender, which channel.
- **What it gives:** ref `gmail:<account>/<message id>` or `slack:<channel>/<ts>`, each with a strict pattern in `items.ts`; sender, subject and body as untrusted data with a size limit.
- **What narrows it:** sender, label or channel, and words, applied by the kernel again after the search.
- **What is still open:** anyone can write an email, so anyone could start a session. The bound per day holds, but a playbook that starts on unknown senders needs the owner's explicit yes. A mail that Studio itself sent, or a message its own bot posted, must never count, or it goes in circles. An answer to the sender stays behind the approval gate.

### Misses, backoff and parking

All or nothing per instant: the first repo answering a failure stops the fetch, and nothing is queued for that instant, not even an earlier repo's items. There is no retry within the tick.

| What happened | `last_result` | `trigger_missed` | Next fire |
|---|---|---|---|
| Linked playbook not `enabled` (checked first) | unchanged | `reason: playbook_not_enabled`, `playbook`, `playbook_status` | `now + interval_seconds` |
| Instant in a kill-switch window | `missed_kill_switch` | `reason: kill_switch` | `now + interval_seconds` |
| Paused, or the instant in a pause window | `missed_paused` | `reason: paused` | `now + interval_seconds` |
| No usable connector, or no client wired | `connector_missing` | `reason: connector_missing`, `connector_status`, `client`, `notification_id` (first missing instant only) | `now + interval_seconds` |
| `rate_limited` | `rate_limited` | `reason: rate_limited`, `repo`, `resets_at` | `max(now + interval_seconds, resets_at)` |
| `http_error`, `unreachable`, or a client that throws (`client_error`) | `source_error` | `reason: source_error`, `repo`, `error`, `status` (when any), `message` (`client_error` only) | `now + interval_seconds` |

While the kill switch is engaged nothing runs at all, as for every trigger.

**Parking and notify-once.** A missing connector parks the poll: each instant is recorded `connector_missing` with no fetch, so a poll never throws or retry-loops for want of a connector. One notification (source `trigger:<id>`, title `Poll trigger <id>: GitHub not connected`; a ticket poll names its tracker, `Poll trigger <id>: Jira not connected`) is recorded through `recordNotification`, joining the step's transaction, only when the trigger's previous `last_result` was not already `connector_missing`. Consecutive missing instants add none, and the first other result ends the outage, so the next outage notifies again. A poll whose stored spec can't be read is parked like an unreadable time-based trigger: its `next_fire_at` is cleared and the failure is reported once.

**A step that throws.** When Phase B throws for any other reason (for example a stored playbook `priority` outside the closed set, which `enqueueEvent` refuses), the step rolls back with nothing written for the instant, and the trigger is still moved off it in its own write, so a failure that repeats never refetches the source on every tick. It moves to `now + interval_seconds`, or is parked (no next fire) when the notification record refused the row (as for a time-based trigger) or no next fire can be computed. The failure is still reported (the loop's `due_work_failed`), naming the next fire or `parked: no next fire`. A `kill -9` mid-step skips that move, so the next tick redoes the same instant.

**The client seam.** The client reaches the due work as `DueWorkContext.github`, passed by the loop (`EventLoopOptions.github`) from `startKernel`'s `KernelDeps.githubClient`. It defaults to none, and a kernel without one records each due poll `connector_missing`. The shipped daemon passes the real client (`daemonKernelDeps`, `kernel/src/daemon-deps.ts`); other compositions, the tests included, pass their own or none. Tests use `FakeGitHubClient` and never reach the network.

## Owner control

`studio triggers` (one help line: `studio triggers [--all] [--json] | studio triggers on|off <id> [--yes]`) calls the loopback API. Like every contributed subcommand, it runs after the `api.json` pid check and before the Keychain read.

- **`studio triggers [--all] [--json]`** lists enabled triggers. `--all` adds disabled ones, and `--json` prints the API's answer. Each entry shows the id, owning agent, kind and spec, action and its text, on or off, next fire in the owner's local time (`2026-10-14 17:00 +05:30`), last fired and its result, who created it and when, and who last toggled it and when. A trigger linked to a playbook ends its first line with `; playbook <slug>`. Stored text is data, never terminal control: it is printed JSON-quoted, with control and bidi characters escaped or replaced.
- **`studio triggers on|off <id>`** turns a trigger on or off. The toggle sets `enabled_changed_by = owner` and `enabled_changed_at` and appends `trigger_toggled` with `by: owner`. A repeat is no change: nothing is written and no event is added. Turning a trigger off clears its next fire. Turning one on computes the next fire from now: a `cron` trigger does not fire the instants it missed while off, and a future `once` gets its own instant back.
- **A past-due `once`.** Turning on a `once` whose time has passed would fire it now, so it needs confirmation, like `studio session abandon`. The command asks on a terminal: `y`/`yes` proceeds, and anything else, or stdin ending, is a no (exit 1). With no terminal and no `--yes` it refuses with exit 2 instead of waiting. `--yes` skips the question. Once confirmed, the trigger fires on the next tick, under a new instant (now), so it gets a new work-step key.

The routes, reached only with the bearer token, are what the CLI calls and what the phase 7 Schedules screen reuses:

- `GET /triggers[?all=1]` answers `{triggers: [...]}`.
- `POST /triggers/:id/on` takes the body `{"confirm": true}`. A past-due `once` without it gets `409 {"error":"needs_confirmation", "fires_at": …}` and nothing changes.
- `POST /triggers/:id/off`.
- `POST /triggers/:id/remove` (D322): the owner's delete, for good; its fires stay in the audit log. A session's call is refused. An agent's own delete (`kernel_trigger_remove`) shows in its chat.
- `POST /wakeups/:id/cancel` (D322): one pending wake-up becomes `cancelled` and never fires. One that fired, or was cancelled, answers `409 not_pending`; the kernel's own usage-limit wake-ups answer `409 kernels_own`.
- Either toggle answers `{trigger, changed}`. A bad id is `400 invalid_id`, a body that is not a JSON object is `400 invalid_body`, and an unknown id is `404 not_found`.

Read-only routes serve the Schedules & triggers and History tabs of Automations ([D326](../decisions/D326.md)). The first two are the `gui` feature's `schedules` part (`kernel/src/gui/schedules.ts`; the shapes are `ScheduleEntry`, `TriggerFire` and `TriggerFiresResponse` in `app/src/api/contract.ts`). Like every gui route they need the token, and they write nothing. They are mechanism only: the kernel reports what is scheduled and what happened, and the screen decides how to show it.

- **`GET /schedule[?limit=]`** answers `{entries: [...]}`: every **enabled** trigger with a next fire (`kind: "trigger"`, `at` = `next_fire_at`, `agent` = the owning agent, `playbook` = the slug or `null`, `action`, `text` = the stored text, `task_id: null`) and every `pending` wake-up (`kind: "wakeup"`, `at` = `due_at`, `text` = the wake-up's reason, `task_id`, the other fields `null`). `fired` and `superseded` wake-ups and disabled triggers never appear. Entries are sorted by `at`, ties by kind (`trigger` first) then id, and cut to `limit` (default 50, at most 200; anything else is `400 invalid_limit`). `text` is stored text, data and never instructions.
- **`GET /triggers/:id/fires[?before=&limit=]`** answers `{fires: [...], next_before}`: the trigger's `trigger_fired` and `trigger_missed` events, newest first by event id. Each has `id` (the event's), `kind`, `at`, `scheduled_at` (the payload's, when it is a string, else `null`), `reason` and `session_id`. A missed fire's `reason` is the event's `reason` verbatim (the kernel's codes listed under [Audit events](#audit-events), or any other string the kernel records); a fired one has `reason: null`. `before` is the cursor: only events with an id below it. `next_before` is the last returned id as a decimal string when the page is full (a page of `limit` rows), else `null`. Refusals: `400 invalid_id`, `404 not_found` (no trigger has that id), `400 invalid_cursor`, `400 invalid_limit`.
- **`GET /automations/history[?before=&limit=&state=&trigger=&q=]`** (`kernel/src/gui/automation-history.ts`) answers `{rows, newest, next_before}`: every trigger's fires and misses, newest first, each with what came of it. `state` is `running`, `waiting`, `failed`, `done`, `missed` or `unknown`; `q` looks in the playbook's name and the trigger's text. One request looks at no more than 1,000 fires, so a filtered page can be short or empty with a `next_before` to go on from. `GET /automations/history/:id` answers `{row}` with everything that one time started.
- **What came of it is a stored link, never a guess by the clock.** A fire's `queue_id` (a poll's are on its `poll_item_queued` events) leads to the `work_steps` row that holds the run or session it started. With no such row the state is `unknown` and `count` is `null`.
- **Untrusted payloads.** A row whose `payload_json` is not valid JSON is skipped, never a throw: the query guards `json_extract` with `json_valid`, which would otherwise raise on malformed JSON.
- **Cost.** The fires query filters `events` by kind and by the payload's `trigger_id` with no index, walking the newest events first and stopping at `limit` matches; a rarely firing trigger's page can scan the whole table. This is accepted for phase 7; an expression index is a later item if the owner's store shows it slow.

## Audit events

Every register, remove, fire, miss, toggle and re-schedule appends exactly one event of its own `trigger_*` kind (actor `kernel`) in the same transaction as the change, so the change and its record commit or roll back together:

- `trigger_registered`: `trigger_id`, `owning_agent`, `kind`, `spec`, `action`, `text`, `created_by`, `next_fire_at`, and `playbook` when the trigger is linked to one. The row's `session_id` is the calling session.
- `trigger_removed`: `trigger_id`, `owning_agent`, `kind`, `spec`, `action`, `enabled`, `by: agent`.
- `trigger_fired`: `trigger_id`, `action`, `playbook` (the slug) and `playbook_id` (only for a trigger linked to an enabled playbook, whose fire queues the playbook's message), `scheduled_at` (the first due instant, the step's key), `latest_due_at`, `missed`, `missed_kill_switch` (only when non-zero), `missed_paused` (only when non-zero), `missed_at_least` (only when counting stopped), `enabled` (false for a spent `once`), `next_fire_at`, and `notification_id` or `queue_id`. A poll's has `trigger_id`, `action`, `playbook`, `playbook_id`, `scheduled_at`, `items`, `items_capped` and `items_found` (only when capped), `enabled` and `next_fire_at`.
- `trigger_missed`: `trigger_id`, `reason`, `scheduled_at`, `enabled`, `next_fire_at`. With `reason: kill_switch` it also has `latest_due_at` and `missed_kill_switch`, plus `missed_paused` when non-zero. With `reason: paused` it also has `latest_due_at` and `missed_paused`. `reason: already_done` means the instant's work step was already done and the trigger was moved past it. With `reason: playbook_not_enabled` it also has `playbook` (the slug), `playbook_status` (the status read, or null when the playbook is missing) and, for a time-based trigger, `latest_due_at`, plus `missed_at_least` when counting stopped. A poll adds three reasons ([misses](#misses-backoff-and-parking)): `connector_missing` (with `connector_status`, `client`, and `notification_id` on the first missing instant), `rate_limited` (with `repo` and `resets_at`) and `source_error` (with `repo`, `error`, and `status` or `message` when there is one). The full list of reasons: `kill_switch`, `paused`, `already_done`, `playbook_not_enabled`, `connector_missing`, `rate_limited`, `source_error`.
  **A repeated miss is not written again** (`triggers/miss.ts`). Every "one `trigger_missed`" above is written unless the trigger's newest audit row (`trigger_registered`, `trigger_fired`, `trigger_missed`, `trigger_toggled` or `trigger_updated`) is a miss of the same fact: the same `reason`, `error`, `message`, `status`, `repo`, `resets_at`, `playbook`, `playbook_status`, `connector`, `client` and `connector_status`. Then the schedule still moves and no row is added. A fire, an edit, a toggle or a re-register ends the episode, so the same miss after it is a new row, and a miss that carries a `notification_id` is always written, because it is the row that links the notification. `scheduled_at` and `next_fire_at` never make a repeat look new. Rows already written are never deleted (`events` is append-only; migration 35 does nothing).
- `poll_item_queued`: one per item a poll queued: `trigger_id`, `playbook_id`, `item_ref`, `revision`, `queue_id`.
- `trigger_toggled`: `trigger_id`, `enabled`, `was_enabled`, `by` (`owner`), `next_fire_at`.
- `trigger_updated`: appended when an agent's own trigger is re-scheduled in place (`updateTriggerSpec`, same id; today only through a playbook's trigger change, see [playbooks](playbooks.md#the-linked-trigger)). `trigger_id`, `playbook` (only when linked), `kind`, `spec`, `previous_kind`, `previous_spec`, `enabled`, `rearmed: true` (only when a spent `once` was turned back on by the new schedule), `next_fire_at`, `by: agent`. The row's `session_id` is the calling session. A re-schedule to the stored kind and spec is no change: nothing is written and no event is added.

## Values

These sets are closed in code (`kernel/src/triggers/store.ts`), not by SQL:

- `kind`: `once`, `cron`, `poll` (a `poll` belongs to a playbook)
- `action`: `notify`, `wake_agent`
- `created_by`: `agent`, `owner`. Owner-created triggers come later; only agents create them now.
- `enabled_changed_by`: `owner`, `agent`, or null until someone toggles it. A spent `once` keeps it.
- `last_result`: `fired`, `missed_kill_switch`, `missed_paused`, `rate_limited`, `connector_missing`, `source_error` (these three are a poll's), `nothing_new` (a watching poll's look that found nothing new)

The `spec_json` shapes are `once` `{at}`, `cron` `{cron, tz}` and `poll` `{source, repos, filters, interval_seconds}` (`repos` is a GitHub source's; a ticket source's is `{source, filters, interval_seconds}`). `action_payload` is the stored text.
