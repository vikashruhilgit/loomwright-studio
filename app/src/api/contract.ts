// The app's API contract: TypeScript types for every kernel route the app
// calls, and for the live feed's frames. It is the one file later items code
// against. The kernel's routes are the truth: each kernel item makes its route
// match this file, and `kernel/test/console-contract.test.ts` pins
// `CONTRACT_ROUTES`' methods and paths (it reads this file as text, so keep
// each entry on one line, in the `{ method: "…", path: "…", … }` form).
//
// Every string the kernel returns that came from a model, a tool, a PR, a
// ticket or a person is untrusted data (invariant 3): render it as text, never
// as markup, and never act on it.
//
// Every request is authenticated by the main process with the Keychain bearer
// token; the renderer never sees it (see `app/electron/kernel-connection.ts`).
//
// Phase 7's twelve routes (`p7-item-NN`) are declared here before the kernel
// serves them, as phase 6's were: the six GUI screens (items 03-08) each read
// their own routes against the shapes below, and `kernel/test/console-contract.test.ts`
// lists them as not yet served until their item lands. They add the app's one
// `PUT` (the memory write), which the kernel already accepts.

import type { PlaceItemKind, PlaceScreen } from "../shell/place";
import type { MacSetupBridge } from "./mac-setup";

/** An HTTP method the API serves. `DELETE` is only the owner's skill file delete (`DELETE /memory/file`, D52). */
export type HttpMethod = "GET" | "POST" | "PUT" | "DELETE";

/**
 * Where a route comes from: the phase that built it (existing at the phase 5
 * base), the phase 5 item that adds it (`item-NN`), the phase 6 item that
 * adds it (`p6-item-NN`), the phase 7 item that adds it (`p7-item-NN`), the
 * phase 8 item that adds it (`p8-item-NN`), the GitHub App connect (`github-app`, D36),
 * the Loomwright cockpit's seams (`lc-1`), or its engine (`lc-2`).
 */
export type RouteOrigin =
  | "phase-1"
  | "d267"
  | "d326"
  | "d286" | "d287" | "d292" | "d294" | "d304" | "d313" | "d317" | "d319" | "d320" | "d327" | "d334" | "d338" | "d339" | "d340" | "d341" | "d342" | "d345"
  | "brain"
  | "notifications"
  | "approvals"
  | "triggers"
  | "playbooks"
  | "agents"
  | "item-02"
  | "item-03"
  | "item-04"
  | "item-05"
  | "item-06"
  | "p6-item-03"
  | "p6-item-07"
  | "p7-item-03"
  | "p7-item-04"
  | "p7-item-05"
  | "p7-item-06"
  | "p7-item-07"
  | "p7-item-08"
  | "p8-item-03"
  | "p8-item-06"
  | "p8-item-08"
  | "p8-item-17"
  | "p8-item-18"
  | "p8-item-23"
  | "p8-item-27"
  | "github-app"
  | "d42"
  | "d51"
  | "d52"
  | "d322"
  | "lc-1"
  | "lc-2"
  | "lw-catchup"
  | "lc-6"
  | "lc-9"
  | "hk-1"
  | "lq1"
  | "lq2"
  | "lq3"
  | "lq8"
  | "d61" | "d262"
  | "d72"
  | "d62"
  | "d66"
  | "d70"
  | "d80"
  | "d77"
  | "d87"
  | "d93"
  | "d99"
  | "d112"
  | "d230"
  | "d115"
  | "d116"
  | "d119"
  | "d120"
  | "d176"
  | "d198"
  | "d121"
  | "d123"
  | "d133"
  | "d135"
  | "d143"
  | "d147"
  | "d148"
  | "d151"
  | "d156"
  | "d161"
  | "d162"
  | "d163"
  | "d165"
  | "d166"
  | "d172"
  | "d174"
  | "d175"
  | "d193"
  | "d217"
  | "d222"
  | "d225"
  | "d240"
  | "d235"
  | "d227"
  | "d303"
  | "d195"
  | "d201";

export interface ContractRoute {
  readonly method: HttpMethod;
  /** The kernel's declared path: an exact path or `:param` segments, as `ContributedRoute.path`. */
  readonly path: string;
  readonly origin: RouteOrigin;
}

/**
 * Every route the app calls, each listed once. `origin` names an existing
 * feature for a route the kernel serves at the phase 5 base, and `item-NN` for
 * one a phase 5 item adds. Item 07 adds no route: it widens the existing
 * `POST /agents/:id/set` to accept `wright` (see `AgentSetBody`).
 *
 * Phase 6's routes are `p6-item-NN`: the GitHub connector's four (item 03)
 * and the draft outputs' two (item 07). The phase 6 foundation lists them
 * before the kernel serves them; until its item lands each one answers 404.
 * Phase 6 item 08 adds no route: it widens `POST /agents/:id/set` to take
 * `connectors` (see `AgentConnectorsSetBody`).
 *
 * The GitHub App connect's two owner routes (D36) are `github-app`: the kernel
 * serves them: setup answers `setup_url` and `expires_at`, cancel answers
 * `cancelled`. The three token-free browser routes are served by
 * `github/app-setup.ts` and are not contract entries.
 *
 * Phase 7's twelve routes are `p7-item-NN`, each served by the item that owns
 * its screen: the Tasks board (item 03: `/tasks`, `/tasks/:kind/:id`), a
 * playbook's runs and versions (item 04), the schedule and a trigger's fires
 * (item 05), the Memory tree, file and guarded write (item 06, the one `PUT`),
 * budget usage and the audit log (item 07), and Settings (item 08). The phase 7
 * foundation lists them before the kernel serves them; until its item lands
 * each one answers 404. Every one is an owner route that needs the API token.
 *
 * Phase 8's routes are `p8-item-NN`, each served by its item: the App upgrade
 * (item 03), the MCP connectors (item 06), the repo merge policy (item 08),
 * thread summarize, summary, start-fresh and rename (item 17) and the saved
 * workspaces' list or lookup, add and remove (item 18) and a paused Loomwright
 * run's list and Resume (item 23j, origin `p8-item-23`), its Retire (item 27b,
 * origin `p8-item-27`) and its Discard attempt plan and Discard (item 23s, origin
 * `p8-item-23`). Owner routes too.
 *
 * The away setting's four routes are `d51` (the console's away part serves
 * them): read it, set it (the app's third `PUT`), turn it off, and Keep running.
 *
 * The Loomwright cockpit's seven routes are `lc-1` (the console's loomwright part
 * serves them): the overview, one workspace, its refresh, its action modes (read,
 * and set: the app's fifth `PUT`), an action's start, and one action run. The cockpit
 * engine (lc-2) builds them and adds four, origin `lc-2`: the owner's refresh schedule
 * (the app's sixth `PUT`), a readiness re-run, and the owner's per-run Stop and Kill of a
 * guarded action run. With no engine registered (the
 * `studio` CLI) each answers `503 {error: "cockpit_unavailable", message}`
 * (`LoomwrightCockpitUnavailableError`). Owner routes too.
 *
 * The archive's four routes are `hk-1`: archive and restore a playbook (the
 * playbooks feature serves them) and a crew member (the agents feature). No
 * agent tool calls them. Owner routes too.
 *
 * The run queue's four routes are `lq1` (D55): its read, the owner's limit (the app's seventh `PUT`), and moving
 * or removing a queued run. No agent tool calls them, and the kernel refuses a write from a kernel-started session.
 */
export const CONTRACT_ROUTES = Object.freeze([
  { method: "GET", path: "/status", origin: "phase-1" },
  { method: "POST", path: "/stop-all", origin: "phase-1" },
  { method: "POST", path: "/resume", origin: "phase-1" },
  { method: "POST", path: "/sessions/:id/abandon", origin: "phase-1" },
  { method: "POST", path: "/ask", origin: "brain" },
  { method: "POST", path: "/messages/:id/add", origin: "brain" },
  { method: "POST", path: "/messages/:id/take-back", origin: "d322" },
  { method: "GET", path: "/messages", origin: "brain" },
  { method: "GET", path: "/messages/:id", origin: "brain" },
  { method: "GET", path: "/notifications", origin: "notifications" },
  { method: "GET", path: "/notifications/:id", origin: "notifications" },
  { method: "GET", path: "/approvals", origin: "approvals" },
  { method: "POST", path: "/approvals/:id/approve", origin: "approvals" },
  { method: "POST", path: "/approvals/:id/deny", origin: "approvals" },
  { method: "POST", path: "/approvals/:id/hold", origin: "approvals" },
  { method: "POST", path: "/approvals/:id/release", origin: "approvals" },
  { method: "POST", path: "/approvals/:id/help", origin: "approvals" },
  { method: "POST", path: "/approvals/:id/help/stop", origin: "approvals" },
  { method: "GET", path: "/approvals/:id/help", origin: "approvals" },
  { method: "GET", path: "/approvals/grants", origin: "approvals" },
  { method: "POST", path: "/approvals/grants/:id/revoke", origin: "approvals" },
  { method: "GET", path: "/triggers", origin: "triggers" },
  { method: "POST", path: "/triggers/:id/on", origin: "triggers" },
  { method: "POST", path: "/triggers/:id/off", origin: "triggers" },
  { method: "POST", path: "/triggers/:id/remove", origin: "d322" },
  { method: "POST", path: "/wakeups/:id/cancel", origin: "d322" },
  { method: "GET", path: "/playbooks", origin: "playbooks" },
  { method: "GET", path: "/playbooks/:ref", origin: "playbooks" },
  { method: "POST", path: "/playbooks/:id/set", origin: "playbooks" },
  { method: "POST", path: "/playbooks/:id/off", origin: "playbooks" },
  { method: "POST", path: "/playbooks/:id/run", origin: "playbooks" },
  { method: "POST", path: "/playbooks/:id/archive", origin: "hk-1" },
  { method: "POST", path: "/playbooks/:id/restore", origin: "hk-1" },
  { method: "GET", path: "/agents", origin: "agents" },
  { method: "GET", path: "/agents/:id", origin: "agents" },
  { method: "POST", path: "/agents", origin: "agents" },
  { method: "POST", path: "/agents/:id/rename", origin: "agents" },
  { method: "POST", path: "/agents/:id/set", origin: "agents" },
  { method: "GET", path: "/agents/:id/edit", origin: "d198" },
  { method: "POST", path: "/agents/:id/edit", origin: "d198" },
  { method: "POST", path: "/agents/:id/workspaces/add", origin: "d115" },
  { method: "POST", path: "/agents/:id/off", origin: "agents" },
  { method: "POST", path: "/agents/:id/on", origin: "agents" },
  { method: "POST", path: "/agents/:id/archive", origin: "hk-1" },
  { method: "POST", path: "/agents/:id/restore", origin: "hk-1" },
  { method: "GET", path: "/events", origin: "item-02" },
  { method: "GET", path: "/events/tail", origin: "item-02" },
  { method: "GET", path: "/events/stream", origin: "item-02" },
  { method: "GET", path: "/sessions", origin: "item-03" },
  { method: "GET", path: "/sessions/:id/output", origin: "item-03" },
  { method: "POST", path: "/sessions/:id/stop", origin: "item-04" },
  { method: "POST", path: "/sessions/:id/kill", origin: "item-04" },
  { method: "POST", path: "/pause", origin: "item-05" },
  { method: "POST", path: "/unpause", origin: "item-05" },
  { method: "GET", path: "/threads/:agent", origin: "item-06" },
  { method: "GET", path: "/connectors", origin: "p6-item-03" },
  { method: "POST", path: "/connectors/github/token", origin: "p6-item-03" },
  { method: "POST", path: "/connectors/github/disconnect", origin: "p6-item-03" },
  { method: "GET", path: "/connectors/github/repos", origin: "p6-item-03" },
  { method: "GET", path: "/drafts", origin: "p6-item-07" },
  { method: "GET", path: "/drafts/:id", origin: "p6-item-07" },
  { method: "POST", path: "/connectors/github/app/setup", origin: "github-app" },
  { method: "POST", path: "/connectors/github/app/setup/cancel", origin: "github-app" },
  { method: "POST", path: "/connectors/github/app/reconnect", origin: "d176" },
  { method: "GET", path: "/tasks", origin: "p7-item-03" },
  { method: "GET", path: "/tasks/:kind/:id", origin: "p7-item-03" },
  { method: "GET", path: "/playbooks/:id/runs", origin: "p7-item-04" },
  { method: "GET", path: "/playbooks/:id/versions", origin: "p7-item-04" },
  { method: "GET", path: "/schedule", origin: "p7-item-05" },
  { method: "GET", path: "/automations/starts", origin: "d326" },
  { method: "POST", path: "/automations/drafts", origin: "d326" },
  { method: "GET", path: "/automations/history", origin: "d326" },
  { method: "GET", path: "/automations/history/:id", origin: "d326" },
  { method: "GET", path: "/frame", origin: "d338" },
  { method: "POST", path: "/frame/install", origin: "d338" },
  { method: "GET", path: "/frame/library", origin: "d339" },
  { method: "POST", path: "/frame/library/folders", origin: "d339" },
  { method: "PUT", path: "/frame/library/folders/:id", origin: "d339" },
  { method: "DELETE", path: "/frame/library/folders/:id", origin: "d339" },
  { method: "PUT", path: "/frame/library/place", origin: "d339" },
  { method: "POST", path: "/frame/projects", origin: "d339" },
  { method: "PUT", path: "/frame/projects/:id", origin: "d339" },
  { method: "GET", path: "/frame/projects/:id", origin: "d340" },
  { method: "GET", path: "/frame/thing", origin: "d340" },
  { method: "GET", path: "/frame/picture/:key", origin: "d340" },
  { method: "POST", path: "/frame/approve", origin: "d340" },
  { method: "POST", path: "/frame/finish", origin: "d341" },
  { method: "GET", path: "/frame/makers", origin: "d341" },
  { method: "POST", path: "/frame/making", origin: "d341" },
  { method: "GET", path: "/frame/making/:id", origin: "d341" },
  { method: "POST", path: "/frame/making/:id/make", origin: "d341" },
  { method: "POST", path: "/frame/making/:id/stop", origin: "d341" },
  { method: "POST", path: "/frame/making/:id/look", origin: "d341" },
  { method: "POST", path: "/frame/library/delete", origin: "d342" },
  { method: "GET", path: "/frame/clip/:key", origin: "d345" },
  { method: "GET", path: "/triggers/:id/fires", origin: "p7-item-05" },
  { method: "GET", path: "/memory", origin: "p7-item-06" },
  { method: "GET", path: "/memory/file", origin: "p7-item-06" },
  { method: "PUT", path: "/memory/file", origin: "p7-item-06" },
  { method: "DELETE", path: "/memory/file", origin: "d52" },
  { method: "POST", path: "/memory/file/restore", origin: "d322" },
  { method: "GET", path: "/budget/usage", origin: "p7-item-07" },
  { method: "GET", path: "/audit", origin: "p7-item-07" },
  { method: "GET", path: "/budget/alerts", origin: "d161" },
  { method: "PUT", path: "/budget/usage-checks", origin: "d161" },
  { method: "GET", path: "/budget/limits", origin: "d327" },
  { method: "PUT", path: "/budget/limits/choice", origin: "d327" },
  { method: "POST", path: "/budget/limits/notices/:id/ok", origin: "d327" },
  { method: "POST", path: "/budget/limits/notices/:id/start", origin: "d327" },
  { method: "POST", path: "/budget/limits/suggestion", origin: "d327" },
  { method: "POST", path: "/budget/alerts/:id/dismiss", origin: "d161" },
  { method: "POST", path: "/budget/alerts/:id/mute", origin: "d161" },
  { method: "POST", path: "/budget/alerts/dismiss-all", origin: "d165" },
  { method: "POST", path: "/budget/usage/read-now", origin: "d166" },
  { method: "GET", path: "/automate/wake-stop", origin: "d162" },
  { method: "PUT", path: "/automate/wake-stop", origin: "d162" },
  { method: "GET", path: "/settings", origin: "p7-item-08" },
  { method: "PUT", path: "/settings/auth-provider", origin: "d42" },
  { method: "PUT", path: "/settings/runs-auth-provider", origin: "lq8" },
  { method: "PUT", path: "/settings/notifications", origin: "d313" },
  { method: "PUT", path: "/settings/api-key", origin: "d42" },
  { method: "GET", path: "/detect", origin: "d143" },
  { method: "POST", path: "/detect/refresh", origin: "d143" },
  { method: "GET", path: "/detect/sign-ins", origin: "d201" },
  { method: "POST", path: "/detect/sign-ins/refresh", origin: "d201" },
  { method: "GET", path: "/connectors/github/app/upgrade", origin: "p8-item-03" },
  { method: "POST", path: "/connectors/mcp/:kind/connect", origin: "p8-item-06" },
  { method: "POST", path: "/connectors/mcp/:kind/connect/cancel", origin: "p8-item-06" },
  { method: "POST", path: "/connectors/mcp/:kind/disconnect", origin: "p8-item-06" },
  { method: "GET", path: "/connectors/mcp/:kind/setup", origin: "p8-item-06" },
  { method: "POST", path: "/connectors/mcp/:kind/setup/remove", origin: "p8-item-06" },
  { method: "POST", path: "/connectors/yahoo/connect", origin: "d320" },
  { method: "POST", path: "/connectors/yahoo/disconnect", origin: "d320" },
  { method: "POST", path: "/connectors/yahoo/password-deleted", origin: "d320" },
  { method: "GET", path: "/repos/policy", origin: "p8-item-08" },
  { method: "POST", path: "/repos/policy/:owner/:repo/detect", origin: "p8-item-08" },
  { method: "POST", path: "/repos/policy/:owner/:repo", origin: "p8-item-08" },
  { method: "POST", path: "/threads/:agent/:thread/summarize", origin: "p8-item-17" },
  { method: "GET", path: "/threads/:agent/:thread/summary", origin: "p8-item-17" },
  { method: "POST", path: "/threads/:agent/:thread/start-fresh", origin: "p8-item-17" },
  { method: "POST", path: "/threads/:agent/:thread/rename", origin: "p8-item-17" },
  { method: "GET", path: "/workspaces", origin: "p8-item-18" },
  { method: "POST", path: "/workspaces", origin: "p8-item-18" },
  { method: "POST", path: "/workspaces/:id/remove", origin: "p8-item-18" },
  { method: "POST", path: "/workspaces/:id/restore", origin: "p8-item-18" },
  { method: "GET", path: "/workspaces/copies", origin: "d267" },
  { method: "POST", path: "/workspaces/copies", origin: "d267" },
  { method: "POST", path: "/workspaces/copies/stop", origin: "d267" },
  { method: "GET", path: "/automate/paused-runs", origin: "p8-item-23" },
  { method: "POST", path: "/automate/paused-runs/:run_id/resume", origin: "p8-item-23" },
  { method: "POST", path: "/automate/paused-runs/:run_id/reply", origin: "d42" },
  { method: "POST", path: "/automate/paused-runs/:run_id/retire", origin: "p8-item-27" },
  { method: "POST", path: "/automate/paused-runs/:run_id/close", origin: "p8-item-27" },
  { method: "GET", path: "/automate/paused-runs/:run_id/discard-plan", origin: "p8-item-23" },
  { method: "POST", path: "/automate/paused-runs/:run_id/discard", origin: "p8-item-23" },
  { method: "GET", path: "/automate/run-queue", origin: "lq1" },
  { method: "PUT", path: "/automate/run-queue/limit", origin: "lq1" },
  { method: "POST", path: "/automate/run-queue/:queue_id/move", origin: "lq1" },
  { method: "POST", path: "/automate/run-queue/:queue_id/remove", origin: "lq1" },
  { method: "GET", path: "/automate/lane-watchdog", origin: "d87" },
  { method: "PUT", path: "/automate/lane-watchdog", origin: "d87" },
  { method: "GET", path: "/automate/lane-limit", origin: "d119" },
  { method: "PUT", path: "/automate/lane-limit", origin: "d119" },
  { method: "GET", path: "/away", origin: "d51" },
  { method: "PUT", path: "/away", origin: "d51" },
  { method: "POST", path: "/away/off", origin: "d51" },
  { method: "POST", path: "/away/keep", origin: "d51" },
  { method: "GET", path: "/loomwright/overview", origin: "lc-1" },
  { method: "GET", path: "/voice-approval/names", origin: "d262" },
  { method: "GET", path: "/loomwright/workspaces/:id", origin: "lc-1" },
  { method: "POST", path: "/loomwright/workspaces/:id/refresh", origin: "lc-1" },
  { method: "GET", path: "/loomwright/workspaces/:id/modes", origin: "lc-1" },
  { method: "PUT", path: "/loomwright/workspaces/:id/modes", origin: "lc-1" },
  { method: "POST", path: "/loomwright/workspaces/:id/actions/:action/start", origin: "lc-1" },
  { method: "GET", path: "/loomwright/action-runs/:id", origin: "lc-1" },
  { method: "PUT", path: "/loomwright/workspaces/:id/schedule", origin: "lc-2" },
  { method: "POST", path: "/loomwright/workspaces/:id/readiness", origin: "lc-2" },
  { method: "POST", path: "/loomwright/workspaces/:id/catch-up", origin: "lw-catchup" },
  { method: "POST", path: "/loomwright/action-runs/:id/stop", origin: "lc-2" },
  { method: "POST", path: "/loomwright/action-runs/:id/kill", origin: "lc-2" },
  { method: "GET", path: "/loomwright/workspaces/:id/automate-runs", origin: "lc-6" },
  { method: "GET", path: "/loomwright/workspaces/:id/automate-runs/:run_id", origin: "lc-9" },
  { method: "GET", path: "/loomwright/workspaces/:id/automate-runs/:run_id/metrics", origin: "d121" },
  { method: "GET", path: "/loomwright/workspaces/:id/manager", origin: "lq2" },
  { method: "PUT", path: "/loomwright/workspaces/:id/manager", origin: "lq2" },
  { method: "POST", path: "/loomwright/workspaces/:id/manager/offer", origin: "lq2" },
  { method: "GET", path: "/loomwright/workspaces/:id/manager/questions", origin: "lq3" },
  { method: "PUT", path: "/loomwright/workspaces/:id/manager/questions", origin: "lq3" },
  { method: "PUT", path: "/loomwright/workspaces/:id/manager/help-hold", origin: "lq3" },
  { method: "GET", path: "/loomwright/workspaces/:id/manager/answers", origin: "lq3" },
  { method: "GET", path: "/loomwright/machine-watch", origin: "d70" },
  { method: "PUT", path: "/loomwright/machine-watch", origin: "d70" },
  { method: "GET", path: "/wright/access", origin: "d217" },
  { method: "PUT", path: "/wright/access", origin: "d217" },
  { method: "GET", path: "/fence", origin: "d235" },
  { method: "PUT", path: "/fence", origin: "d235" },
  { method: "GET", path: "/loomwright/workspaces/:id/lanes", origin: "lq8" },
  { method: "POST", path: "/loomwright/workspaces/:id/lanes/answer", origin: "lq8" },
  { method: "GET", path: "/loomwright/workspaces/:id/lanes/:run_id", origin: "lq8" },
  { method: "POST", path: "/loomwright/workspaces/:id/lanes/stop", origin: "lq8" },
  { method: "POST", path: "/loomwright/workspaces/:id/lanes/continue", origin: "d123" },
  { method: "POST", path: "/loomwright/workspaces/:id/lanes/tell", origin: "lq8" },
  { method: "GET", path: "/loomwright/workspaces/:id/lanes/tell/:note", origin: "d116" },
  { method: "POST", path: "/loomwright/workspaces/:id/lanes/guard-off-relaunch", origin: "d156" },
  { method: "POST", path: "/loomwright/workspaces/:id/lanes/network-retry", origin: "d163" },
  { method: "POST", path: "/loomwright/workspaces/:id/lanes/recheck", origin: "d174" },
  { method: "POST", path: "/loomwright/workspaces/:id/lanes/parallel", origin: "d175" },
  { method: "GET", path: "/loomwright/lane-sessions", origin: "lq8" },
  { method: "GET", path: "/loomwright/lane-sessions/:session/log", origin: "lq8" },
  { method: "GET", path: "/loomwright/workspaces/:id/ready-check", origin: "d61" },
  { method: "POST", path: "/loomwright/workspaces/:id/ready-check", origin: "d61" },
  { method: "POST", path: "/loomwright/workspaces/:id/ready-check/pull", origin: "d72" },
  { method: "GET", path: "/loomwright/plugin-update", origin: "d62" },
  { method: "POST", path: "/loomwright/plugin-update", origin: "d62" },
  { method: "PUT", path: "/loomwright/plugin-update/unattended", origin: "d66" },
  { method: "POST", path: "/loomwright/plugin-update/hold", origin: "d93" },
  { method: "POST", path: "/loomwright/plugin-update/hold/cancel", origin: "d93" },
  { method: "POST", path: "/loomwright/plugin-update/hold/stop", origin: "d93" },
  { method: "GET", path: "/loomwright/workspaces/:id/merge-overlap", origin: "d80" },
  { method: "GET", path: "/loomwright/workspaces/:id/merge-overlap/policy", origin: "d80" },
  { method: "PUT", path: "/loomwright/workspaces/:id/merge-overlap/policy", origin: "d80" },
  { method: "GET", path: "/loomwright/merge-overlap/pr", origin: "d80" },
  { method: "GET", path: "/loomwright/workspaces/:id/wave-mode", origin: "d99" },
  { method: "PUT", path: "/loomwright/workspaces/:id/wave-mode", origin: "d99" },
  { method: "GET", path: "/loomwright/workspaces/:id/merge-mode", origin: "d119" },
  { method: "PUT", path: "/loomwright/workspaces/:id/merge-mode", origin: "d119" },
  { method: "GET", path: "/loomwright/workspaces/:id/cleanup-mode", origin: "d151" },
  { method: "PUT", path: "/loomwright/workspaces/:id/cleanup-mode", origin: "d151" },
  { method: "GET", path: "/loomwright/workspaces/:id/risk-paths", origin: "d172" },
  { method: "PUT", path: "/loomwright/workspaces/:id/risk-paths", origin: "d172" },
  { method: "GET", path: "/loomwright/workspaces/:id/append-files", origin: "d172" },
  { method: "PUT", path: "/loomwright/workspaces/:id/append-files", origin: "d172" },
  { method: "GET", path: "/loomwright/workspaces/:id/lane-default", origin: "d175" },
  { method: "PUT", path: "/loomwright/workspaces/:id/lane-default", origin: "d175" },
  { method: "GET", path: "/loomwright/workspaces/:id/item-refresh", origin: "d193" },
  { method: "PUT", path: "/loomwright/workspaces/:id/item-refresh", origin: "d193" },
  { method: "GET", path: "/loomwright/workspaces/:id/parallel-resolve", origin: "d175" },
  { method: "GET", path: "/loomwright/workspaces/:id/requirements", origin: "d135" },
  { method: "GET", path: "/loomwright/workspaces/:id/requirements/file", origin: "d135" },
  { method: "POST", path: "/loomwright/workspaces/:id/requirements/threads", origin: "d135" },
  { method: "GET", path: "/loomwright/requirement-threads/:id", origin: "d135" },
  { method: "POST", path: "/loomwright/requirement-threads/:id/turns", origin: "d135" },
  { method: "POST", path: "/loomwright/requirement-threads/:id/add", origin: "d135" },
  { method: "POST", path: "/loomwright/requirement-threads/:id/close", origin: "d135" },
  { method: "POST", path: "/loomwright/requirement-threads/:id/reopen", origin: "d135" },
  { method: "POST", path: "/loomwright/requirement-threads/:id/close-drafts", origin: "d195" },
  { method: "POST", path: "/loomwright/workspaces/:id/requirements/mark-done", origin: "d322" },
  { method: "GET", path: "/loomwright/workspaces/:id/ai-routing", origin: "d147" },
  { method: "PUT", path: "/loomwright/workspaces/:id/ai-routing", origin: "d148" },
  { method: "POST", path: "/loomwright/workspaces/:id/ai-routing/grants", origin: "d148" },
  { method: "GET", path: "/loomwright/workspaces/:id/pr-reviewers", origin: "d294" },
  { method: "GET", path: "/loomwright/doing", origin: "d286" },
  { method: "GET", path: "/loomwright/doing/step", origin: "d292" },
  { method: "GET", path: "/loomwright/doing/ask", origin: "d287" },
  { method: "POST", path: "/loomwright/doing/ask", origin: "d287" },
  { method: "POST", path: "/loomwright/doing/ask/stop", origin: "d287" },
  { method: "GET", path: "/loomwright/setup-review", origin: "d225" },
  { method: "POST", path: "/loomwright/setup-review/read", origin: "d225" },
  { method: "POST", path: "/loomwright/setup-review/lines", origin: "d225" },
  { method: "POST", path: "/loomwright/setup-cards/:id/open", origin: "d304" },
  { method: "POST", path: "/loomwright/setup-cards/:id/approve", origin: "d304" },
  { method: "POST", path: "/loomwright/setup-cards/:id/later", origin: "d304" },
  { method: "GET", path: "/loomwright/approved-setup", origin: "d317" },
  { method: "POST", path: "/loomwright/approved-setup/open", origin: "d317" },
  { method: "POST", path: "/loomwright/approved-setup/approve", origin: "d317" },
  { method: "POST", path: "/loomwright/approved-setup/turn-off", origin: "d334" },
  { method: "GET", path: "/health", origin: "d70" },
  { method: "GET", path: "/health/summary", origin: "d70" },
  { method: "GET", path: "/health/groups", origin: "d227" },
  { method: "GET", path: "/usage-window", origin: "d322" },
  { method: "PUT", path: "/usage-window", origin: "d322" },
  { method: "GET", path: "/health/stuck", origin: "d303" },
  { method: "PUT", path: "/health/stuck", origin: "d303" },
  { method: "POST", path: "/health/kill", origin: "d70" },
  { method: "GET", path: "/health/storage", origin: "d70" },
  { method: "POST", path: "/health/hold", origin: "d70" },
  { method: "GET", path: "/health/disk", origin: "d133" },
  { method: "POST", path: "/health/disk/measure", origin: "d133" },
  { method: "POST", path: "/health/disk/clean", origin: "d133" },
  { method: "POST", path: "/app/heartbeat", origin: "d112" },
  { method: "POST", path: "/app/failures", origin: "d240" },
  { method: "GET", path: "/browser/asks", origin: "d230" },
  { method: "POST", path: "/browser/asks/:id", origin: "d230" },
  { method: "GET", path: "/browser/tasks", origin: "d230" },
  { method: "GET", path: "/browser/tasks/:id", origin: "d230" },
  { method: "POST", path: "/browser/tasks/:id/stop", origin: "d230" },
  { method: "POST", path: "/browser/ask-wright", origin: "d230" },
  { method: "POST", path: "/browser/read-page", origin: "d230" },
  { method: "POST", path: "/browser/model-questions/:id/answer", origin: "d319" },
  { method: "POST", path: "/browser/read-parts", origin: "d230" },
  { method: "GET", path: "/power", origin: "d222" },
  { method: "PUT", path: "/power/alerts", origin: "d222" },
  { method: "PUT", path: "/power/keep-awake", origin: "d222" },
  { method: "GET", path: "/gateway", origin: "d77" },
  { method: "POST", path: "/gateway/remote", origin: "d77" },
  { method: "GET", path: "/gateway/telegram", origin: "d77" },
  { method: "POST", path: "/gateway/telegram/token", origin: "d77" },
  { method: "POST", path: "/gateway/telegram/pair", origin: "d77" },
  { method: "POST", path: "/gateway/telegram/unpair", origin: "d77" },
  { method: "POST", path: "/gateway/telegram/disconnect", origin: "d77" },
  { method: "PUT", path: "/gateway/telegram/text-mode", origin: "d77" },
  { method: "GET", path: "/standing-answers", origin: "d120" },
  { method: "POST", path: "/standing-answers/:id/revoke", origin: "d120" },
  { method: "GET", path: "/approvals/:id/standing-answer", origin: "d120" },
  { method: "POST", path: "/approvals/:id/standing-answer", origin: "d120" },
  { method: "GET", path: "/automate/tiers/:run_id", origin: "d120" },
] as const satisfies readonly ContractRoute[]);

/** A route's path exactly as listed above. One with an id written into it (`/agents/7`) is not, so it doesn't compile: send the template and `params`. */
export type RoutePath = (typeof CONTRACT_ROUTES)[number]["path"];

// ---- D77: the messaging gateway (build 3: Telegram's setup on Integrations) ----------------------------

/** One gateway channel as `GET /gateway` lists it: never a token, never the pinned ids. */
export interface GatewayChannel {
  readonly channel: string;
  readonly kind: string;
  readonly paired: boolean;
  readonly text_mode: "full" | "brief";
  readonly status: "connected" | "unreachable" | "disconnected";
}

/** The owner's gateway settings (`<dataDir>/config/gateway.json`). */
export interface GatewaySettings {
  readonly remote: boolean;
  readonly remote_since_event: number | null;
  readonly send_after_minutes: number | null;
  readonly outcomes: boolean;
  readonly digest: boolean;
}

/** `GET /gateway`, and the answer of `POST /gateway/remote`. */
export interface GatewayResponse {
  readonly settings: GatewaySettings;
  readonly channels: readonly GatewayChannel[];
  readonly open_messages: number;
}

/** How Telegram's long poll stands. */
export type TelegramPollState = "idle" | "no_token" | "polling" | "unreachable" | "unauthorized" | "conflict" | "keychain_failed" | "stopped";

/** Telegram's channel as Integrations shows it: whether a token is stored (null: the Keychain could not be read), never the token. */
export interface TelegramChannelView {
  readonly token_stored: boolean | null;
  readonly bot_username: string | null;
  readonly paired: boolean;
  readonly paired_at: IsoTime | null;
  readonly text_mode: "full" | "brief";
  readonly status: "connected" | "unreachable" | "disconnected" | null;
  readonly poll: TelegramPollState;
  readonly pairing_until: IsoTime | null;
}

export interface TelegramResponse {
  readonly telegram: TelegramChannelView;
}

/** `POST /gateway/telegram/pair`: the one-time code (10 minutes) and the link that sends it. */
export interface TelegramPairResponse extends TelegramResponse {
  readonly pairing: { readonly code: string; readonly link: string; readonly expires_at: IsoTime };
}

// ---- Shared shapes -------------------------------------------------------------

/** UTC ISO-8601, as the kernel writes it (`toISOString()`). */
export type IsoTime = string;

/** Every refusal: a stable machine code, plus fields some routes add (a `message`, the current `status`, a `file`). */
export interface ApiError {
  readonly error: string;
  readonly message?: string;
  readonly [extra: string]: unknown;
}

/** The kernel's session statuses (`SESSION_STATUSES` in `kernel/src/sessions/types.ts`), kept open: render an unknown one as text. */
export type SessionStatus = string;

// ---- Phase 1: GET /status, POST /stop-all, POST /resume, POST /sessions/:id/abandon ----

export type AuthHealth =
  | { readonly status: "ok" }
  | { readonly status: "missing" }
  | { readonly status: "invalid_shape" }
  | { readonly status: "expiring"; readonly days: number }
  /** The server refused the credential the Keychain holds (a session on it ended `failed:auth`); `at` is when. */
  | { readonly status: "rejected"; readonly at: string }
  | { readonly status: "error"; readonly reason: string };

export interface KillSwitchState {
  readonly engaged: boolean;
  readonly since: IsoTime | null;
}

export type LoomwrightAdapterStatus =
  | {
      readonly status: "ok";
      readonly install_path: string;
      readonly plugin_version: string;
      readonly contract_schema_version: number;
      readonly host_switch: boolean;
    }
  | { readonly status: "error"; readonly reason: string; readonly path: string; readonly message: string };

/** `GET /status` (`StatusBody` in `kernel/src/api/server.ts`). Item 05 adds `paused`; D51 adds `pause_origin` and `away`. */
export interface StatusBody {
  readonly kernel: { readonly version: string; readonly uptime_s: number; readonly pid: number };
  readonly kill_switch: KillSwitchState;
  /** Item 05: whether new work is paused. Absent from a kernel before item 05. */
  readonly paused?: boolean;
  /**
   * D51: who began the current pause, `owner` (Pause all) or `away` (the away setting). Present only while
   * paused; read it, never infer it. An away pause is still a pause, released the same way (unpause or resume).
   */
  readonly pause_origin?: PauseOrigin;
  /** D51: the owner's away setting with its live state. Present only while the setting is on. */
  readonly away?: AwayState;
  readonly auth: readonly { readonly id: string; readonly account: string | null; readonly health: AuthHealth }[];
  readonly sessions: readonly {
    readonly id: number;
    readonly agent: string | null;
    readonly model: string | null;
    readonly pgid: number | null;
    readonly started_at: IsoTime | null;
    readonly status: SessionStatus;
    readonly cwd: string | null;
  }[];
  readonly kill_unconfirmed: readonly {
    readonly id: number;
    readonly agent: string | null;
    readonly status: SessionStatus;
    readonly pgid: number | null;
    readonly kill_incomplete_at: IsoTime;
    readonly tool_groups?: readonly { readonly pgid: number; readonly command: string; readonly kill_incomplete_at: IsoTime }[];
  }[];
  readonly orphaned: readonly {
    readonly id: number;
    readonly agent: string | null;
    readonly pgid: number | null;
    readonly reason: string | null;
    readonly updated_at: IsoTime;
  }[];
  readonly queue: {
    readonly pending: number;
    readonly events: readonly {
      readonly id: number;
      readonly kind: string;
      readonly enqueued_at: IsoTime;
      readonly not_before: IsoTime | null;
      readonly attempts: number;
    }[];
  };
  readonly wakeups: {
    readonly pending: number;
    readonly items: readonly { readonly id: number; readonly due_at: IsoTime; readonly reason: string; readonly task_id: number | null }[];
  };
  readonly tokens_today: { readonly day: string; readonly agents: readonly { readonly agent: string | null; readonly counted_tokens: number }[] };
  readonly cap_state: readonly {
    readonly account: string;
    readonly provider: string;
    readonly limits: readonly {
      readonly rate_limit_type: string;
      readonly status: string;
      readonly resets_at: IsoTime | null;
      readonly utilization: number | null;
      readonly reset_source: string | null;
    }[];
  }[];
  readonly loomwright?: LoomwrightAdapterStatus;
}

export type StopAllOutcome =
  | { readonly id: number; readonly status: SessionStatus; readonly ended_on_its_own?: true }
  | { readonly id: number; readonly status: "stop_failed"; readonly error: string };

export interface StopAllResponse {
  readonly engaged: true;
  readonly sessions: readonly StopAllOutcome[];
  /**
   * What became of each parallel run's lanes, or why no run's lanes were reached. The switch is on either way: what may
   * still run is read with `notStopped` (`../screens/menubar/not-stopped.ts`).
   */
  readonly lanes?:
    | readonly { readonly parent_run_id: string; readonly lanes: readonly { readonly lane: string; readonly outcome: "removed" | "stopped" | "term_sent" | "not_running" | "failed" | "started_again"; readonly detail: string }[]; readonly error?: string }[]
    | { readonly error: string };
}

/** `POST /resume`: releases the kill switch (and, after item 05, a pause). */
export interface ResumeResponse {
  readonly engaged: false;
}

export interface AbandonResponse {
  readonly id: number;
  readonly status: "abandoned";
}

// ---- The brain: POST /ask, GET /messages, GET /messages/:id ----------------------

export type BrainMessageStatus = "queued" | "running" | "replied" | "failed" | "parked";

/** A `brain_messages` row. `text`, `reply_text` and `detail` are untrusted. */
export interface BrainMessage {
  readonly id: number;
  readonly queue_id: number;
  readonly agent: string;
  /** `ask`, `trigger:<id>`, `approval:<id>`, `agent:<id>`, `browser:<id>` or `message`. */
  readonly source: string;
  readonly text: string;
  readonly status: BrainMessageStatus;
  readonly session_id: number | null;
  readonly reply_text: string | null;
  readonly detail: string | null;
  readonly created_at: IsoTime;
  readonly updated_at: IsoTime;
  readonly from_agent: string | null;
  readonly depth: number;
  readonly reply_to: number | null;
  readonly workspace: string | null;
}

/**
 * Phase 8 item 17: one thread a message carries as history (`ThreadReference`
 * in `kernel/src/brain/threads.ts`): `exchanges` sends the thread's
 * conversation, `summary` its summary file. Any other `use` is `400 invalid_body`.
 */
export interface AskReference {
  readonly thread: number;
  readonly use: "exchanges" | "summary";
}

/**
 * `POST /ask`: `text` 1-8000 characters, not blank; `agent` absent is Wright.
 * Phase 8 item 17 (both optional; a body with neither is a plain send, exactly
 * as before threads): `continues` is the id of the same agent's earlier message
 * whose thread this one joins (a positive integer); `references` names other
 * threads to carry as history.
 */
export interface AskBody {
  readonly text: string;
  readonly agent?: string;
  readonly workspace?: string;
  readonly continues?: number;
  readonly references?: readonly AskReference[];
  readonly place?: AskPlace;
  /** D216, D232: the owner said it out loud, so the kernel holds each change until their spoken yes. Only for a message to Wright. */
  readonly spoken?: true;
  /** D232: the owner had heard the whole answer this continues, so a yes can count. Only with `spoken` and `continues`. */
  readonly heard?: true;
  /** D236: what the Mac noticed about how the words were said. Only with `spoken`. */
  readonly around?: AskAround;
  /** How much humour the owner chose for a talk; absent: none. Only with `spoken`. */
  readonly humour?: Exclude<TalkTone, "off">;
}

/** D280: what `POST /messages/:id/add` answers when the words joined the request: its whole text, and how often it started again. */
export interface AddResponse {
  readonly message_id: number;
  readonly text: string;
  readonly restarts: number;
}

/** D236: hints for Wright on whether words were meant for it (`TalkAround` in `kernel/src/brain/spoken.ts`). At least one is given. */
export interface AskAround {
  /** Wright's last answer ended with a question. */
  readonly asked?: true;
  /** Whole seconds since Wright or the owner last spoke in this talk. */
  readonly after_s?: number;
  /** Much softer than what was said before in this talk. */
  readonly faint?: true;
  /** There were other sounds. */
  readonly noise?: true;
  /** D280: they sound like more of the last request, or a correction of it, and its answer is already whole. */
  readonly added?: true;
  /** D262: what Studio itself answered them since Wright's last answer. */
  readonly told?: TalkTold;
}
export type TalkTold = "waiting" | "running" | "card" | "nothing";

/**
 * D216: what the owner had open when they wrote to Wright (`MessagePlace` in `kernel/src/brain/place.ts`): the screen
 * and the selected thing, names and ids only. `tab`, `project` and `run` belong to the Loomwright screen. The kernel
 * refuses anything outside its closed grammar (`app/src/shell/place.ts` holds the same one), and one on a message to
 * anybody but Wright, as `400 invalid_body`.
 */
export interface AskPlace {
  readonly screen: PlaceScreen;
  readonly tab?: string;
  readonly project?: number;
  readonly run?: string;
  readonly item?: { readonly kind: PlaceItemKind; readonly id: string };
}

/** Why `POST /ask` refuses a `continues` id: `CONTINUES_INVALID_REASONS` in `kernel/src/brain/threads.ts`. */
export type ContinuesInvalidReason = "no_such_message" | "other_agent" | "never_started";

/**
 * `409` from `POST /ask`: the `continues` message does not exist
 * (`no_such_message`), is another agent's (`other_agent`) or never had a
 * session (`never_started`). Nothing was queued.
 */
export interface ContinuesInvalidError extends ApiError {
  readonly error: "continues_invalid";
  readonly reason: ContinuesInvalidReason;
  /** The `continues` id the body carried. */
  readonly continues: number;
}

/**
 * `409` from `POST /ask`: the history the send would carry is past the
 * kernel's bound (`HistoryTooLarge` in `kernel/src/brain/threads.ts`).
 * `thread` is the referenced thread past its own bound, or `null` for the
 * total; `size` and `bound` are in characters, as the kernel counts them.
 * Nothing was queued.
 */
export interface HistoryTooLargeError extends ApiError {
  readonly error: "history_too_large";
  readonly thread: number | null;
  readonly size: number;
  readonly bound: number;
}

/** `202`. */
export interface AskResponse {
  readonly message_id: number;
  readonly queue_id: number;
}

export interface MessagesQuery {
  readonly agent?: string;
  readonly all?: "1";
}

export interface MessagesResponse {
  readonly messages: readonly BrainMessage[];
}

// ---- Notifications: GET /notifications, GET /notifications/:id -----------------

export interface NotificationRow {
  readonly id: number;
  /** `trigger:<id>`, `agent:<name>` or `kernel:<reason>`. */
  readonly source: string;
  readonly title: string;
  readonly body: string;
  /** A `loomwright-studio://` link the app opens. */
  readonly deep_link: string;
  readonly created_at: IsoTime;
  readonly delivery_status: string;
  readonly delivery_detail: string | null;
  readonly delivered_at: IsoTime | null;
}

export interface NotificationsQuery {
  /** 1-500, default 50. */
  readonly limit?: string;
}

export interface NotificationsResponse {
  readonly notifications: readonly NotificationRow[];
}

export interface NotificationDetailResponse {
  readonly notification: NotificationRow;
  readonly trigger?: { readonly id: number; readonly action: string; readonly next_fire_at: IsoTime | null } | null;
  readonly session?: { readonly id: number; readonly status: SessionStatus | null } | null;
  /** D312: what a `kernel:` one is about, as the kernel states it. Absent on one from before. */
  readonly about?: {
    readonly card: { readonly id: number; readonly pending: boolean } | null;
    readonly project: number | null;
    readonly run: { readonly id: string; readonly parallel: boolean } | null;
    readonly lane: string | null;
  };
}

// ---- Approvals ---------------------------------------------------------------------

export type ApprovalStatus = "pending" | "approved" | "denied";
export type ApprovalDecision = "once" | "always" | "deny";

export interface ApprovalPlaybook {
  readonly id: number;
  readonly slug: string | null;
  readonly version: number | null;
}

/** An approval as the API shows it. `payload`, `display` and `apply_detail` are untrusted. */
export interface EmailSendView {
  /** `service_asks`, `unknown`, `changed`, `not_reached` and `asked_again` each filed a new card (`next`). */
  readonly outcome: "sent" | "service_asks" | "unknown" | "changed" | "not_reached" | "asked_again" | "refused" | "denied" | "withdrawn" | "replaced" | "owner_says_sent";
  readonly text: string;
  readonly at: IsoTime;
  readonly next?: number;
  /** The sent email's page in Gmail. */
  readonly url?: string;
  /** Why it wasn't confirmed: a case, codes and field names, never a word of Gmail's, which only the card itself keeps (`EmailSendReason` in `kernel/src/integrations/email/gmail.ts`). */
  readonly reason?: EmailFailureReason;
}

export interface EmailFailureReason {
  readonly case: string;
  /** The step it failed at; the sending when absent. */
  readonly step?: "sign_in" | "draft";
  readonly http_status?: number;
  readonly rpc_code?: number;
  readonly service_code?: number;
  readonly fields?: readonly string[];
}

export interface Approval {
  readonly id: number;
  readonly requesting_agent: string;
  readonly requesting_session: number | null;
  readonly action: string;
  readonly payload: unknown;
  readonly requested_at: IsoTime;
  readonly status: ApprovalStatus;
  readonly decision: ApprovalDecision | null;
  readonly decided_by: string | null;
  readonly decided_at: IsoTime | null;
  readonly playbook: ApprovalPlaybook | null;
  readonly display?: string;
  readonly applied?: string;
  readonly apply_refused?: string;
  readonly apply_detail?: string;
  /**
   * Phase 8 item 18d: the approval that replaced this one, when the kernel withdrew it because a newer
   * charter hold for the same crew member was filed (status `denied`, decision `deny`, decided by
   * `kernel`; the kernel's `ApprovalView.replaced_by`). Present only then.
   */
  readonly replaced_by?: number;
  /**
   * Phase 8 item 23s: the run id whose failed attempt the owner discarded, when the kernel withdrew this approval for
   * it (status `denied`, decision `deny`, decided by `kernel`; no decision message, no continuation; the kernel's
   * `ApprovalView.withdrawn_for_discard`). Present only then. Untrusted text: render escaped.
   */
  readonly withdrawn_for_discard?: string;
  /** D243: the owner approved it with their phrase, not a press. Present only then. */
  readonly by_voice?: true;
  /** D319: on the question which model reads the pages, the name of the one the owner picked. */
  readonly model_picked?: string;
  /** D220: on a decided email card, what became of the email, in the kernel's words. Absent while Studio is still at it, and on every other card. */
  readonly email_send?: EmailSendView;
  /**
   * D251: on a pending card to send an email, what Google hasn't allowed yet, as the connection is now: one more sign-in
   * (`permission_changed`), or the first "Send email" tick (`permission_needed`). Absent when a yes can send.
   */
  readonly email_needs?: "permission_needed" | "permission_changed";
  /** D304: on a setup card, what happened to it. */
  readonly setup?: SetupCardState;
  /** D226: on a pending email card, the row of the connection it is for (`McpConnection.id`). Absent when that account isn't connected any more. */
  readonly email_account?: number;
  /** 28o: an answered owner question's answers, question text to the chosen option(s). Untrusted text: render escaped. */
  readonly answers?: Readonly<Record<string, string>>;
  /** 28o: the owner's notes on those answers, by question text. */
  readonly notes?: Readonly<Record<string, string>>;
  /** C5: the questions the owner answered by typing ("Other") instead of picking, with the typed text (also in `answers`). Untrusted text: render escaped. */
  readonly other?: Readonly<Record<string, string>>;
  /**
   * C5 (D85): on a pending owner question that takes no typed answer (a lane question's own card, or a coordinator's
   * card that mirrors one), the kernel's reason; the card then offers no Other…. Absent when Other is offered.
   */
  readonly other_refused?: string;
  /** 28o: why the kernel withdrew an owner question before it was answered (`session_ended`, `kernel_start`; S5, a lane question's card: `lane_question_gone`, `lane_run_closed`; item 11: `lane_question_answered`). */
  readonly withdrawn_question?: string;
  /**
   * Item 11: a lane question's card the kernel closed because the lane was answered without it (`withdrawn_question`
   * `lane_question_answered`), or the coordinator's copy of that question (`lane_twin_of`): the label, Loomwright's
   * `source` (`human`, `policy`) and `via`, and who answered it in Studio (`null`: outside Studio). The row is stored
   * as an answer (approved once, by who answered it in Studio, else the kernel). Untrusted text: render escaped.
   */
  readonly answered_elsewhere?: { readonly label: string; readonly source: string | null; readonly via: string | null; readonly studio_by: string | null };
  /** Item 11: for the coordinator's copy of a lane question, closed when the lane had its answer: that lane question. Untrusted text: render escaped. */
  readonly lane_twin_of?: { readonly parent_run_id: string; readonly lane: string; readonly tool_use_id: string };
  /**
   * D90: on a pending question card held for the owner, when it was held: by the owner ("Leave for me"), or by the
   * kernel when the Manager picked an option Loomwright marks owner-only (D92). While held, neither the project Manager
   * (auto mode or allowed kinds) nor a run session answers it; only the owner does. Present only then.
   */
  readonly owner_hold?: { readonly held_at: string };
  /**
   * D90: on a decided question card, who chose the answer, as Studio recorded it (the kernel's `AnsweredBy`). Loomwright's
   * own `source` says `human` for every lane answer, so this, not `answered_elsewhere.source`, says who chose. Absent on
   * a card decided before D90. `agent` is untrusted text: render escaped.
   */
  readonly answered_by?: AnsweredBy;
  /**
   * D190: on a kernel-held lane question card, where an answer Loomwright could not hand to the lane at once stands
   * (the kernel's `LaneDelivery`): `waiting` for it to start the lane again, `delivered`, `lost` (the lane never got it
   * and still asks: card `returned_as` asks the owner again), `gone` (the lane stopped asking) or `run_closed`. A card
   * is decided once it has an answer, so only one the owner holds is still pending with a `waiting` one. Absent when the
   * answer went straight through. `label` is untrusted text: render escaped.
   */
  readonly lane_delivery?: LaneDelivery;
  /** D190: on a card that asks a lane question again because its kept answer was lost: the earlier card and that answer (untrusted text). */
  readonly asks_again?: { readonly card: number; readonly label: string };
  /**
   * D107: on a pending kernel-held action card (the run-login card's Retry / Leave it, the watchdog's Wake it / Leave
   * it, and the rest), its two answers as the kernel names them (`KERNEL_HELD_CHOICES`): the `once` one approves, the
   * `deny` one denies, and the card takes no Always. Absent on every other approval, which keeps Allow once / Deny.
   */
  readonly choices?: readonly ApprovalChoice[];
  /** D257: on Gmail's own question about an email, its lasting answer for the email's recipients, in Gmail's words. Absent when Gmail didn't offer it. */
  readonly gmail_always?: { readonly label: string };
  /**
   * D169: on a question card held for the owner, the advice it carries: the Manager's plain summary, a plain line per
   * option, the recommended option and whether it may be taken in one click (`one_click`); or only Loomwright's own
   * "(Recommended)" mark (`by: "loomwright"`, empty summary). Model text: render as text. Absent when there is none.
   */
  readonly advice?: CardAdvice;
  /**
   * D206: where the help the owner asked for on this question card stands ("Help me decide"). Absent on a card nobody
   * asked about; the help itself is `GET /approvals/:id/help`.
   */
  readonly help?: "checking" | "ready" | "failed" | "out_of_date" | "over";
  /**
   * D171: on a Loomwright cockpit action's Ask card (payload `source: "cockpit"`), who started the run it holds, as the
   * kernel read it from that run row (the kernel's `ApprovalView.started_by`), never the card's agent. Absent otherwise.
   */
  readonly started_by?: "owner" | "wright" | "signal";
}

/** D199: what a check of a question card found (the kernel's `CardCheckResult`). Model text throughout: render as text. */
export interface CardCheckResult {
  readonly asks: string;
  readonly questions: readonly { readonly question: string; readonly options: readonly CardAdviceOption[]; readonly recommended: CardAdvicePick | null }[];
  readonly checked: readonly { readonly claim: string; readonly result: "true" | "false" | "partly"; readonly found: string; readonly source: string; readonly decides: boolean }[];
  readonly not_confirmed: readonly { readonly what: string; readonly why: string }[];
  readonly why: string;
  readonly would_change: string;
  readonly rulings: readonly string[];
  readonly one_click: CardAdvice["one_click"];
}

/** D206: the help on a question card (the kernel's `CardHelpView`). */
export interface CardHelp {
  readonly card: number;
  readonly pending: boolean;
  readonly asked_at: IsoTime;
  readonly lane: string | null;
  readonly check: {
    readonly id: number;
    readonly status: "running" | "done" | "failed" | "stopped" | "lost" | "replaced";
    readonly outcome: string | null;
    readonly session: number | null;
    readonly started_at: IsoTime;
    readonly ended_at: IsoTime | null;
    readonly result: CardCheckResult | null;
    readonly compare: { readonly agree: boolean; readonly differs: string | null } | null;
    /** Null when nobody measured them: say so, never 0. */
    readonly tokens: number | null;
    readonly out_of_date: "card_gone" | "question_changed" | "pull_request_moved" | null;
  };
  /** What the check has read so far, from the calls Studio recorded. */
  readonly steps: readonly string[];
  /** Until when LW Manager waits, while it does. */
  readonly hold: { readonly until: IsoTime; readonly minutes: number; readonly manager_waits: boolean } | null;
  readonly kept: boolean;
  readonly manager_may_answer: boolean;
}

export interface CardHelpResponse {
  readonly help: CardHelp | null;
}

/** D190: where a lane question's kept answer stands (`Approval.lane_delivery`). */
export interface LaneDelivery {
  readonly state: "waiting" | "delivered" | "lost" | "gone" | "run_closed";
  readonly label: string;
  /** Who chose it; absent when Studio did not see who. */
  readonly answered_by?: AnsweredBy;
  readonly held_at: string;
  readonly returned_as?: number;
}

/** D169: one option of one question, with what picking it does in plain words (`""` when the advice gives none). */
export interface CardAdviceOption {
  readonly label: string;
  readonly says: string;
}

/** D169: the recommended answer to one question: a label exactly, its note, and a Fix selected's finding numbers. */
export interface CardAdvicePick {
  readonly label: string;
  readonly note?: string;
  readonly findings?: readonly number[];
}

/** D169: a held card's advice (`GET /approvals`'s `advice`). */
export interface CardAdvice {
  readonly approval_id: number;
  readonly by: "manager" | "loomwright";
  readonly manager: string | null;
  readonly session: number | null;
  readonly summary: string;
  readonly questions: readonly { readonly question: string; readonly options: readonly CardAdviceOption[]; readonly recommended: CardAdvicePick | null }[];
  readonly reason: string;
  /** The kernel's own lines shown beside the button (a finding the pick leaves for the owner's ruling). */
  readonly rulings: readonly string[];
  readonly one_click: { readonly ok: true } | { readonly ok: false; readonly why: string };
  readonly at: string;
}

/** D107: one answer of a kernel-held card: the button's words (kernel text, render as text) and the decision it sends. */
export interface ApprovalChoice {
  readonly label: string;
  readonly decision: "once" | "deny";
}

/** D90: who chose an answer. `loomwright_policy`: Loomwright's lane relay hook; `outside`: nothing Studio ran or saw. */
export interface AnsweredBy {
  readonly role: "owner" | "manager" | "agent" | "loomwright_policy" | "outside";
  readonly agent: string | null;
  /** For the Manager: auto mode (D65) or the owner's allowed kinds (D57). */
  readonly mode: "auto" | "allowed_kinds" | null;
  /** The kernel session that ran Loomwright's `lane-answer` itself (a run session relaying the answer), when one did. */
  readonly session?: number;
  /** D120: for the owner, the standing answer (its id) that chose it, not a click on the card. */
  readonly standing?: number;
}

export interface ApprovalsQuery {
  readonly all?: "1";
}

export interface ApprovalsResponse {
  readonly approvals: readonly Approval[];
}

/**
 * `POST /approvals/:id/approve`. `always` only for a rail approval from a playbook session. `owner_grant` is
 * the owner's own tracker grant, ticked on a held crew create or update (item 21b): only with `once`, a tool
 * list the kernel checks against that connection's stored list and applies in the same decision, as the owner's
 * (a tool it does not list, or any other approval, is refused `invalid_body` / `invalid_approval` and nothing
 * is decided). Absent when nothing was ticked. `mode` is the owner's Draft / Live choice on a held
 * `kernel_playbook_enable` (D50): only with `once`; `live` enables the playbook live at the approved version,
 * after every enable check, as the owner's (`mode_set_by = 'owner'`); `draft` changes no mode. Anything but
 * `"draft"` / `"live"` is refused `invalid_body`; a mode with `always`, or on any other approval, `invalid_approval`,
 * and nothing is decided. The Approvals screen sends it only when the owner chose Live.
 */
export interface ApproveBody {
  readonly decision: "once" | "always";
  readonly owner_grant?: OwnerGrant;
  readonly mode?: "draft" | "live";
  /** 28o: the owner's answers to a question card (required then, `once` only): question text to a label, or labels for a multi-select question. */
  readonly answers?: Readonly<Record<string, string | readonly string[]>>;
  /** 28o: optional notes by question text. */
  readonly notes?: Readonly<Record<string, string>>;
  /**
   * C5: typed answers ("Other"), question text to 1-2,000 characters, each for a question with no entry in `answers`.
   * A pick and a typed answer on one question, an unknown question or an empty text is refused `invalid_approval`, and
   * so is any typed answer on a lane question's own card (Loomwright's lane-answer takes only its options).
   */
  readonly other?: Readonly<Record<string, string>>;
  /**
   * D152: question text to the draft numbers an AUT-DISMISS "Fix selected on this PR" answer fixes. Such a pick needs
   * them (or a note of numbers alone), and the kernel makes that question's note exactly those numbers, which is where
   * Loomwright reads them. Findings on any other answer, beside a note of other words, or not listed by the question are
   * refused `invalid_approval`.
   */
  readonly findings?: Readonly<Record<string, readonly number[]>>;
  /** D257: with `once`, on a card that has `gmail_always`: the owner pressed that answer. Anywhere else it is refused `invalid_approval`. */
  readonly gmail_always?: true;
}

/** The tracker tools the owner ticks on a held card: one MCP kind and the server's own tool names its connection lists. */
export interface OwnerGrant {
  readonly kind: McpConnectionKind;
  readonly tools: readonly string[];
}

/** Approve and deny both answer the approval after the decision. */
export interface ApprovalDecisionResponse {
  readonly approval: Approval;
}

export interface Grant {
  readonly id: number;
  readonly playbook: ApprovalPlaybook;
  readonly action: string;
  readonly payload: unknown;
  readonly requesting_agent: string;
  readonly granted_at: IsoTime | null;
  readonly current: boolean;
}

export interface GrantsResponse {
  readonly grants: readonly Grant[];
}

export interface RevokeGrantResponse {
  readonly grant: Grant;
}

// ---- Triggers ------------------------------------------------------------------------

export interface Trigger {
  readonly id: number;
  readonly owning_agent: string;
  readonly playbook: string | null;
  readonly kind: string;
  readonly spec: unknown;
  readonly action: string;
  readonly text: string;
  readonly enabled: boolean;
  readonly enabled_changed_by: string | null;
  readonly enabled_changed_at: IsoTime | null;
  readonly next_fire_at: IsoTime | null;
  readonly last_fired_at: IsoTime | null;
  readonly last_result: string | null;
  readonly created_by: string;
  readonly created_at: IsoTime;
  /** A trigger that waits for something new (D324). Absent on any other. */
  readonly watch?: TriggerWatch;
}

/** What a watching trigger waits for and its last look, in the kernel's plain words (`kernel/src/triggers/watch.ts` `WatchView`). */
export interface TriggerWatch {
  /** "the page https://… changes". */
  readonly waits: string;
  /** What counts, and what doesn't. */
  readonly counts: string;
  /** How often it looks. */
  readonly looks: string;
  /** `null`: it hasn't looked since it was turned on or changed. */
  readonly looked_at: IsoTime | null;
  readonly found: string | null;
  /** The last look failed: `found` says why. */
  readonly failed: boolean;
  /** When it last started the playbook. */
  readonly started_at: IsoTime | null;
}

// ---- Frame (D338): GET /frame, POST /frame/install ---------------------------------------------------------------

/** The install the owner pressed: the one running, or the last since the kernel started. */
export interface FrameInstallRun {
  readonly state: "running" | "installed" | "failed";
  readonly started_at: IsoTime;
  readonly finished_at: IsoTime | null;
  readonly steps: readonly { readonly command: string; readonly exit: number | null; readonly output: string }[];
  readonly message: string | null;
}

export interface FrameResponse {
  /** `off`: installed, and switched off in Claude's plugin settings. `unreadable`: nobody can tell; `reason` says why. */
  readonly install: { readonly state: "installed" | "missing" | "off" | "unreadable"; readonly version: string | null; readonly reason: string | null };
  /** What Install Frame runs, in order. */
  readonly commands: readonly string[];
  readonly run: FrameInstallRun | null;
  /** The idea that is being made, or waits for the owner's press (D341). */
  readonly making: number | null;
}

// ---- Frame's Library (D339): GET /frame/library, and the owner's folders and named projects ----------------------

export interface FrameFolder {
  readonly id: number;
  readonly name: string;
}

/** `unknown`: the thing is broken, so Frame can't tell. */
export type FrameItemKind = "still" | "moving" | "film" | "series" | "unknown";

export interface FrameItem {
  /** `project:<id>`, or the kernel's own id for a thing Frame made. */
  readonly id: string;
  readonly kind: FrameItemKind;
  readonly name: string;
  /** The Library folder it is in. */
  readonly folder: number | null;
  readonly at: IsoTime | null;
  /** Who acts next: the AI (`working`; `approved` when only the finished file is left to make), the owner (`waiting`) or nobody. Null for a film or series. */
  readonly who: "working" | "approved" | "waiting" | "done" | "broken" | null;
  /** The key of its picture, for `GET /frame/picture/:key`. A film or series shows its newest. Null: there is none to show. */
  readonly picture: string | null;
  /** Its finished file that moves (D345): a GIF by the key of a picture, a clip or film by the key of a clip, for `clipAddress`. Null: there is none
   *  that is still right. */
  readonly moving: { readonly kind: "gif" | "clip"; readonly key: string } | null;
  /** What was made in a film or series. Null: Frame couldn't be asked. */
  readonly inside: { readonly made: number; readonly waiting: number } | null;
  /** Its folder on disk isn't there any more. */
  readonly gone: boolean;
  /** How many approved things go if it goes: 1 or 0 for a thing of its own. */
  readonly approved: number;
  /** The room its whole folder takes (D342). Null: not counted yet, or the folder is missing. */
  readonly size: FrameSize | null;
}

export interface FrameSize {
  readonly bytes: number;
  /** There is more than this: not everything could be counted. With 0 bytes, nothing could. */
  readonly more: boolean;
}

export interface FrameLibraryResponse {
  /** Why nothing can be moved to the Trash on this computer. Null: it can. */
  readonly no_trash: string | null;
  readonly folders: readonly FrameFolder[];
  readonly items: readonly FrameItem[];
  /** Whether Frame could be asked what it made. `old`: it is from before it could answer. `failed`: `reason` says what went wrong. */
  readonly made: { readonly state: "ok" | "missing" | "off" | "unreadable" | "old" | "failed"; readonly version: string | null; readonly reason: string | null };
}

export interface FrameNameBody {
  readonly name: string;
}

/** Puts things in a folder, or in none. */
export interface FramePlaceBody {
  readonly items: readonly string[];
  readonly folder: number | null;
}

/** One thing that wasn't moved or deleted, and why. */
export interface FrameFailed {
  readonly item: string;
  readonly error: string;
  readonly message: string;
}

export interface FramePlaceResponse {
  readonly moved: readonly string[];
  readonly failed: readonly FrameFailed[];
}

/** `POST /frame/library/delete` (D342): each thing with what the owner was shown of it. What is no longer so isn't deleted. */
export interface FrameDeleteBody {
  readonly items: readonly { readonly item: string; readonly made: number | null; readonly approved: number; readonly gone: boolean }[];
}

export interface FrameDeleteResponse {
  readonly deleted: readonly string[];
  readonly failed: readonly FrameFailed[];
}

export interface FrameProjectBody {
  readonly kind: "film" | "series";
  readonly name: string;
}

export interface FrameProject extends FrameProjectBody {
  readonly id: number;
}

// ---- What Frame made, and the owner's Approve (D340): GET /frame/projects/:id, /frame/thing, /frame/picture/:key, POST /frame/approve ----

/** One film or series with what is in it. */
export interface FrameInsideResponse extends FrameProject {
  readonly gone: boolean;
  readonly items: readonly FrameItem[];
  readonly made: FrameLibraryResponse["made"];
  readonly no_trash: string | null;
}

export interface FrameThingQuery {
  readonly item: string;
}

export interface FrameVersion {
  readonly id: string;
  /** It moves: a clip, or a GIF. */
  readonly moves: boolean;
  /** The key of a still or a GIF. */
  readonly picture: string | null;
  /** The key of a clip, for `clipAddress` (D345). */
  readonly clip: string | null;
  /** The file's fingerprint: an approval names it. */
  readonly sha: string;
  readonly maker: string | null;
  /** Why it was turned down. Null: it wasn't. */
  readonly rejected: string | null;
  /** What a fresh viewer answered for each line of the list. Null: nobody has looked. */
  readonly seen: readonly { readonly text: string; readonly unwanted: boolean; readonly answer: "yes" | "no" | "unsure"; readonly saw: string }[] | null;
  /** Everything wrong with it, in words. An approval names them all. */
  readonly faults: readonly string[];
  /** Why it can't be approved. Null: it can. */
  readonly blocked: "rejected" | "changed" | "viewer" | "too_large" | "wrong_kind" | "list" | "closed" | "clip" | null;
}

export interface FrameThing {
  readonly item: string;
  readonly name: string;
  readonly kind: "still" | "moving";
  readonly project: { readonly id: number; readonly name: string } | null;
  readonly words: string;
  readonly versions: readonly FrameVersion[];
  /** Frame's own pick. */
  readonly best: string | null;
  /** The approved picture. `here`: it was approved with the button in Studio. `current`: its file is still that one. */
  readonly approved: { readonly version: string; readonly here: boolean; readonly current: boolean } | null;
  /** The key of the finished GIF. */
  readonly finished: string | null;
  /** The key of the finished clip (D345). */
  readonly finished_clip: string | null;
  /** An approved still whose finished file isn't made. */
  readonly unfinished: boolean;
  readonly finish_message: string | null;
  /** How it was made on this page (D341). Null: it was made elsewhere. */
  readonly making: { readonly id: number; readonly status: FrameMakingStatus; readonly message: string | null; readonly look_message: string | null } | null;
}

/** One picture, as base64. */
export interface FramePicture {
  readonly type: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  readonly data: string;
}

/** `GET /frame/clip/:key` (D345): a clip or film is there and plays. Its bytes come from the address of `clipAddress`, never through a route. */
export interface FrameClip {
  readonly type: "video/mp4" | "video/webm";
  readonly size: number;
}
/** The one kind of address the page's rules let it play from (`media-src` in `index.html`). The main process answers it (`electron/frame-clips.ts`). */
export const CLIP_SCHEME = "frame-clip";
export const clipAddress = (key: string): string => `${CLIP_SCHEME}://clip/${key}`;

/** The owner's yes to one picture: the very file that was on show, and every fault they were shown. */
// ---- Making a still (D341): GET /frame/makers, POST /frame/making and below it, POST /frame/finish ----------------

export interface FrameMaker {
  readonly id: string;
  readonly label: string;
  readonly ready: boolean;
  readonly why: string | null;
  readonly shapes: readonly string[];
  /** Empty: it has none to choose for a picture. */
  readonly quality: readonly string[];
}

export interface FrameMakersResponse {
  readonly makers: readonly FrameMaker[];
}

/** `given`: the owner said it. Otherwise it was filled in for them. */
export interface FramePart {
  readonly text: string;
  readonly given: boolean;
}

export interface FramePlan {
  /** `before` joins a part to the one before it, spaces included. */
  readonly parts: readonly (FramePart & { readonly before: string })[];
  /** What kind of picture it is, to follow "It is". */
  readonly style: FramePart;
  readonly never: readonly FramePart[];
  readonly colours: readonly string[];
}

export type FrameMakingStatus = "planning" | "planned" | "making" | "looking" | "done" | "failed" | "stopped" | "lost";

export interface FrameMaking {
  readonly id: number;
  readonly idea: string;
  readonly status: FrameMakingStatus;
  readonly plan: FramePlan | null;
  readonly order: { readonly shape: string; readonly count: number; readonly maker: string; readonly quality: string | null } | null;
  readonly item: string | null;
  readonly made: number;
  /** Something was sent, or may have been. */
  readonly may_count: boolean;
  readonly can_make: boolean;
  readonly message: string | null;
  /** Why no fresh viewer has looked. */
  readonly look_message: string | null;
  readonly tokens: number | null;
}

/** Each part as it is on the screen, in the plan's order. An empty one was taken out. */
export interface FrameMakeBody {
  readonly parts: readonly string[];
  readonly style: string;
  readonly never: readonly string[];
  readonly shape: string;
  readonly count: number;
  readonly maker: string;
  readonly quality: string | null;
}

export interface FrameApproveBody {
  readonly item: string;
  readonly version: string;
  readonly sha: string;
  readonly accept: readonly string[];
}

// ---- Automations (D326): GET /automations/starts, POST /automations/drafts, GET /automations/history[/:id] ------

/** What this kernel can start a playbook on, by its own names (`github.pulls`, …) beside a time. */
export interface AutomationStartsResponse {
  readonly sources: readonly string[];
}

/** An idea the owner read on its card and switched on: the ordinary draft playbook to make of it. */
export interface AutomationDraftBody {
  readonly name: string;
  readonly intent: string;
  readonly cron: string;
  /** An IANA zone. */
  readonly tz: string;
  readonly model: string;
  readonly token_limit: number;
}

export interface AutomationDraftResponse {
  readonly playbook: Playbook;
  /** False: the same draft was already there, so none was made. */
  readonly created: boolean;
}

/** What came of a fire. `waiting`: not started yet, or put off; `unknown`: from before Studio kept what it started. */
export type AutomationHistoryState = "running" | "waiting" | "failed" | "done" | "missed" | "unknown";

/** One thing a fire started. `error` is untrusted. */
export type AutomationStarted =
  | { readonly kind: "run"; readonly state: AutomationHistoryState; readonly run: PlaybookRun }
  | { readonly kind: "session"; readonly state: AutomationHistoryState; readonly session: number; readonly status: string }
  | { readonly kind: "queued"; readonly state: AutomationHistoryState; readonly error: string | null };

/** One time a trigger fired or missed, with what came of it. `name` and `reason` are untrusted. */
export interface AutomationHistoryRow {
  readonly id: number;
  readonly kind: "trigger_fired" | "trigger_missed";
  readonly at: IsoTime;
  readonly trigger_id: number | null;
  readonly scheduled_at: IsoTime | null;
  readonly reason: string | null;
  readonly action: string | null;
  /** The playbook's name, else the trigger's text; "" when neither is there any more. */
  readonly name: string;
  readonly playbook: { readonly id: number; readonly slug: string; readonly name: string } | null;
  readonly state: AutomationHistoryState;
  /** How many things it started; `null` when that wasn't kept. */
  readonly count: number | null;
  /** The first of them in a list; all of them in `GET /automations/history/:id`. */
  readonly started: readonly AutomationStarted[];
}

export interface AutomationHistoryQuery {
  readonly before?: string;
  readonly limit?: string;
  readonly state?: AutomationHistoryState;
  readonly trigger?: string;
  readonly q?: string;
}

/** `rows` may be fewer than the limit, or none, with older ones left: go on from `next_before`. */
export interface AutomationHistoryResponse {
  readonly rows: readonly AutomationHistoryRow[];
  /** The newest fire this page looked at; `null` with none. */
  readonly newest: number | null;
  readonly next_before: string | null;
}

export interface AutomationHistoryRowResponse {
  readonly row: AutomationHistoryRow;
}

export interface TriggersQuery {
  readonly all?: "1";
}

export interface TriggersResponse {
  readonly triggers: readonly Trigger[];
}

/** `POST /triggers/:id/on`: a past `once` trigger needs `confirm` (else `409 needs_confirmation`). */
export interface TriggerOnBody {
  readonly confirm?: true;
}

export interface TriggerToggleResponse {
  readonly trigger: Trigger;
  readonly changed: boolean;
}

// ---- Playbooks -----------------------------------------------------------------------

/** A `playbooks` row. `name` and `intent` are untrusted. */
export interface Playbook {
  readonly id: number;
  readonly slug: string;
  readonly name: string;
  readonly owning_agent: string;
  readonly intent: string;
  readonly status: string;
  readonly version: number;
  readonly dedupe_key_spec: string | null;
  readonly dedupe_key_set_by: string | null;
  readonly priority: string;
  readonly priority_set_by: string | null;
  readonly model: string | null;
  readonly model_set_by: string | null;
  readonly effort: string | null;
  readonly effort_set_by: string | null;
  readonly token_limit_per_day: number | null;
  readonly token_limit_set_by: string | null;
  readonly api_key_fallback_json: string | null;
  readonly api_key_fallback_set_by: string | null;
  readonly created_at: IsoTime;
  readonly updated_at: IsoTime;
  /** The kernel's `PLAYBOOK_MODES` value (`draft` / `live`; migration 17, default `draft`). Phase 6 accepts only `draft`. */
  readonly mode: string;
  readonly mode_set_by: string | null;
  /** `none`, `studio_approval` or `reviews:<N>` (the kernel's `MERGE_REQUIREMENT_KINDS`; migration 21); null until set, the kernel ships no default. */
  readonly merge_requirement: string | null;
  readonly merge_requirement_set_by: string | null;
  /**
   * 28l (migration 37): whether the playbook's runs use Loomwright's PR claim, `off` or `on` (the kernel's
   * `PR_CLAIM_VALUES`); null until set, which the kernel reads as `off`. Optional: a kernel before 28l sends none.
   */
  readonly pr_claim?: string | null;
  readonly pr_claim_set_by?: string | null;
  /** hk-1 (migration 29): when the owner archived it; null when it is not archived. Optional: a kernel before hk-1 sends none. */
  readonly archived_at?: IsoTime | null;
}

// ---- Usage state (hk-1) --------------------------------------------------------------

/** The kernel's `USAGE_STATES` (`kernel/src/console/usage-state.ts`). */
export type UsageState = "in_use" | "idle" | "unused" | "stale" | "off" | "archived";

/** One crew member's or playbook's usage: its state and its last use (null: never used). */
export interface Usage {
  readonly state: UsageState;
  readonly last_used_at: IsoTime | null;
}

/** The window "recent" is read against: the owner's (`set_by: "owner"`), or the kernel's labelled proposal until the owner sets one. */
export interface UsageWindow {
  readonly days: number;
  readonly set_by: "owner" | "default";
  readonly file_error?: string;
}

/** `GET` and `PUT /usage-window` (hk-1, a setting since D322): whole days from 1 to 3650. */
export interface UsageWindowResponse {
  readonly window: UsageWindow;
}

export interface PlaybookListing extends Playbook {
  readonly trigger_id: number | null;
  readonly next_fire_at: IsoTime | null;
  /** hk-1. Optional: a kernel before hk-1 sends none (shown as nothing, never as a state). */
  readonly usage?: Usage;
}

export interface PlaybooksQuery {
  readonly all?: "1";
  /** hk-1: include archived playbooks (left out otherwise, `all` or not). */
  readonly archived?: "1";
}

export interface PlaybooksResponse {
  readonly playbooks: readonly PlaybookListing[];
  readonly usage_window?: UsageWindow;
}

/** `GET /playbooks/:ref` (an id or a slug). Answers for an archived playbook too. */
export interface PlaybookDetailResponse {
  readonly playbook: Playbook;
  readonly versions: readonly { readonly version: number; readonly created_at: IsoTime }[];
  readonly trigger: Trigger | null;
  readonly usage?: Usage;
}

/** `POST /playbooks/:id/set`: both strings, the value as typed on the CLI (`none` clears). */
export interface PlaybookSetBody {
  readonly field: string;
  readonly value: string;
}

export interface PlaybookChangeResponse {
  readonly playbook: Playbook;
  readonly changed: boolean;
  readonly mirror_error?: string;
}

/** `POST /playbooks/:id/run`: the body is empty or `{}`. */
export interface PlaybookRunResponse {
  readonly queue_id: number;
  readonly created: boolean;
  readonly playbook: number;
  readonly version: number;
  readonly scheduled_at: IsoTime;
}

// ---- Agents ----------------------------------------------------------------------------

/** D205: one agent's grants, by kind (`RosterEntry.connector_grants`). */
export interface ConnectorGrants {
  readonly github?: "read" | "write";
  readonly jira?: readonly string[];
  readonly clickup?: readonly string[];
  readonly slack?: readonly string[];
  /** D214: Studio's own email actions, never Google's tools. */
  readonly gmail?: readonly string[];
  /** D265: Studio's own calendar actions, never Google's tools. */
  readonly google_calendar?: readonly string[];
  /** D226: `gmail` for each mailbox, by its address in lower case, Yahoo's among them (D320); `gmail` is then all of them together. Absent while only the first Gmail is ticked. */
  readonly mailboxes?: Readonly<Record<string, readonly string[]>>;
}

export interface RosterEntry {
  readonly id: string;
  readonly display_name: string;
  readonly avatar: { readonly shape: string; readonly hue: string };
  readonly status: string;
  readonly created_by: string | null;
  readonly approval_id: number | null;
  readonly model: string | null;
  /** D197: the saved effort level; null when none is set (or the file does not read ok). Optional: a kernel before D197 sends none, read as not reported. */
  readonly effort?: string | null;
  readonly settings_error: string | null;
  readonly tokens_today: number;
  readonly tokens_per_day: number | null;
  readonly sessions_running: number;
  readonly sessions_at_once: number | null;
  /** D273: in whose existing chats it may write; null when its settings file does not read ok. Optional: an older kernel sends none. */
  readonly writes_in?: readonly string[] | "every" | null;
  /**
   * Phase 6 item 08: the connectors the owner granted this agent (`["github"]`),
   * `[]` for none, `null` when its settings file does not read ok (for Wright,
   * also when `wright.json` is absent). Optional, so a roster that predates the
   * grant still types; a missing value reads as unknown, never as no grant.
   */
  readonly connectors?: readonly ConnectorKind[] | null;
  /**
   * D205: what each grant holds: GitHub's level and, per MCP kind, the server's tool names. A kind with no grant is
   * absent and `{}` is none; `null` when its settings file does not read ok. Optional: a kernel before D205 sends none, read as unknown.
   */
  readonly connector_grants?: ConnectorGrants | null;
  /**
   * D218: the ways its tool policy lets it send text off this Mac with no card: the web tools, or commands that may reach
   * the network. `null` when its settings file does not read ok. Optional: an older kernel sends none, read as unknown.
   */
  readonly open_access?: readonly ("web" | "commands")[] | null;
  /** hk-1: when the owner archived it; null when not (always for Wright). Optional: a kernel before hk-1 sends none. */
  readonly archived_at?: IsoTime | null;
  /** hk-1: its usage state against the owner's window. Optional, as above. */
  readonly usage?: Usage;
  /**
   * D115: how many folders the member reaches (a project's Manager slot, sessions started there) that no workspace in
   * its charter holds; `null` when its settings file does not read ok (unknown, never none); 0 for Wright. Optional:
   * a kernel before D115 sends none, read as unknown.
   */
  readonly workspace_mismatches?: number | null;
}

/** `GET /agents[?archived=1]`: archived members only with `archived=1` (hk-1). */
export interface AgentsResponse {
  readonly agents: readonly RosterEntry[];
  readonly usage_window?: UsageWindow;
}

/** An `agents` row. `display_name` and `charter_json` are untrusted. */
export interface AgentRow {
  readonly id: string;
  readonly display_name: string;
  readonly avatar_shape: string;
  readonly avatar_hue: string;
  readonly status: string;
  readonly created_by: string;
  readonly approval_id: number | null;
  readonly charter_json: string;
  readonly created_at: IsoTime;
  readonly updated_at: IsoTime;
}

export interface AgentDetailResponse {
  readonly agent: RosterEntry;
  readonly settings: {
    readonly file: string;
    readonly content: unknown;
    readonly error: { readonly error: string; readonly field?: string; readonly message: string } | null;
  };
  readonly never: readonly string[] | null;
  readonly workspaces: readonly string[] | null;
  readonly memory: { readonly dir: string; readonly files: readonly { readonly name: string; readonly path: string; readonly present: boolean }[] };
  readonly charter: unknown;
  /**
   * The member's granted kernel tools grouped by catalogue job, in the order the held charter card groups them,
   * the tools the catalogue does not list last (item 21b). `null` when the settings file was refused or the
   * kernel has no catalogue; absent from an older kernel's answer.
   */
  readonly jobs?: readonly AgentJobGroup[] | null;
  /**
   * Whether each of the member's ticket duties can read its tracker's tickets (item 21b): one entry per ticket duty,
   * from the same check the held charter card uses. `[]` when it has none, `null` when the settings file was refused
   * (its grant is unknown); absent from an older kernel's answer.
   */
  readonly tracker_access?: readonly TrackerAccess[] | null;
  /** D115: the saved projects whose Manager slot names the member. Absent from a kernel before D115. */
  readonly serves?: readonly ServedProject[];
  /**
   * D115: each folder the member reaches that no workspace in its charter holds, Manager slots first. `[]` when
   * none, `null` when the settings file was refused (its workspaces are unknown); absent from a kernel before D115.
   */
  readonly workspace_mismatches?: readonly WorkspaceMismatch[] | null;
}

/** D115: a saved project whose Manager slot names the member. */
export interface ServedProject {
  readonly workspace_id: number;
  readonly path: string;
  readonly repo: string | null;
  /** Whether a workspace the charter lists holds this project's folder; `null` when its settings file does not read ok (unknown, never "not listed"). */
  readonly listed: boolean | null;
  readonly auto_mode: boolean;
  readonly allowed_kinds: number;
}

/** D115: a folder the member reaches that its charter doesn't list. */
export interface WorkspaceMismatch {
  /** The folder `POST /agents/:id/workspaces/add` takes. */
  readonly path: string;
  readonly workspace_id: number | null;
  readonly repo: string | null;
  readonly manager_slot: boolean;
  readonly sessions: number;
  readonly last_session_at: IsoTime | null;
  /** Why it can't be a workspace (a protected folder, the data dir), or null when it can be added. */
  readonly blocked: string | null;
  /** The finding in the kernel's words. */
  readonly line: string;
}

/** D115: `POST /agents/:id/workspaces/add`, the owner's confirm of one flagged folder. Refused to a session. */
export interface AgentWorkspaceAddBody {
  readonly path: string;
}

export interface AgentWorkspaceAddResponse {
  readonly agent: AgentRow;
  readonly field: "workspaces";
  readonly old: readonly string[];
  readonly new: readonly string[];
  readonly changed: boolean;
}

/** `TrackerAccess.status`: `granted`; `no_access` (connected, and the member lacks the read access); `not_connected`; `no_source` (the duty names no tracker). A closed list the kernel owns (`TRACKER_STATUSES`). */
export type TrackerAccessStatus = "granted" | "no_access" | "not_connected" | "no_source";

/** One ticket duty's tracker, and whether the member can read it. */
export interface TrackerAccess {
  /** The duty's text. */
  readonly duty: string;
  /** The tracker the duty states; `null` when it states none. `github` is GitHub Issues. */
  readonly source: ConnectorKind | null;
  readonly status: TrackerAccessStatus;
  /** The finding in plain words: "Ticket Runner can't read ClickUp tickets yet: it has no ClickUp access". */
  readonly line: string;
}

/** One catalogue job of a member's granted kernel tools. */
export interface AgentJobGroup {
  /** The catalogue job's id; `null` for the "Other tools" group (granted kernel tools the catalogue does not list). */
  readonly job: string | null;
  /** The job's label ("Hand tickets to /automate"), or "Other tools". */
  readonly label: string;
  /** The granted kernel tools' names, without the `mcp__kernel__` prefix. */
  readonly tools: readonly string[];
}

/** `POST /agents`: a charter, as the owner saw it (the kernel validates it whole). */
export type AgentCreateBody = Readonly<Record<string, unknown>>;

/** `201`. */
export interface AgentCreateResponse {
  readonly agent: AgentRow;
  readonly files: unknown;
  readonly files_error: unknown;
}

export interface AgentRenameBody {
  readonly display_name: string;
}

/** Rename, off and on answer the row after the change. */
export interface AgentChangeResponse {
  readonly agent: AgentRow;
  readonly changed: boolean;
}

/** The fields `POST /agents/:id/set` takes for a crew member. */
export type AgentSetField = "model" | "effort" | "permission_mode" | "limits.tokens_per_day" | "limits.sessions_at_once" | "limits.delegation_depth";

/** D198: the values `GET /agents/:id/edit` opens the form with. Wright's holds only the model, effort and limits. */
export interface AgentEditValues {
  readonly model: string | null;
  readonly effort: string | null;
  readonly limits: { readonly tokens_per_day: number | null; readonly sessions_at_once: number | null; readonly delegation_depth: number | null };
  readonly display_name?: string;
  readonly avatar?: { readonly shape: string; readonly hue: string };
  readonly persona?: string;
  readonly duties?: readonly string[];
  readonly boundaries?: readonly string[];
  readonly permission_mode?: string | null;
  readonly tool_policy?: { readonly allowedTools: readonly string[]; readonly allowedBashPrefixes: readonly string[] };
  readonly never?: readonly string[];
  readonly workspaces?: readonly string[];
  /** D230: null until the owner first saves it, which is Off. */
  readonly browser: BrowserSettings | null;
  /** D273: in whose existing chats it may write; null until the owner first saves it (Off for a member, every chat for Wright). Optional: an older kernel sends none. */
  readonly other_chats?: { readonly access: "off" | "only" | "every"; readonly agents?: readonly string[] } | null;
}

/** D230: Studio's browser for one agent (`kernel/src/browser/settings.ts`, mirrored). On needs a model and every limit. */
export interface BrowserSettings {
  readonly access: "off" | "public" | "sites";
  readonly sites?: readonly string[];
  readonly model?: "same" | "ask" | { readonly use: string };
  readonly limits?: { readonly pages: number; readonly tokens: number; readonly pause_seconds: number; readonly minutes: number };
}

/** D198: `GET /agents/:id/edit`. */
export interface AgentEditResponse {
  readonly id: string;
  /** What a save must send back: it stands for the settings file, the row and `role.md` as they were read. */
  readonly version: string;
  readonly values: AgentEditValues;
  /** `edited`: the owner's own text, so the wording changes there; `missing`: written again before the next message. Null for Wright. */
  readonly role: { readonly state: "written" | "edited" | "missing"; readonly file: string } | null;
  /** The projects it is the Manager of. */
  readonly manages: readonly { readonly path: string; readonly repo: string | null }[];
  /** D327: the choice at each token number; null when none was made. Absent from an older kernel. */
  readonly at_limit?: { readonly tokens_per_day: TokenLimitChoice | null; readonly browser_tokens: TokenLimitChoice | null };
}

/** D198: `POST /agents/:id/edit`. Only what changed; a null effort or limit clears it. `confirm` is the value of the refusal being answered. */
export interface AgentEditBody {
  readonly version: string;
  readonly changes: Readonly<Record<string, unknown>>;
  readonly confirm?: string;
}

export interface AgentEditSaved {
  readonly id: string;
  readonly fields: readonly string[];
  readonly changed: boolean;
}

/** D198: what a save would let the member do that it can't today, in the kernel's words (`409 confirm_required`). */
export interface AgentAccessGain {
  readonly field: "permission_mode" | "tools" | "bash" | "never" | "workspaces" | "browser" | "other_chats";
  readonly text: string;
}

/**
 * Item 07: the fields `POST /agents/wright/set` takes. `permission_mode` (and
 * `tool_policy`, and every other field) stays refused `reserved` for Wright.
 */
export type WrightSetField = "model" | "effort" | "limits.tokens_per_day" | "limits.sessions_at_once" | "limits.delegation_depth";

/**
 * Phase 6 item 08: the owner's GitHub grant, `POST /agents/:id/set` with field
 * `connectors` and the value as typed on the CLI (`github`, or `none` to
 * clear). Kept apart from `AgentSetField`, which the Team screen handles
 * field by field. Any other value is refused `400 invalid_input` with
 * `field: "connectors"`. Only the owner's route and verb set it: a session
 * cannot. Granting while GitHub is not connected is allowed and recorded.
 */
export interface AgentConnectorsSetBody {
  readonly field: "connectors";
  readonly value: string;
}

/** `POST /agents/:id/set`: both strings, the value as typed on the CLI (`none` clears effort or a limit). `id` `wright` takes only `WrightSetField` (item 07) and the connectors grant (item 08). */
export type AgentSetBody =
  | { readonly field: AgentSetField; readonly value: string }
  | { readonly field: WrightSetField; readonly value: string }
  | AgentConnectorsSetBody;

export interface AgentSetResponse {
  readonly agent: AgentRow | RosterEntry;
  readonly field: AgentSetField | "connectors";
  /** A scalar field's value, or for `connectors` the granted kinds (`["github"]`); `null` is unset (no grant). */
  readonly old: string | number | readonly string[] | null;
  readonly new: string | number | readonly string[] | null;
  readonly changed: boolean;
}

// ---- Item 02: GET /events and the feed (GET /events/stream) ----------------------

/** One `events` row, as the feed and `GET /events` send it. `payload` is the stored JSON, untrusted, never interpreted. */
export interface EventFrame {
  readonly type: "event";
  readonly id: number;
  readonly at: IsoTime;
  readonly kind: string;
  readonly session_id: number | null;
  readonly task_id: number | null;
  readonly payload: unknown;
}

/** A frame over 1 MiB: fetch the row through `GET /events?after=<id - 1>&limit=1`. */
export interface TruncatedEventFrame {
  readonly type: "event";
  readonly id: number;
  readonly kind: string;
  readonly truncated: true;
}

/** Every 15 s. */
export interface HeartbeatFrame {
  readonly type: "heartbeat";
  readonly latest_id: number;
}

/**
 * A piece of a reply an agent is writing now, for the message row `message_id`. `from` is how many characters of it came
 * before; 0 starts the text again. It has no event id, is never stored and is never replayed: the row's `reply_text` is
 * the reply. Untrusted text.
 */
export interface ReplyTextFrame {
  readonly type: "reply_text";
  readonly message_id: number;
  readonly agent: string;
  readonly from: number;
  readonly text: string;
  /** This block of text is finished. The session ends a moment later, or goes on after a tool call. */
  readonly whole: boolean;
}

/** The client's first (and only) frame: every event with id > `after` (0 for all), oldest first, then each new one. */
export interface SubscribeFrame {
  readonly type: "subscribe";
  readonly after: number;
}

/** What the kernel sends on the feed. */
export type FeedServerFrame = EventFrame | TruncatedEventFrame | HeartbeatFrame | ReplyTextFrame;

/** What the app sends on the feed. */
export type FeedClientFrame = SubscribeFrame;

/**
 * The feed's close codes (item 02): 1013 a fifth client (and the phase 5
 * foundation's stub, "not yet"); 1011 a client too slow to keep up (resume
 * from the last id); 1003 a malformed client frame.
 */
export const FEED_CLOSE_CODES = Object.freeze({ tryAgainLater: 1013, tooSlow: 1011, malformedFrame: 1003 } as const);

export interface EventsQuery {
  readonly after?: string;
  /** At most 500. */
  readonly limit?: string;
}

/** `GET /events/tail`: how many of the newest events. At most 1000. Absent means 1000. */
export interface EventsTailQuery {
  readonly limit?: string;
}

/** `GET /events`: the same frames as the feed, as JSON (at most 500). `GET /events/tail` returns the newest rows, oldest first. */
export interface EventsResponse {
  readonly events: readonly (EventFrame | TruncatedEventFrame)[];
}

// ---- Item 03: GET /sessions and GET /sessions/:id/output -----------------------------

/** The session output kinds. Mirrors `SESSION_OUTPUT_KINDS` in `kernel/src/console/output.ts` (pinned by `kernel/test/console-contract.test.ts`). */
export type SessionOutputKind = "assistant_text" | "tool_call" | "tool_decision" | "tool_result" | "result" | "system";

export interface SessionsQuery {
  readonly status?: string;
  readonly limit?: string;
}

export interface SessionSummary {
  readonly id: number;
  readonly agent: string | null;
  readonly status: SessionStatus;
  readonly model: string | null;
  readonly started: IsoTime | null;
  readonly ended: IsoTime | null;
  readonly tokens: number | null;
  /** The meter's ≈$ at API rates for the session's counted use (an estimate, never a limit). Absent from an older kernel. */
  readonly cost_usd?: number | null;
  readonly cwd: string | null;
  readonly playbook: number | null;
  /**
   * Phase 8 item 17: the session's title, derived at read time by the kernel
   * (kernel/src/brain/titles.ts; the owner's thread rename wins). One line,
   * untrusted text. Optional here until the app reads it; the kernel always sends it.
   */
  readonly title?: string;
}

export interface SessionsResponse {
  readonly sessions: readonly SessionSummary[];
}

/** One `session_output` row. Every string in `payload` is untrusted data: escape it wherever it is printed. */
export interface SessionOutputRow {
  readonly id: number;
  readonly session_id: number;
  readonly seq: number;
  readonly kind: SessionOutputKind;
  readonly payload: unknown;
  readonly created_at: IsoTime;
}

export interface SessionOutputQuery {
  readonly after?: string;
  readonly limit?: string;
}

export interface SessionOutputResponse {
  readonly rows: readonly SessionOutputRow[];
}

// ---- Item 04: POST /sessions/:id/stop and POST /sessions/:id/kill ----------------------

/** Both answer `200 {id, status, reason}`; refusals `400 invalid_id`, `404 not_found`, `409 not_running` (with the current `status`). */
export interface SessionControlResponse {
  readonly id: number;
  readonly status: SessionStatus;
  /**
   * The reason of the session's last `session_status` event, whatever it is: `owner_stop`, `owner_kill`,
   * `kill_incomplete` (a kill that could not confirm the group gone), or the session's own outcome when its stream
   * had already ended (for example `result_success`). `null` when that event carries no readable reason.
   */
  readonly reason: string | null;
}

// ---- Item 05: POST /pause and POST /unpause --------------------------------------------

export interface PauseResponse {
  readonly paused: boolean;
}

// ---- D51: the away setting: GET /away, PUT /away, POST /away/off, POST /away/keep ------
// Off by default (no setting stored). When on, the kernel posts one ask (a `kernel:away`
// notification) after `after_days` days without an owner act, then engages Pause all
// (`pause_origin: "away"`) `wait_hours` hours after the ask unless the owner acts first.
// Only Unpause or Resume releases it. Owner routes; a kernel-started session's request is
// refused `403 session_refused`.

/** Who began the current pause (`StatusBody.pause_origin`). */
export type PauseOrigin = "owner" | "away";

/** The owner's setting, and `PUT /away`'s body (exactly these two keys): whole numbers, at least 1. */
export interface AwaySetting {
  /** Ask after this many days without an owner act (1 to 3650). */
  readonly after_days: number;
  /** Pause this many hours after the ask (1 to 8760). */
  readonly wait_hours: number;
}

/** The current away period's ask: when it was posted, and when Pause all lands without an owner act. */
export interface AwayAsk {
  readonly asked_at: IsoTime;
  readonly pause_at: IsoTime;
}

/** The setting with its live state (`StatusBody.away`, and `AwayResponse.away` while on). */
export interface AwayState extends AwaySetting {
  /** When the owner was last seen (an app action, an approval decision, a chat message, a pause, unpause or resume), or `null` before the kernel recorded it. */
  readonly seen_at: IsoTime | null;
  /** The pending ask (posted, its pause not landed): show its `pause_at` and Keep running. `null` otherwise. */
  readonly pending_ask: AwayAsk | null;
}

/**
 * Every away route's success body: the state, or `away: null` when the setting is off. `PUT /away` answers
 * `400 invalid_input` (with a `message`) for anything but two whole numbers of at least 1, storing nothing;
 * `POST /away/keep` answers `409 away_off` while off. Keep running never releases a pause.
 */
export interface AwayResponse {
  readonly away: AwayState | null;
}

// ---- Item 06: GET /threads/:agent ---------------------------------------------------------

export interface ThreadsQuery {
  /** The opaque cursor from `next_before`. */
  readonly before?: string;
  /** Default 50, at most 200. */
  readonly limit?: string;
}

/**
 * Phase 8 item 17: what a thread's message item adds to its BrainMessage.
 * Optional here until the app reads them; the kernel always sends them.
 */
export interface ThreadMessageFields {
  /** The message's thread: its first message's id. */
  readonly thread_id?: number;
  /** How its session continued the thread; null for a first message, or before a session starts. */
  readonly continuation?: "resumed" | "replayed" | null;
  /** The message it answers or sends again; null for a thread's first (D322). */
  readonly continues?: number | null;
  /** The title its session carries; null when it had no session. */
  readonly session_title?: string | null;
  /** D216: what the owner had open when they sent it; null for any other message. */
  readonly place?: AskPlace | null;
  /** D216: the owner said it out loud. The one field sent only when it is so. */
  readonly spoken?: true;
  /** D322: a button of a thread wrote the words (a summary request, Start fresh), not the owner. Sent only when it is so. */
  readonly written_by_studio?: true;
  /** D273: what passed between two agents; absent for a message no agent sent, and from an older kernel. */
  readonly between?: BetweenAgents;
}

/** D273: one chat, as a line in another names it. The title is untrusted text. */
export interface ChatName {
  readonly agent: string;
  readonly thread: number;
  readonly title: string;
}

/** D273: mirrors `BetweenAgents` in `kernel/src/console/threads.ts`. */
export interface BetweenAgents {
  /** The chat it was asked in; null for an answer, and when it was not asked in a chat. */
  readonly asked_in: ChatName | null;
  /** The chat that existed already and that it was asked in; null for one that started a new chat, and for an answer. */
  readonly into: ChatName | null;
  /** An answer: whether the other agent finished what it was asked. Null for a request. */
  readonly finished: boolean | null;
}

/** Phase 8 item 17: one thread's figures, in tokens only (D24). */
export interface ThreadFigures {
  /** The thread id: its first message's. */
  readonly id: number;
  readonly agent: string;
  /** The owner's rename when set, else the derived title. One line, untrusted text. */
  readonly title: string;
  /** Whether title is the owner's rename. */
  readonly renamed: boolean;
  /** How many messages the thread holds. */
  readonly messages: number;
  /** Input + cache-read + cache-write tokens of the session of its newest replied message: its context size, deliberately NOT D26's counted tokens (those add output and drop cache reads for limits; output is not context, cache reads are); null when none has a reading. */
  readonly latest_reply_tokens: number | null;
  /** The summary file's size in tokens, an ESTIMATE (characters / 4); null when the thread has no summary file. */
  readonly summary_estimated_tokens: number | null;
  /** The thread this one was summarized into, null while it was not. Optional: a kernel before D312 sends none. */
  readonly summarized_into?: number | null;
}

export type ThreadItem =
  | ({ readonly type: "message" } & BrainMessage & ThreadMessageFields)
  | {
      readonly type: "event";
      readonly id: number;
      readonly at: IsoTime;
      readonly kind: string;
      /** A one-line kernel-written sentence; stored names inside it are escaped. */
      readonly summary: string;
      readonly ref: unknown;
    };

export interface ThreadResponse {
  readonly items: readonly ThreadItem[];
  /** `null` once the oldest item is in this page. */
  readonly next_before: string | null;
  readonly pending_approvals: readonly Approval[];
  /**
   * Phase 8 item 17: the agent's `thread_summarize_hint_tokens` setting (the
   * owner's, in `config/agents/<id>.json`), the thread size in tokens past
   * which the app highlights Summarize; `null` when unset. Optional here until
   * the app reads it; the kernel always sends it.
   */
  readonly thread_summarize_hint_tokens?: number | null;
  /** Phase 8 item 17: the figures of each thread a message item of the page is in, by thread id. Optional here until the app reads it; the kernel always sends it. */
  readonly threads?: readonly ThreadFigures[];
}

// ---- Phase 6 item 03: GET /connectors, POST /connectors/github/token, POST /connectors/github/disconnect, GET /connectors/github/repos ----

/** The connector kinds: `CONNECTOR_KINDS` in `kernel/src/integrations/types.ts` (GitHub since phase 6; `jira` and `clickup` are the phase 8 MCP connectors, D38, `slack` the phase 9 one, D75/D76, `gmail` D212's, and `google_calendar` D265's, each with an owner-only per-tool grant in an agent's settings). */
export type ConnectorKind = "github" | "jira" | "clickup" | "slack" | "gmail" | "google_calendar";

/** A connector's status, as the kernel sets it (item 03): a token is checked, refused, removed, close to its expiry or past it. */
export type ConnectorStatus = "connected" | "rejected" | "disconnected" | "expiring" | "expired" | "needs_permissions";

/**
 * Who vouched for a connector's permissions: `reported` (GitHub listed them) or
 * `declared` (GitHub reports none for a fine-grained token, and the owner said
 * every permission is Read). Mirrors `CONNECTOR_PERMISSIONS_SOURCES` in
 * `kernel/src/integrations/types.ts`. A declared token is the owner's word, never GitHub-verified.
 */
export type ConnectorPermissionsSource = "reported" | "declared";

/**
 * How a connector is connected: a pasted `token`, or a GitHub `app` (D36). Mirrors
 * `CONNECTOR_METHODS` in `kernel/src/integrations/types.ts`. For `app`,
 * `permissions_source` is always `reported` and `expires_at` is always null: the
 * installation token is minted when needed and renews itself.
 */
export type ConnectorMethod = "token" | "app";

/**
 * A `connectors` row, as the routes show it. It never carries the token, which
 * lives only in the Keychain item `loomwright-studio-github`; no route returns
 * it. `account_login`, the permission names and the repo names come from
 * GitHub: untrusted, render them as text.
 */
export interface Connector {
  readonly id: number;
  readonly kind: ConnectorKind;
  readonly status: ConnectorStatus;
  readonly account_login: string | null;
  /** The token's permissions as GitHub reports them, name to access level (`{ "pull_requests": "read" }`). */
  readonly permissions: Readonly<Record<string, string>> | null;
  /** Who vouched for the permissions; `null` on a row from before the field existed (never backfilled). */
  readonly permissions_source: ConnectorPermissionsSource | null;
  /** When the owner declared the token read-only; set only when `permissions_source` is `declared`. */
  readonly permissions_declared_at: IsoTime | null;
  /** How the connector is connected; absent on a row from before the App connect, which reads `token`. */
  readonly method?: ConnectorMethod;
  /** The GitHub App's slug, for `method: "app"`; `null` or absent otherwise. */
  readonly app_slug?: string | null;
  /** The App installation's id, for `method: "app"`; `null` or absent otherwise. */
  readonly installation_id?: number | null;
  /** D176: the GitHub App a Disconnect left on GitHub, until an install lands; `null` or absent when none is known. */
  readonly previous_app_slug?: string | null;
  /** D176: whether that App can be reconnected (the kernel kept its id); `false` or absent means link it for deletion only. */
  readonly previous_app_reconnectable?: boolean;
  /** D177: whether the App is public, as GitHub last answered; `null` or absent when not known. */
  readonly app_public?: boolean | null;
  /** The repos the token reaches, as `owner/name`, from the last check. */
  readonly reachable_repos: readonly string[] | null;
  readonly expires_at: IsoTime | null;
  readonly verified_at: IsoTime | null;
  readonly created_at: IsoTime;
  readonly updated_at: IsoTime;
}

/** `GET /connectors`: every connector row, none when nothing is connected. */
export interface ConnectorsResponse {
  readonly connectors: readonly Connector[];
  /**
   * The MCP connectors (phase 8 item 06): one per `mcp_connections` row, with no token field.
   * Optional so a response from before item 06, and the fixtures that build `{ connectors }`
   * alone, still typecheck; the kernel always sends it (`[]` when none).
   */
  readonly mcp_connections?: readonly McpConnection[];
  /** D226: the accounts the owner disconnected, so an old link can say which one is gone. Absent from an older kernel. */
  readonly mcp_former?: readonly McpFormerAccount[];
}

/** An account that was connected and isn't any more. Its number is never given to another account. A `yahoo` one is listed until the owner says its password is deleted at Yahoo (D320). */
export interface McpFormerAccount {
  readonly id: number;
  readonly kind: ConnectionKind;
  /** Untrusted text. */
  readonly account_address: string;
}

/**
 * `POST /connectors/github/token`: the token the owner pasted, sent by the main
 * process straight to the kernel and never logged. The kernel checks it against
 * GitHub, refuses a token with any write permission (naming the permission to
 * drop), and writes the Keychain item.
 */
export interface ConnectorTokenBody {
  readonly token: string;
  /**
   * The owner's declaration that this is a fine-grained token and every permission
   * they gave it is Read. Only `true` declares; the kernel answers 400 `invalid_body` for a non-boolean.
   * A token whose permissions GitHub does not report is refused `token_permissions_unknown` without it.
   */
  readonly declared_read_only?: boolean;
}

/** `POST /connectors/github/token` and `POST /connectors/github/disconnect` answer the row after the change, never the token. */
export interface ConnectorChangeResponse {
  readonly connector: Connector;
  /** D205, a disconnect only: the agents whose grant of this kind was removed, and those whose settings file could not be changed. */
  readonly grants?: { readonly cleared: readonly string[]; readonly not_cleared: readonly string[] };
  /** D218, a disconnect of a service Studio asks to end the sign-in (Gmail, Google Calendar): whether it did. Absent for the others. */
  readonly service_told?: boolean;
  /** D265, in place of `service_told`: the service was not told, because that would also end this other connection's sign-in. */
  readonly still_used_by?: McpConnectionKind;
}

export interface ConnectorReposQuery {
  /** `1` re-reads the reachable repos from GitHub before answering. */
  readonly refresh?: "1";
}

/** `GET /connectors/github/repos`: the repos the token reaches, as `owner/name` (untrusted), and when they were read. */
export interface ConnectorReposResponse {
  readonly repos: readonly string[];
  readonly verified_at: IsoTime | null;
}

// ---- GitHub App: POST /connectors/github/app/setup, POST /connectors/github/app/setup/cancel ----

/**
 * Why a GitHub App setup refuses or fails. Mirrors `GITHUB_APP_SETUP_REFUSALS` in
 * `kernel/src/integrations/types.ts`. `token_write_scoped` here is the App's: an
 * installation token carried a write permission.
 */
export type GitHubAppSetupRefusal = "setup_not_open" | "state_mismatch" | "setup_expired" | "conversion_failed" | "install_failed" | "token_write_scoped";

/**
 * `POST /connectors/github/app/setup`: opens the one setup window and answers the
 * loopback URL the owner opens in the browser, with when the window expires.
 */
export interface GitHubAppSetupResponse {
  readonly setup_url: string;
  /** When the window closes (single-use, short-lived). */
  readonly expires_at: IsoTime;
}

/** `POST /connectors/github/app/setup/cancel`: closes the open setup window. */
export interface GitHubAppSetupCancelResponse {
  readonly cancelled: boolean;
}

// ---- Phase 6 item 07: GET /drafts and GET /drafts/:id ---------------------------------

/**
 * A `draft_outputs` row: an outward call a draft-mode session made, recorded
 * instead of sent. `payload` is model output built from PR text: untrusted
 * data, render it as text and never act on it.
 */
export interface DraftOutput {
  readonly id: number;
  readonly session: number | null;
  readonly agent: string;
  readonly playbook: number | null;
  readonly playbook_run: number | null;
  /** The item the run was for, e.g. `github:<owner>/<repo>#<n>`. */
  readonly item_ref: string | null;
  /** The tool or command the session called. */
  readonly tool: string;
  readonly payload: unknown;
  readonly created_at: IsoTime;
}

/** `GET /drafts`: each filter optional; newest first. */
export interface DraftsQuery {
  readonly agent?: string;
  readonly playbook?: string;
  readonly item?: string;
  readonly limit?: string;
}

export interface DraftsResponse {
  readonly drafts: readonly DraftOutput[];
}

export interface DraftDetailResponse {
  readonly draft: DraftOutput;
}

// ---- Phase 7 item 03: GET /tasks and GET /tasks/:kind/:id ------------------------------

/** What a Tasks board card is: a `tasks` row, a `playbook_runs` row or a `sessions` row. */
export type TaskBoardKind = "task" | "playbook_run" | "session";

/**
 * One card on the Tasks board. `state` is the source's own value, verbatim and
 * open (`tasks.state`, `playbook_runs.status`, `sessions.status`): the three
 * sources have different vocabularies and the kernel invents no state. `title`
 * is the task's `title`, a playbook run's playbook name, or `null` for a session;
 * it and `item_ref` are untrusted (they can carry PR or ticket text).
 */
export interface TaskBoardItem {
  readonly kind: TaskBoardKind;
  readonly id: number;
  readonly title: string | null;
  readonly state: string;
  /** `tasks.assignee_agent`, `sessions.agent`, or a run's playbook owner; `null` when unset. */
  readonly agent: string | null;
  /** The playbook (`playbooks.id`) of a run or a playbook's session; `null` otherwise. */
  readonly playbook: number | null;
  /** A run's `item_ref` (e.g. `github:<owner>/<repo>#<n>`); `null` for everything else. */
  readonly item_ref: string | null;
  /** The session: a task's `owner_session_id`, a run's `session_id`; `null` for a session card and when none. */
  readonly session: number | null;
  /** Counted tokens (D26) when the kernel recorded them (a run's `tokens`, a session's total); `null` otherwise. */
  readonly tokens: number | null;
  readonly started: IsoTime | null;
  readonly ended: IsoTime | null;
  /** When the row last changed; the board orders newest first by it. */
  readonly updated: IsoTime;
  /**
   * The agent of the session named by the task's first `task_created` event (`events.session_id` joined to `sessions.agent`);
   * `null` for a run, a session, or when it is not recorded (no such event, no session on it, or the session row is gone).
   */
  readonly creator_agent: string | null;
  /** The `session_id` of the task's first `task_created` event; `null` for a run, a session, or when not recorded. */
  readonly creator_session: number | null;
  /**
   * The ticket's pull request (phase 8 item 10): for a task whose `links` name a PR the tracker follows, the `pr_tracks` row
   * as the kernel wrote it; `null` for every other card, and for a task whose links name an untracked PR.
   */
  readonly ticket_pr: TaskTicketPr | null;
  /**
   * For a `failed:auth` session card: the first session that started after it ended and ended `completed`, which proves the
   * auth then in use worked again. `null` while there is none, and for every other card. The card's `state` stays `failed:auth`.
   */
  readonly auth_recovered_by: number | null;
  /**
   * D128: for an `abandoned` session card, why it was settled, from its newest `session_status` event to `abandoned`.
   * `null` for every other card, and for an abandoned session with no such event.
   */
  readonly settled: TaskSessionSettled | null;
}

/**
 * Why an abandoned session was settled. `reason`: `run_finished` (the kernel: its Loomwright run is over),
 * `dismissed_by_owner` (the owner's Dismiss of an interrupted session), `abandoned_by_owner` (an unverifiable orphan
 * released), or a word a newer kernel writes. `by`: `kernel` or `owner`. For `run_finished`, `run_id` names the run and
 * `run` says how the kernel knew it was over: `done`, `retired` or `no_run`. Untrusted text: shown through `printable`.
 */
export interface TaskSessionSettled {
  readonly reason: string | null;
  readonly by: string | null;
  readonly run_id: string | null;
  readonly run: string | null;
}

/** One state's cards: the board groups by the source's `state`, in the page's order. */
export interface TaskBoardGroup {
  readonly state: string;
  readonly items: readonly TaskBoardItem[];
}

export interface TasksQuery {
  /** The opaque cursor from `next_before`. */
  readonly before?: string;
  /** Default 50, at most 200. */
  readonly limit?: string;
  /**
   * A time as `Date#toISOString` writes it. When given, a skipped run (`skipped_duplicate`, `skipped_not_enabled`) is not a
   * card and does not count toward `limit`; `skipped` counts those since this time instead. The rows stay in the store.
   */
  readonly skipped_since?: string;
}

/** The skipped runs `GET /tasks` counted instead of carding (`TasksQuery.skipped_since`). */
export interface TaskBoardSkipped {
  readonly since: IsoTime;
  readonly count: number;
  /** Per run status that has any. */
  readonly by_status: Readonly<Record<string, number>>;
}

export interface TasksResponse {
  readonly groups: readonly TaskBoardGroup[];
  /** `null` once the oldest card is in this page. */
  readonly next_before: string | null;
  /** `null` when the query gave no `skipped_since`. */
  readonly skipped: TaskBoardSkipped | null;
}

/** `GET /tasks/:kind/:id`: the card, and everything that names it. Every string in an event `payload` is untrusted. */
export interface TaskHistoryResponse {
  readonly item: TaskBoardItem;
  /** The item's events (its task or session), oldest first. */
  readonly events: readonly EventFrame[];
  /** The playbook runs for it: a playbook run's own row, a task's or session's runs; empty for none. */
  readonly runs: readonly PlaybookRun[];
  readonly sessions: readonly SessionSummary[];
  /** The approvals that name it (its session or playbook), pending first. */
  readonly approvals: readonly Approval[];
}

// ---- Phase 7 item 04: GET /playbooks/:id/runs and GET /playbooks/:id/versions ----------

/** A `playbook_runs` row. `item_ref` and `item_revision` come from the source item (a PR): untrusted. */
export interface PlaybookRun {
  readonly id: number;
  /** The playbook's id. */
  readonly playbook: number;
  /** The playbook version the run used. */
  readonly version: number;
  /** The kernel's run kind (`dry_run`, `fire` or `run_now`), kept open. */
  readonly kind: string;
  /** The run's own status (`running` until it ends), kept open: render an unknown one as text. */
  readonly status: string;
  readonly item_ref: string | null;
  /** The source item's revision (e.g. a head SHA); `null` for a run that is not an item's. */
  readonly item_revision: string | null;
  /** Counted tokens (D26); `null` until the run ends. */
  readonly tokens: number | null;
  readonly session: number | null;
  readonly started: IsoTime;
  readonly ended: IsoTime | null;
  /**
   * Only on a `deferred` run (phase 8 item 28d): the reason its session gave `kernel_run_defer`. Stored text from an
   * agent: data, shown as text, never interpreted. Absent on every other run (and from a kernel older than 28d).
   */
  readonly deferred_reason?: string;
  /** D313, on a run that failed, parked or waits to start: why, in the kernel's plain words (an unknown reason as stored: data). */
  readonly why?: string;
  /**
   * D313, beside `why`: when it is tried again, `at` null for never by itself. `try` is this same run, `check` the next
   * poll (its item, if it still matches), `schedule` the playbook's next run. Absent when a later run took its place.
   */
  readonly again?: { readonly at: IsoTime | null; readonly how: "try" | "check" | "schedule" | null };
}

export interface PlaybookRunsQuery {
  /** The opaque cursor from `next_before`. */
  readonly before?: string;
  /** Default 50, at most 200. */
  readonly limit?: string;
}

/** `GET /playbooks/:id/runs`: newest first. */
export interface PlaybookRunsResponse {
  readonly runs: readonly PlaybookRun[];
  readonly next_before: string | null;
}

/** A `playbook_versions` row. */
export interface PlaybookVersion {
  readonly playbook: number;
  readonly version: number;
  /**
   * The playbook row as it was at that version (`snapshot_json`). Partial: a
   * snapshot taken before a column existed lacks it (for example `mode`), and a
   * missing value reads as unknown, never as a default. `name` and `intent` are untrusted.
   */
  readonly snapshot: Readonly<Partial<Playbook>>;
  readonly created_at: IsoTime;
}

/** `GET /playbooks/:id/versions`: newest first. */
export interface PlaybookVersionsResponse {
  readonly versions: readonly PlaybookVersion[];
}

// ---- Phase 7 item 05: GET /schedule and GET /triggers/:id/fires -------------------------

/** What a schedule entry is: an enabled trigger's next fire, or a pending wake-up. */
export type ScheduleEntryKind = "trigger" | "wakeup";

/** One upcoming fire. `text` is untrusted: a trigger's `text`, or a wake-up's `reason`. */
export interface ScheduleEntry {
  readonly kind: ScheduleEntryKind;
  /** The trigger's id, or the wake-up's id. */
  readonly id: number;
  /** When it is next due: a trigger's `next_fire_at`, a wake-up's `due_at`. */
  readonly at: IsoTime;
  /** A trigger's `owning_agent`; `null` for a wake-up. */
  readonly agent: string | null;
  /** A trigger's playbook (its slug); `null` otherwise. */
  readonly playbook: string | null;
  /** A trigger's `action`; `null` for a wake-up. */
  readonly action: string | null;
  readonly text: string;
  /** A wake-up's task (`wakeups.task_id`); `null` otherwise. */
  readonly task_id: number | null;
}

export interface ScheduleQuery {
  /** Default 50, at most 200. */
  readonly limit?: string;
}

/** `GET /schedule`: the next fires of every enabled trigger and every pending wake-up, soonest first, bounded by `limit`. */
export interface ScheduleResponse {
  readonly entries: readonly ScheduleEntry[];
}

/**
 * One `trigger_fired` or `trigger_missed` event for a trigger. A missed fire
 * carries its `reason` (a kernel code such as `already_done`, `missed_paused` or
 * `playbook_not_enabled`); a fired one has none.
 */
export interface TriggerFire {
  /** The event's id. */
  readonly id: number;
  readonly kind: "trigger_fired" | "trigger_missed";
  /** When the kernel recorded it. */
  readonly at: IsoTime;
  /** The instant it was due, when the event records one. */
  readonly scheduled_at: IsoTime | null;
  readonly reason: string | null;
  readonly session_id: number | null;
}

export interface TriggerFiresQuery {
  /** The opaque cursor from `next_before`. */
  readonly before?: string;
  /** Default 50, at most 200. */
  readonly limit?: string;
}

/** `GET /triggers/:id/fires`: newest first. */
export interface TriggerFiresResponse {
  readonly fires: readonly TriggerFire[];
  readonly next_before: string | null;
}

// ---- Phase 7 item 06: GET /memory, GET /memory/file, PUT /memory/file --------------------

/** One markdown file under `<dataDir>/memory/`. `path` is relative to `memory/` (`wright/role.md`), shown to the owner (invariant 8). */
export interface MemoryFileEntry {
  /**
   * `<folder>/<file>.md`, or `<agent>/skills/<file>.md` for one of an agent's skill files (D52), listed in that
   * agent's `files` after its own files. Never `shared/skills/…`.
   */
  readonly path: string;
  /** Bytes. */
  readonly size: number;
  readonly modified: IsoTime;
  /**
   * Only on `wright/role.md`, and only when true (wa-b): the file is not the current role template but still carries
   * a heading of the old manual, so it is a copy the owner edited, which the kernel never replaces. The Studio guide
   * now comes from the kernel, so those sections can go. Absent on every other entry.
   */
  readonly old_manual?: true;
}

/** One agent's files (Wright's or a crew member's: `memory/<agent>/`). */
export interface MemoryAgentFiles {
  readonly agent: string;
  readonly files: readonly MemoryFileEntry[];
}

/**
 * `GET /memory`: each agent's files, then the shared files (`memory/shared/`).
 * An archived crew member's folder is left out unless `archived` is `1` (hk-1). The files stay on disk.
 */
export interface MemoryTreeQuery {
  /** Include archived crew members' folders. Absent, they are left out. */
  readonly archived?: "1";
}

export interface MemoryTreeResponse {
  readonly agents: readonly MemoryAgentFiles[];
  readonly shared: readonly MemoryFileEntry[];
}

export interface MemoryFileQuery {
  /** Relative to `memory/`. */
  readonly path: string;
}

/** `GET /memory/file`. `content` is a file an agent may have written: untrusted, render it as text. */
export interface MemoryFileResponse {
  readonly path: string;
  readonly content: string;
  /** A hash of `content`, opaque to the app: send it back as `base_hash` on a write. */
  readonly content_hash: string;
}

/** `PUT /memory/file`: the whole new text, and the hash of the text the owner read. */
export interface MemoryWriteBody {
  readonly path: string;
  readonly content: string;
  readonly base_hash: string;
}

/** `200`: the file is written atomically and one `memory_updated` event is recorded. */
export interface MemoryWriteResponse {
  readonly path: string;
  /** The hash of the text now on disk: the next write's `base_hash`. */
  readonly content_hash: string;
  readonly size: number;
  readonly modified: IsoTime;
}

/**
 * Why `PUT /memory/file` refuses (the `error` code; nothing is written). `changed_since_read`
 * is `409` and answers a `MemoryConflictError`; the others are `400` or `404`.
 */
export type MemoryWriteRefusal =
  | "invalid_body"
  | "invalid_path"
  | "path_outside_memory"
  | "path_protected"
  | "not_markdown"
  | "too_large"
  | "not_found"
  | "changed_since_read";

/** `409`: the file changed after the owner read it. Nothing was overwritten; both versions are on the screen. */
export interface MemoryConflictError extends ApiError {
  readonly error: "changed_since_read";
  /** The text on disk now: untrusted. */
  readonly current_content: string;
  readonly current_hash: string;
}

// ---- D52: DELETE /memory/file (an agent's skill file only) ----------------------------------

/**
 * `DELETE /memory/file`: the owner's delete of one skill file, `<agent>/skills/<file>.md` only (every other
 * memory file, and `shared/skills/…`, is refused `invalid_path`), with the hash of the text the owner read.
 * Refused with a `MemoryWriteRefusal` (a link at the typed path or a folder above it is `path_protected`;
 * `changed_since_read` is the `409` `MemoryConflictError`); every refusal deletes nothing.
 */
export interface MemoryDeleteBody {
  readonly path: string;
  readonly base_hash: string;
}

/**
 * `200`: the file's bytes were copied to `backup` beside it (mode 0600), one `memory_updated` event records
 * `deleted: true` and `backup`, and the file is gone. `backup` is relative to `memory/`
 * (`wright/skills/x.bak-<UTC stamp>-<hex>.md`): the owner restores a wrong delete from it.
 */
export interface MemoryDeleteResponse {
  readonly path: string;
  readonly deleted: true;
  readonly backup: string;
}

// ---- D322: take back a message, cancel a wake-up, delete a trigger, restore a skill ----------------------------------

/** `200`: the message will not be answered. Its words, the message it answered and what it pointed at go back to the box. */
export interface MessageTakeBackResponse {
  readonly message_id: number;
  readonly text: string;
  readonly continues: number | null;
  /** Each with the agent of its thread. */
  readonly references: readonly (AskReference & { readonly agent: string })[];
}

/** `200`: Loomwright marked the item done. `problem`: marked in the checkout but not published, with why; the same press publishes it again. */
export interface RequirementMarkDoneResponse {
  readonly path: string;
  readonly problem: string | null;
}

/** `path` is the kept copy (`MemoryDeleteResponse.backup`); `replace_hash` the hash of the newer file the owner agreed to replace. */
export interface MemoryRestoreBody {
  readonly path: string;
  readonly replace_hash?: string;
}

/** `200`: the skill is back at `path`; the copy stays, and `backup` is the copy of a file it replaced. */
export interface MemoryRestoreResponse {
  readonly path: string;
  readonly restored: true;
  readonly backup?: string;
}

/** `409`: a file of that name exists now. Nothing was restored. */
export interface MemoryNewerFileError extends ApiError {
  readonly error: "newer_file";
  readonly path: string;
  readonly current_hash: string;
}

// ---- Phase 7 item 07: GET /budget/usage and GET /audit -----------------------------------

export interface BudgetUsageQuery {
  /** How many days back, today included. */
  readonly days?: string;
}

/**
 * One `budget` day for an agent and a playbook. Tokens are counted per D26
 * (input + output + cache writes); cache reads are shown and never counted.
 * `cost_estimate_usd` is "≈ at API rates" (D24): an estimate from the recorded
 * `cost_usd`, never a charge on the subscription build; `null` when none was recorded.
 */
export interface BudgetUsageRow {
  /** `YYYY-MM-DD`. */
  readonly day: string;
  readonly agent: string | null;
  /** A playbook's slug, or `null` outside a playbook. */
  readonly playbook: string | null;
  readonly counted_tokens: number;
  /** Shown, not counted. */
  readonly cache_read_tokens: number;
  readonly cost_estimate_usd: number | null;
}

/** One limit against today's use: an agent's or a playbook's tokens per day, and an agent's sessions at once. A limit the owner never set is `null`. */
export interface BudgetLimitUsage {
  readonly scope: "agent" | "playbook";
  /** The agent's id, or the playbook's slug. */
  readonly id: string;
  readonly tokens_today: number;
  readonly tokens_per_day: number | null;
  readonly sessions_running: number;
  /** `null` for a playbook (it has no sessions-at-once limit) and for an unset one. */
  readonly sessions_at_once: number | null;
  /** D327: it is past its number and new work starts all the same. Absent otherwise. */
  readonly goes_on?: true;
  /** D327: `GET /budget/limits` has a message about it, with what the owner can do. Absent otherwise. */
  readonly has_message?: true;
}

/** The per-account cap state with its reset times, as `GET /status` shows it. */
export type BudgetCapState = StatusBody["cap_state"];

/**
 * One account's cap state as `GET /budget/usage` answers it: `GET /status`'s shape
 * (`BudgetCapState`), with each window also carrying `updated_at`. Optional, so an
 * older kernel's answer still type-checks (and reads as having no last-read time).
 */
export type BudgetUsageCapState = readonly (Omit<BudgetCapState[number], "limits"> & {
  readonly limits: readonly (BudgetCapState[number]["limits"][number] & {
    /** When the kernel last recorded this window (`cap_state.updated_at`): its status is what was last read then. */
    readonly updated_at?: IsoTime;
  })[];
  /**
   * D143: whether this kernel's sessions or Loomwright's runs use this account now. `false`: an old account whose
   * readings the screen folds away; `null` or absent (an older kernel): unknown, shown as in use.
   */
  readonly in_use?: boolean | null;
  /** D143: every window the account's newest event named (`unifiedWindows`), with when that event was recorded. */
  readonly windows?: { readonly read_at: IsoTime; readonly list: readonly BudgetCapWindowReading[] } | null;
})[];

/** D143: one window an event's `unifiedWindows` named: its used fraction (0 to 1), reset and status, each null when not sent. */
export interface BudgetCapWindowReading {
  readonly rate_limit_type: string;
  readonly utilization: number | null;
  readonly resets_at: IsoTime | null;
  readonly status: string | null;
}

/**
 * D160: why a session started. `unknown` is a session from before the kernel recorded it (or a budget row with no
 * session); the kernel never backfills one. `lane_builds` (D189) is not a start reason: it is the use of a parallel
 * run's lanes, which their coordinator records, so it is work and never counts as the coordinator's.
 */
export type BudgetStartReason = "owner_chat" | "playbook_trigger" | "run_work" | "lane_builds" | "coordinator_wake" | "manager_check" | "message" | "owner_help" | "owner_ask" | "other" | "unknown";

/** D160: one start reason's use over a window. `cost_estimate_usd` is an "≈ at API rates" estimate only (D24). */
export interface BudgetStartReasonRow {
  /** A `BudgetStartReason`; a later kernel's kind reads as text. */
  readonly reason: string;
  /** The kernel's coordination (wakes, Manager checks, messages), not work the owner asked for. */
  readonly overhead: boolean;
  /** Sessions with use of their own; for `lane_builds`, the lanes' own Claude sessions, never the coordinators'. */
  readonly sessions: number;
  readonly counted_tokens: number;
  readonly cache_read_tokens: number;
  readonly cost_estimate_usd: number | null;
}

/** D160: a window's rows, in the kernel's order, then its overhead and total counted tokens. */
export interface BudgetStartReasonWindow {
  readonly first_day: string;
  readonly last_day: string;
  readonly rows: readonly BudgetStartReasonRow[];
  readonly overhead_tokens: number;
  readonly counted_tokens: number;
}

export interface BudgetUsageResponse {
  readonly rows: readonly BudgetUsageRow[];
  readonly limits: readonly BudgetLimitUsage[];
  readonly cap_state: BudgetUsageCapState;
  /** D160: where the tokens went, today and the 7 local days to today. Optional: an older kernel sends none. */
  readonly start_reasons?: { readonly today: BudgetStartReasonWindow; readonly week: BudgetStartReasonWindow };
  /** D161: the open unusual-use alerts, for the Dock's badge. Absent from a kernel older than D161. */
  readonly alerts?: BudgetAlertSummary;
  /** D327: how many messages about token limits are open, for the Dock's badge. */
  readonly limit_messages?: number;
}

/** D327: what happens when a token limit is reached: tell the owner and go on, or finish this one and wait. */
export type TokenLimitChoice = "tell" | "wait";

/** D327: one token limit. `browser` is one member's number for one web task; `key` is the agent's id or the playbook's. */
export interface TokenLimitRef {
  readonly scope: "agent" | "playbook" | "browser";
  readonly key: string;
}

export interface TokenLimit extends TokenLimitRef {
  readonly name: string;
  readonly number: number | null;
  /** Null with no number. */
  readonly choice: TokenLimitChoice | null;
  /** Where it stops and asks: five times the number, under `tell` only. */
  readonly stop_at: number | null;
  /** Uses Studio has learned from, of those it needs before it suggests a number. */
  readonly learned: number;
  readonly learns_from: number;
}

/** D327: a number was reached. */
export interface TokenLimitNotice extends TokenLimitRef {
  readonly id: number;
  readonly name: string;
  readonly at: IsoTime;
  readonly today: boolean;
  readonly limit: number;
  readonly used: number;
  readonly choice: TokenLimitChoice;
  /**
   * What is so now. `asks`: held at five times the number, with a card in Approvals. `stopped`: the owner ended that.
   * `waits`: at its number, and the next one waits. `unreported`: a web task that ended with no report.
   */
  readonly state: "asks" | "stopped" | "waits" | "working" | "over" | "unreported";
  /** Whether it starts by itself again; false for a playbook that is off. */
  readonly on: boolean;
}

/** D327: a better number, counted by the kernel from the recorded uses. */
export interface TokenLimitSuggestion extends TokenLimitRef {
  readonly kind: "first" | "raise" | "lower";
  readonly name: string;
  readonly number: number | null;
  readonly suggested: number;
  readonly per: "each" | "day";
  readonly count: number;
  /** Null where Studio can't tell whether it went well. */
  readonly well: number | null;
  readonly usual: number;
  readonly most: number;
}

export interface TokenLimitsResponse {
  readonly limits: readonly TokenLimit[];
  readonly notices: readonly TokenLimitNotice[];
  readonly suggestion: TokenLimitSuggestion | null;
}

/** D161: the Dock's summary of the open alerts: how many, how many name a running session, and the newest. */
export interface BudgetAlertSummary {
  readonly open: number;
  readonly burning: number;
  readonly newest: { readonly id: number; readonly rule: string; readonly title: string; readonly opened_at: string } | null;
}

/** D161: the owner's unusual-use rules. */
export type UsageRule = "heavy_session" | "repeat_wake" | "overhead_share" | "idle_burn" | "rate_spike";

/** D161: the owner's checks, as `config/usage-checks.json` holds them. A rule left out does not run. */
export interface UsageChecks {
  readonly every_minutes: number;
  readonly heavy_session?: { readonly p90_multiple?: number; readonly max_tokens?: number };
  readonly repeat_wake?: { readonly times: number; readonly within_minutes: number };
  readonly overhead_share?: { readonly percent: number; readonly min_tokens: number };
  readonly idle_burn?: { readonly tokens: number };
  readonly rate_spike?: { readonly multiple: number; readonly min_tokens_per_hour: number };
  readonly muted?: readonly UsageRule[];
}

/** D161: what an alert rests on, as the kernel recorded it. */
export interface UsageAlertEvidence {
  readonly sessions: readonly number[];
  readonly tokens: number;
  readonly cost_usd: number | null;
  readonly wake_key?: string;
  readonly lane_run?: number;
  readonly run_id?: string;
  readonly checkout?: string;
  readonly reason?: string;
  readonly threshold: string;
  readonly detail: string;
}

export interface UsageAlert {
  readonly id: number;
  readonly rule: string;
  readonly title: string;
  readonly status: "open" | "cleared";
  readonly severity: "unusual" | "burning";
  readonly evidence: UsageAlertEvidence | null;
  /** The saved project of the alert's checkout, for "Pause the run"; null when none. */
  readonly workspace_id: number | null;
  readonly opened_at: string;
  readonly cleared_at: string | null;
  readonly cleared_by: "owner_dismissed" | "owner_muted" | "cause_stopped" | null;
}

/** `GET`/`PUT /automate/wake-stop` (D162): the owner's limit on a repeating coordinator wake; no file, no limit. */
export interface WakeStopResponse {
  readonly setting: { readonly state: "set" | "unset" | "invalid"; readonly times: number | null; readonly reason?: string };
}

/** `GET /budget/alerts` (D161). */
export interface UsageAlertsResponse {
  readonly setting: { readonly state: "set" | "unset" | "invalid"; readonly checks: UsageChecks | null; readonly reason?: string };
  /** Wright's draft from the owner's week: never saved unless the owner saves it. */
  readonly proposal: { readonly checks: UsageChecks; readonly basis: readonly { readonly rule: UsageRule; readonly basis: string }[]; readonly sessions_read: number };
  readonly alerts: readonly UsageAlert[];
  readonly recent: readonly UsageAlert[];
}

export interface AuditQuery {
  /** An event kind. */
  readonly kind?: string;
  readonly agent?: string;
  /** A playbook's slug. */
  readonly playbook?: string;
  /** Inclusive ISO-8601 bounds on the event's time. */
  readonly since?: string;
  readonly until?: string;
  /** The opaque cursor from `next_before`. */
  readonly before?: string;
  /** Default 50, at most 200. */
  readonly limit?: string;
}

/**
 * One `GET /audit` event: an `EventFrame` plus who did it. `actor` is the event's
 * session's agent id, else `you` (stored by the owner through the API), else
 * `kernel`. Optional, so an older kernel's answer still type-checks. `EventFrame`
 * itself is unchanged: `GET /events` and the feed carry no `actor`.
 */
export interface AuditEvent extends EventFrame {
  readonly actor?: string;
}

/** `GET /audit`: events, newest first. Every string in a `payload` is untrusted. */
export interface AuditResponse {
  readonly events: readonly AuditEvent[];
  readonly next_before: string | null;
  /** The events under the same filters, ignoring `before` and `limit`. Absent from an older kernel. */
  readonly matching?: number;
  /** Every event, whatever the filters. Absent from an older kernel. */
  readonly total?: number;
}

// ---- Phase 7 item 08: GET /settings ------------------------------------------------------

/** The notifier the kernel delivers with (`none` when it has no way to). */
export type NotifierKind = "terminal-notifier" | "osascript" | "none";

/**
 * `GET /settings`: it never carries a secret: the provider's health
 * and when its token was made, never the token (invariant 6 keeps sign-in out of the app).
 * `providers` (D42) lists every provider the build has, the in-use one first;
 * `provider_source` says what picked it (`flag` and `env` override the owner's choice).
 */
export interface SettingsResponse {
  readonly provider: {
    readonly id: string;
    readonly account: string | null;
    readonly health: AuthHealth;
    /** When the credential was created (`auth_providers.token_created_at`), for expiry; `null` when unknown. */
    readonly token_created_at: IsoTime | null;
  };
  /** D42. Absent from an older kernel. */
  readonly providers?: readonly { readonly id: string; readonly account: string | null; readonly health: AuthHealth; readonly in_use: boolean }[];
  /** D42. Absent from an older kernel; `null` when the kernel wired no auth controls. */
  readonly provider_source?: "flag" | "env" | "choice" | "default" | null;
  /**
   * 23u. The recorded choice when it differs from the provider in use (a switch whose restart was deferred, or one
   * made with no restart wired): it applies at the next kernel start. `null` when none; absent from an older kernel.
   */
  readonly pending_provider?: string | null;
  /**
   * lq8 (D60): the provider Loomwright's runs and their lanes use (`in_use`, `null`: Studio's session provider) and the
   * owner's recorded choice (`chosen`). `null` when the kernel wired no auth controls; absent from an older kernel.
   */
  readonly runs_provider?: { readonly in_use: string | null; readonly chosen: string | null } | null;
  readonly data_dir: string;
  readonly notifier: NotifierKind;
  /** D313: whether Studio may show pop-ups at all, the owner's switch. Absent from an older kernel. */
  readonly notifications_on?: boolean;
  /** The Loomwright install the adapter resolved, or why it did not. */
  readonly loomwright: LoomwrightAdapterStatus;
  /**
   * wa-c. Wright's tool policy as `config/agents/wright.json` holds it, read raw (the route never creates or upgrades
   * the file): `status` is its `tool_policy.status` (`null` when unset) and `missing` the tools of the kernel's current
   * proposal its list lacks, each with its catalogue job label and purpose line (both `null` for a tool the catalogue
   * does not list, `Read` for one). `upgrade_pending` is true only when `status` is `proposed` and the list is, as a
   * set, one the kernel once proposed: the kernel rewrites that file itself at its next read of Wright's settings, so
   * the owner has nothing to edit (absent from a kernel before it, read as false). `null` when the file is absent or
   * is not a readable settings object; absent from an older kernel.
   */
  readonly wright_tools?: {
    readonly status: string | null;
    readonly missing: readonly { readonly name: string; readonly job: string | null; readonly purpose: string | null }[];
    readonly upgrade_pending?: boolean;
  } | null;
  /**
   * D134: what this build carries. `slack_app` is whether it carries the Slack app a Slack connect goes through (D76);
   * a boolean only, never the client ID. Absent from an older kernel.
   */
  readonly build?: { readonly slack_app: boolean };
}

/** `PUT /settings/auth-provider` (D42): the provider the owner chooses for every session. */
export interface AuthProviderChoiceBody {
  readonly provider: string;
}

/**
 * Its answer: 202 when the kernel restarts on the new choice (`restarting`), or records it
 * for its next start; 200 when the choice is the provider already in use. Refusals (409):
 * `provider_overridden`, `provider_not_ready`, `sessions_running`; (400) `unknown_provider`, `invalid_body`.
 */
export interface AuthProviderChoiceResponse {
  readonly in_use: string;
  readonly chosen: string;
  readonly restarting: boolean;
}

/** `PUT /settings/api-key` (D42): the API key, sent once to the kernel, which stores it in the Keychain. Never echoed back. */
export interface ApiKeyBody {
  readonly key: string;
}

/**
 * Its answer: the key was stored and read back; the api-key provider's health after it. Refusals: 400 `invalid_key`,
 * 500 `keychain_write_failed` with `previous_key`: `kept` (the old key was put back, or never touched), `removed` (it
 * could not be put back: no key now) or `none` (there was none).
 */
export interface ApiKeyResponse {
  readonly stored: true;
  readonly health: AuthHealth | null;
}

// ---- Phase 8: the App upgrade, MCP connectors, the repo merge policy and PR tracks ----------
// Declared by phase 8 item 01 and served by the item named in each route's origin
// (`p8-item-NN`): a route is served once its item lands (items 03, 06 and 08 have). Item 17's
// four thread routes and item 18's three saved-workspaces routes are declared with their
// shapes further down, and served.
// A later item that needs another shape adds it itself.

/**
 * `GET /connectors/github/app/upgrade` (item 03): the github.com URL where the owner
 * accepts the App's new permissions (D39). The kernel has no write path to GitHub here:
 * nothing changes until GitHub reports the new permissions. `url` comes from the kernel,
 * never from the renderer.
 */
export interface GitHubAppUpgradeResponse {
  /** Where the owner accepts the new permissions; `null` when the install needs none. */
  readonly url: string | null;
}

/** The MCP connector kinds (D38): the `ConnectorKind`s that are not GitHub. */
export type McpConnectionKind = Exclude<ConnectorKind, "github">;

/** What `GET /connectors` lists as a connection: an MCP connection, or a Yahoo mailbox (D320), which comes in the same shape and has routes of its own. */
export type ConnectionKind = McpConnectionKind | "yahoo";

/**
 * An `mcp_connections` row, as the routes show it (item 06). It never carries a token,
 * which lives only in the Keychain. `granted_tools` are the names of the server's tools the
 * kernel kept after connect (a tool it dropped is counted in the connect's event, not listed),
 * untrusted text from the server.
 */
export interface McpConnection {
  /** The row's number (D226): how a link or a request names one of several accounts. Absent from an older kernel. */
  readonly id?: number;
  readonly kind: ConnectionKind;
  readonly server_url: string | null;
  readonly status: ConnectorStatus;
  readonly granted_tools: readonly string[];
  /**
   * The listed tools in the owner's words (phase 8 item 21b): each capability the connection can offer, with only
   * the tools it lists. `null` when the kernel could not build them (the tool list cannot be read); absent from an
   * older kernel's answer. The app then falls back to the raw `granted_tools` list with a line saying the plain list
   * is unavailable, and changes no grant.
   */
  readonly capabilities?: readonly McpCapability[] | null;
  /** The listed tools no capability names: named, never hidden, never granted by a capability tick. `null` with `capabilities`. */
  readonly other_tools?: readonly string[] | null;
  readonly token_expiry: IsoTime | null;
  /** D212: the account the sign-in is for, when the service names one (the mailbox, for Gmail); untrusted text. Absent from an older kernel. */
  readonly account_address?: string | null;
  /** D226: the service's first account, which an agent's plain ticks (no address with them) are for. Absent from an older kernel, which has only that one. */
  readonly first?: boolean;
  /** D220: what the service has not been asked to allow yet (Gmail: `send`), in the words of its tick. A connect naming the id asks for it too. Absent from an older kernel. */
  readonly can_ask?: readonly McpAskable[];
}

/** Something the service can be asked to allow. `again` (D251): an earlier sign-in had it another way, so ticks for these tools are kept and wait for a new sign-in. */
export interface McpAskable {
  readonly id: string;
  readonly label: string;
  readonly again?: readonly string[];
}

/** One thing a crew member may be let do in a tracker, in words. `tools` are the server's own names (untrusted text), the enforced detail. */
export interface McpCapability {
  readonly id: string;
  readonly label: string;
  /** True when the capability writes, deletes or posts: the row marks it in words as one that changes things. */
  readonly changes: boolean;
  /** The connection's listed tools this capability covers; never empty. */
  readonly tools: readonly string[];
}

/**
 * What a connect sends for a service the owner makes a client at (D212, Gmail), the first time or to replace it. Sent by the
 * main process straight to the kernel, which keeps it in the Keychain; no answer repeats it.
 */
export interface McpOwnerClient {
  readonly client_id: string;
  readonly client_secret: string;
}

/**
 * Which account a request is about (D226): `connection` is a row's number, `another` one more beside those connected (or
 * the one being set up). Neither: the only account there is, or the first.
 */
export interface McpTarget {
  readonly connection?: number;
  readonly another?: true;
}

/**
 * A connect's body: the owner's client when it was just typed, the account they say it is for (D226: kept with the client, and
 * a first sign-in as another one is `account_not_expected`), or whose kept client to copy (D265: `client_from`, for that `account_address`), and the ids of further permissions to ask for (D220, `McpConnection.can_ask`).
 */
export type McpConnectBody = Partial<McpOwnerClient> & McpTarget & { readonly client_from?: "gmail"; readonly account_address?: string; readonly permissions?: readonly string[] };

/**
 * `POST /connectors/yahoo/connect` (D320): the app password the owner made at Yahoo, for a new account (`address`) or for one
 * that needs a new password (`connection`). Sent by the main process straight to the kernel, which signs in once with it and
 * keeps it in the Keychain; no answer repeats it.
 */
export type YahooConnectBody = { readonly password: string } & ({ readonly address: string } | { readonly connection: number });

export interface YahooConnectResponse {
  readonly connection: McpConnection;
  /** The account was there before: its ticks are as they were. */
  readonly renewed: boolean;
}

/** `POST /connectors/yahoo/disconnect`: the account after it, and what became of its ticks. The password still works at Yahoo until the owner deletes it there. */
export interface YahooDisconnectResponse {
  readonly connection: McpConnection;
  readonly grants?: ConnectorChangeResponse["grants"];
}

/** A setup the owner has not finished (D226): the kernel keeps their client, and no sign-in was made with it. */
export interface McpSetup {
  /** The row it is for; `null` for a service's first account. Absent from an older kernel. */
  readonly connection?: number | null;
  /** The account the owner typed; `null` for a client kept before Studio asked. Untrusted text. */
  readonly account_address: string | null;
  /** The other account the last sign-in was made with, until the kernel restarts; `null` when there was none. Untrusted text. */
  readonly signed_in_as: string | null;
}

/** `GET /connectors/mcp/:kind/setup`, and what `POST …/setup/remove` answers (`setup: null`; 409 `setup_in_use` once signed in). */
export interface McpSetupResponse {
  readonly setup: McpSetup | null;
}

/**
 * `POST /connectors/mcp/:kind/connect` (item 06): opens the one setup window (like the
 * GitHub App's) and answers the URL the owner opens in the browser, with when the window closes.
 */
export interface McpConnectResponse {
  readonly authorize_url: string;
  readonly expires_at: IsoTime;
}

/**
 * A repo's merge policy kind (D40; `repo_policies.policy_kind`, closed in code): `solo`
 * (met when CI is green), `studio_approval` (the owner approves in Studio) or `reviews`
 * (N GitHub reviews). A playbook may only be stricter.
 */
export type RepoPolicyKind = "solo" | "studio_approval" | "reviews";

/**
 * What a detection found for the default branch's protection (item 08, closed in code by the kernel): `protected`,
 * `unprotected` (GitHub answered 404), `protection_unavailable` (403: a private repo on GitHub Free cannot be protected) or `unreadable`.
 */
export type RepoProtection = "protected" | "unprotected" | "protection_unavailable" | "unreadable";

/** What the owner can pick where GitHub cannot enforce protection (item 08, closed in code by the kernel); none is picked for them. */
export type RepoPolicyChoice = "make_public_or_upgrade" | "trust_unprotected" | "safe_mode";

/**
 * The policy a detection suggests (item 08). The kernel never applies it: the owner accepts or changes it with `RepoPolicySetBody`.
 * `choices` is present only where GitHub cannot enforce protection, and then `kind` is `null` (none is picked).
 */
export interface RepoPolicyProposal {
  readonly kind: RepoPolicyKind | null;
  /** The approvals GitHub's protection requires, for `reviews`; `null` otherwise. */
  readonly required_reviews: number | null;
  readonly choices?: readonly RepoPolicyChoice[];
}

/** One repo's merge policy with what the kernel detected (item 08). `kind` is `null` while no policy is set (PRs park). */
export interface RepoPolicy {
  /** `owner/name`. */
  readonly repo: string;
  readonly kind: RepoPolicyKind | null;
  /** The approvals `reviews` needs; `null` for the other kinds. */
  readonly required_reviews: number | null;
  /** The owner trusts a repo whose branch GitHub cannot or does not protect. */
  readonly trust_unprotected: boolean;
  /** The last detection (branch protection, required reviews and checks, who can push), as read from GitHub; `null` before the first. */
  readonly detected: Readonly<Record<string, unknown>> | null;
  /** The suggestion made from `detected` (never applied by the kernel); `null` before the first detection and where nothing applies. */
  readonly proposal: RepoPolicyProposal | null;
  readonly set_by: string | null;
  readonly set_at: IsoTime | null;
}

/** `GET /repos/policy`: every reached repo with its detection and set policy. */
export interface RepoPoliciesResponse {
  readonly repos: readonly RepoPolicy[];
  /** D176: each saved workspace's repo the GitHub App in use does not reach; absent from a kernel before D176. */
  readonly unreached?: readonly UnreachedRepo[];
}

/**
 * D176: a saved workspace's repo the GitHub App does not reach. `same_account`: its owner is the installation's
 * account (`true`), another account or org (`false`), or not known (`null`).
 */
export interface UnreachedRepo {
  readonly repo: string;
  readonly same_account: boolean | null;
}

/**
 * `POST /connectors/github/app/reconnect` (D176): the text of the private key file the owner generated on the
 * previous App's page. Sent by the main process straight to the kernel and never logged; the answer never echoes it.
 */
export interface GitHubAppReconnectBody {
  readonly key: string;
}

/** `POST /repos/policy/:owner/:repo` (item 08): sets the repo's policy; the owner's, never an agent's. */
export interface RepoPolicySetBody {
  readonly kind: RepoPolicyKind;
  readonly required?: number;
  readonly trust_unprotected?: boolean;
}

/** Who holds a tracked PR (items 10 and 11): an `/automate` run live or parked, the owner, or someone else. */
export type PrOwnerKind = "automate_live" | "automate_parked" | "owner" | "other";

/** The states a tracked PR is in (item 10), closed in code by `PR_TRACK_STATES` (`kernel/src/automate/tracker.ts`). */
export type PrTrackState = "open" | "draft" | "ready" | "parked" | "merged" | "closed";

/** A tracked PR's CI, as GitHub reports it (the kernel's `GitHubCiState`). */
export type PrCiState = "green" | "pending" | "failing" | "none";

/** A `pr_tracks` row (items 10 and 11): a PR followed through its states. The values of `state` and `ci_state` are closed in code by item 10. */
export interface PrTrack {
  /** `owner/name`. */
  readonly repo: string;
  readonly number: number;
  readonly head_sha: string | null;
  readonly state: PrTrackState;
  readonly ticket_ref: string | null;
  readonly approvals: number;
  readonly required: number | null;
  readonly ci_state: PrCiState | null;
  readonly owner_kind: PrOwnerKind | null;
  readonly run_file: string | null;
  readonly item_id: string | null;
  /** Loomwright's gate merged it. The kernel never merges (D40). */
  readonly merged_by_gate: boolean;
  readonly updated: IsoTime;
}

/**
 * A ticket's pull request on its Tasks card (`TaskBoardItem.ticket_pr`, item 10): every value is the kernel-written
 * `pr_tracks` row, never the agent-written `links`. `approvals` is the kernel's one wording against the repo's policy:
 * `n/N` (a `reviews` policy), `solo`, `studio_approval` or `no_policy`.
 */
export interface TaskTicketPr {
  /** The ticket's dedupe ref (untrusted text); `null` when the PR has none. */
  readonly ticket: string | null;
  /** `owner/name`. */
  readonly repo: string;
  readonly number: number;
  readonly url: string;
  readonly state: PrTrackState;
  readonly head_sha: string | null;
  readonly approvals: string;
  readonly ci: PrCiState | null;
  readonly owner_kind: PrOwnerKind | null;
  /** Loomwright's gate merged it (shown, never acted on). */
  readonly merged_by_gate: boolean;
  readonly updated: IsoTime;
}

// ---- The route map: method + path -> query, body, response -------------------------

interface Route<Q, B, R> {
  readonly query: Q;
  readonly body: B;
  readonly response: R;
}

type NoQuery = Readonly<Record<string, never>>;

/** Each route's query, body and success body, keyed `"<METHOD> <path>"` exactly as in `CONTRACT_ROUTES`. */
export interface ContractRouteMap {
  "GET /status": Route<NoQuery, undefined, StatusBody>;
  "POST /stop-all": Route<NoQuery, undefined, StopAllResponse>;
  "POST /resume": Route<NoQuery, undefined, ResumeResponse>;
  "POST /sessions/:id/abandon": Route<NoQuery, undefined, AbandonResponse>;
  "POST /ask": Route<NoQuery, AskBody, AskResponse>;
  "GET /messages": Route<MessagesQuery, undefined, MessagesResponse>;
  "GET /messages/:id": Route<NoQuery, undefined, BrainMessage>;
  "GET /notifications": Route<NotificationsQuery, undefined, NotificationsResponse>;
  "GET /notifications/:id": Route<NoQuery, undefined, NotificationDetailResponse>;
  "GET /approvals": Route<ApprovalsQuery, undefined, ApprovalsResponse>;
  "POST /approvals/:id/approve": Route<NoQuery, ApproveBody, ApprovalDecisionResponse>;
  "POST /approvals/:id/deny": Route<NoQuery, undefined, ApprovalDecisionResponse>;
  "POST /approvals/:id/hold": Route<NoQuery, undefined, ApprovalDecisionResponse>;
  "POST /approvals/:id/release": Route<NoQuery, undefined, ApprovalDecisionResponse>;
  "POST /approvals/:id/help": Route<NoQuery, undefined, CardHelpResponse>;
  "POST /approvals/:id/help/stop": Route<NoQuery, undefined, CardHelpResponse>;
  "GET /approvals/:id/help": Route<NoQuery, undefined, CardHelpResponse>;
  "GET /approvals/grants": Route<NoQuery, undefined, GrantsResponse>;
  "POST /approvals/grants/:id/revoke": Route<NoQuery, undefined, RevokeGrantResponse>;
  "GET /triggers": Route<TriggersQuery, undefined, TriggersResponse>;
  "POST /triggers/:id/on": Route<NoQuery, TriggerOnBody | undefined, TriggerToggleResponse>;
  "POST /triggers/:id/off": Route<NoQuery, undefined, TriggerToggleResponse>;
  "GET /playbooks": Route<PlaybooksQuery, undefined, PlaybooksResponse>;
  "GET /playbooks/:ref": Route<NoQuery, undefined, PlaybookDetailResponse>;
  "POST /playbooks/:id/set": Route<NoQuery, PlaybookSetBody, PlaybookChangeResponse>;
  "POST /playbooks/:id/off": Route<NoQuery, undefined, PlaybookChangeResponse>;
  "POST /playbooks/:id/run": Route<NoQuery, undefined, PlaybookRunResponse>;
  "GET /agents": Route<NoQuery, undefined, AgentsResponse>;
  "GET /agents/:id": Route<NoQuery, undefined, AgentDetailResponse>;
  "POST /agents": Route<NoQuery, AgentCreateBody, AgentCreateResponse>;
  "POST /agents/:id/rename": Route<NoQuery, AgentRenameBody, AgentChangeResponse>;
  "POST /agents/:id/set": Route<NoQuery, AgentSetBody, AgentSetResponse>;
  "GET /agents/:id/edit": Route<NoQuery, undefined, AgentEditResponse>;
  "POST /agents/:id/edit": Route<NoQuery, AgentEditBody, AgentEditSaved>;
  "POST /agents/:id/off": Route<NoQuery, undefined, AgentChangeResponse>;
  "POST /agents/:id/on": Route<NoQuery, undefined, AgentChangeResponse>;
  "GET /events": Route<EventsQuery, undefined, EventsResponse>;
  "GET /events/tail": Route<EventsTailQuery, undefined, EventsResponse>;
  /** The WebSocket upgrade: never called through `request`; frames are `FeedClientFrame` / `FeedServerFrame`. */
  "GET /events/stream": Route<NoQuery, undefined, never>;
  "GET /sessions": Route<SessionsQuery, undefined, SessionsResponse>;
  "GET /sessions/:id/output": Route<SessionOutputQuery, undefined, SessionOutputResponse>;
  "POST /sessions/:id/stop": Route<NoQuery, undefined, SessionControlResponse>;
  "POST /sessions/:id/kill": Route<NoQuery, undefined, SessionControlResponse>;
  "POST /pause": Route<NoQuery, undefined, PauseResponse>;
  "POST /unpause": Route<NoQuery, undefined, PauseResponse>;
  "GET /threads/:agent": Route<ThreadsQuery, undefined, ThreadResponse>;
  "GET /connectors": Route<NoQuery, undefined, ConnectorsResponse>;
  "POST /connectors/github/token": Route<NoQuery, ConnectorTokenBody, ConnectorChangeResponse>;
  "POST /connectors/github/disconnect": Route<NoQuery, undefined, ConnectorChangeResponse>;
  "GET /connectors/github/repos": Route<ConnectorReposQuery, undefined, ConnectorReposResponse>;
  "GET /drafts": Route<DraftsQuery, undefined, DraftsResponse>;
  "GET /drafts/:id": Route<NoQuery, undefined, DraftDetailResponse>;
  "POST /connectors/github/app/setup": Route<NoQuery, undefined, GitHubAppSetupResponse>;
  "POST /connectors/github/app/setup/cancel": Route<NoQuery, undefined, GitHubAppSetupCancelResponse>;
  "POST /connectors/github/app/reconnect": Route<NoQuery, GitHubAppReconnectBody, ConnectorChangeResponse>;
  "GET /tasks": Route<TasksQuery, undefined, TasksResponse>;
  "GET /tasks/:kind/:id": Route<NoQuery, undefined, TaskHistoryResponse>;
  "GET /automations/starts": Route<NoQuery, undefined, AutomationStartsResponse>;
  "POST /automations/drafts": Route<NoQuery, AutomationDraftBody, AutomationDraftResponse>;
  "GET /automations/history": Route<AutomationHistoryQuery, undefined, AutomationHistoryResponse>;
  "GET /automations/history/:id": Route<NoQuery, undefined, AutomationHistoryRowResponse>;
  "GET /frame": Route<NoQuery, undefined, FrameResponse>;
  "POST /frame/install": Route<NoQuery, undefined, FrameResponse>;
  "GET /frame/library": Route<NoQuery, undefined, FrameLibraryResponse>;
  "POST /frame/library/folders": Route<NoQuery, FrameNameBody, FrameFolder>;
  "PUT /frame/library/folders/:id": Route<NoQuery, FrameNameBody, FrameFolder>;
  "DELETE /frame/library/folders/:id": Route<NoQuery, undefined, FrameFolder>;
  "PUT /frame/library/place": Route<NoQuery, FramePlaceBody, FramePlaceResponse>;
  "POST /frame/library/delete": Route<NoQuery, FrameDeleteBody, FrameDeleteResponse>;
  "POST /frame/projects": Route<NoQuery, FrameProjectBody, FrameProject>;
  "PUT /frame/projects/:id": Route<NoQuery, FrameNameBody, FrameProject>;
  "GET /frame/projects/:id": Route<NoQuery, undefined, FrameInsideResponse>;
  "GET /frame/thing": Route<FrameThingQuery, undefined, FrameThing>;
  "GET /frame/picture/:key": Route<NoQuery, undefined, FramePicture>;
  "GET /frame/clip/:key": Route<NoQuery, undefined, FrameClip>;
  "POST /frame/approve": Route<NoQuery, FrameApproveBody, FrameThing>;
  "POST /frame/finish": Route<NoQuery, { readonly item: string }, FrameThing>;
  "GET /frame/makers": Route<NoQuery, undefined, FrameMakersResponse>;
  "POST /frame/making": Route<NoQuery, { readonly idea: string }, FrameMaking>;
  "GET /frame/making/:id": Route<NoQuery, undefined, FrameMaking>;
  "POST /frame/making/:id/make": Route<NoQuery, FrameMakeBody, FrameMaking>;
  "POST /frame/making/:id/stop": Route<NoQuery, undefined, FrameMaking>;
  "POST /frame/making/:id/look": Route<NoQuery, undefined, FrameMaking>;
  "GET /playbooks/:id/runs": Route<PlaybookRunsQuery, undefined, PlaybookRunsResponse>;
  "GET /playbooks/:id/versions": Route<NoQuery, undefined, PlaybookVersionsResponse>;
  "GET /schedule": Route<ScheduleQuery, undefined, ScheduleResponse>;
  "GET /triggers/:id/fires": Route<TriggerFiresQuery, undefined, TriggerFiresResponse>;
  "GET /memory": Route<MemoryTreeQuery, undefined, MemoryTreeResponse>;
  "GET /memory/file": Route<MemoryFileQuery, undefined, MemoryFileResponse>;
  "PUT /memory/file": Route<NoQuery, MemoryWriteBody, MemoryWriteResponse>;
  "DELETE /memory/file": Route<NoQuery, MemoryDeleteBody, MemoryDeleteResponse>;
  "POST /memory/file/restore": Route<NoQuery, MemoryRestoreBody, MemoryRestoreResponse>;
  "POST /messages/:id/take-back": Route<NoQuery, undefined, MessageTakeBackResponse>;
  "POST /triggers/:id/remove": Route<NoQuery, undefined, { readonly id: number; readonly removed: true }>;
  "POST /wakeups/:id/cancel": Route<NoQuery, undefined, { readonly id: number; readonly cancelled: true }>;
  "GET /budget/usage": Route<BudgetUsageQuery, undefined, BudgetUsageResponse>;
  "GET /budget/alerts": Route<NoQuery, undefined, UsageAlertsResponse>;
  "GET /budget/limits": Route<NoQuery, undefined, TokenLimitsResponse>;
  "PUT /budget/limits/choice": Route<NoQuery, TokenLimitRef & { readonly choice: TokenLimitChoice }, TokenLimitRef & { readonly choice: TokenLimitChoice }>;
  "POST /budget/limits/notices/:id/ok": Route<NoQuery, undefined, { readonly id: number }>;
  "POST /budget/limits/notices/:id/start": Route<NoQuery, undefined, { readonly id: number }>;
  "POST /budget/limits/suggestion": Route<NoQuery, TokenLimitRef & { readonly number: number | null; readonly suggested: number; readonly answer: "set" | "keep" }, { readonly answer: "set" | "keep"; readonly number: number | null }>;
  "PUT /budget/usage-checks": Route<NoQuery, { readonly checks: UsageChecks | null }, { readonly setting: UsageAlertsResponse["setting"] }>;
  "POST /budget/alerts/:id/dismiss": Route<NoQuery, undefined, { readonly alert: UsageAlert }>;
  "POST /budget/alerts/:id/mute": Route<NoQuery, undefined, { readonly setting: UsageAlertsResponse["setting"] }>;
  "GET /automate/wake-stop": Route<NoQuery, undefined, WakeStopResponse>;
  "PUT /automate/wake-stop": Route<NoQuery, { readonly times: number | null }, WakeStopResponse>;
  "GET /audit": Route<AuditQuery, undefined, AuditResponse>;
  "GET /settings": Route<NoQuery, undefined, SettingsResponse>;
  "PUT /settings/auth-provider": Route<NoQuery, AuthProviderChoiceBody, AuthProviderChoiceResponse>;
  "PUT /settings/runs-auth-provider": Route<NoQuery, RunsProviderChoiceBody, RunsProviderChoiceResponse>;
  "PUT /settings/notifications": Route<NoQuery, NotificationsSwitch, NotificationsSwitch>;
  "PUT /settings/api-key": Route<NoQuery, ApiKeyBody, ApiKeyResponse>;
  "GET /detect": Route<NoQuery, undefined, DetectResponse>;
  "POST /detect/refresh": Route<NoQuery, undefined, DetectResponse>;
  "GET /detect/sign-ins": Route<NoQuery, undefined, SignInsResponse>;
  "POST /detect/sign-ins/refresh": Route<NoQuery, undefined, SignInsResponse>;
  "GET /connectors/github/app/upgrade": Route<NoQuery, undefined, GitHubAppUpgradeResponse>;
  "POST /connectors/mcp/:kind/connect": Route<NoQuery, McpConnectBody | undefined, McpConnectResponse>;
  "POST /connectors/mcp/:kind/connect/cancel": Route<NoQuery, undefined, GitHubAppSetupCancelResponse>;
  "POST /connectors/mcp/:kind/disconnect": Route<NoQuery, { readonly connection: number } | undefined, ConnectorChangeResponse>;
  "GET /connectors/mcp/:kind/setup": Route<NoQuery, undefined, McpSetupResponse>;
  "POST /connectors/mcp/:kind/setup/remove": Route<NoQuery, undefined, McpSetupResponse>;
  "POST /connectors/yahoo/connect": Route<NoQuery, YahooConnectBody, YahooConnectResponse>;
  "POST /connectors/yahoo/disconnect": Route<NoQuery, { readonly connection: number }, YahooDisconnectResponse>;
  "POST /connectors/yahoo/password-deleted": Route<NoQuery, { readonly connection: number }, { readonly forgotten: true }>;
  "GET /repos/policy": Route<NoQuery, undefined, RepoPoliciesResponse>;
  "POST /repos/policy/:owner/:repo/detect": Route<NoQuery, undefined, RepoPolicy>;
  "POST /repos/policy/:owner/:repo": Route<NoQuery, RepoPolicySetBody, RepoPolicy>;
  "POST /threads/:agent/:thread/summarize": Route<NoQuery, undefined, ThreadSummarizeResponse>;
  "GET /threads/:agent/:thread/summary": Route<NoQuery, undefined, ThreadSummaryResponse>;
  "POST /threads/:agent/:thread/start-fresh": Route<NoQuery, ThreadStartFreshBody, ThreadStartFreshResponse>;
  "POST /threads/:agent/:thread/rename": Route<NoQuery, ThreadRenameBody, ThreadRenameResponse>;
  "GET /workspaces": Route<SavedWorkspacesQuery, undefined, SavedWorkspacesResponse>;
  "POST /workspaces": Route<NoQuery, SaveWorkspaceBody, SaveWorkspaceResponse>;
  "POST /workspaces/:id/remove": Route<NoQuery, undefined, RemoveWorkspaceResponse>;
  "POST /workspaces/:id/restore": Route<NoQuery, undefined, RestoreWorkspaceResponse>;
  "GET /workspaces/copies": Route<NoQuery, undefined, ProjectCopiesResponse>;
  "POST /workspaces/copies": Route<NoQuery, ProjectCopyBody, ProjectCopyResponse>;
  "POST /workspaces/copies/stop": Route<NoQuery, ProjectCopyBody, ProjectCopyResponse>;
  "GET /automate/paused-runs": Route<NoQuery, undefined, PausedRunsResponse>;
  "POST /automate/paused-runs/:run_id/resume": Route<NoQuery, PausedRunResumeBody, PausedRunResumeResponse>;
  "POST /automate/paused-runs/:run_id/reply": Route<NoQuery, PausedRunReplyBody, PausedRunReplyResponse>;
  "POST /automate/paused-runs/:run_id/retire": Route<NoQuery, PausedRunRetireBody, PausedRunRetireResponse>;
  "POST /automate/paused-runs/:run_id/close": Route<NoQuery, PausedRunRetireBody, PausedRunRetireResponse>;
  "GET /automate/paused-runs/:run_id/discard-plan": Route<DiscardPlanQuery, undefined, DiscardPlanResponse>;
  "POST /automate/paused-runs/:run_id/discard": Route<NoQuery, DiscardBody, DiscardResponse>;
  "GET /automate/run-queue": Route<NoQuery, undefined, RunQueueResponse>;
  "PUT /automate/run-queue/limit": Route<NoQuery, RunLimitBody, RunLimitResponse>;
  "POST /automate/run-queue/:queue_id/move": Route<NoQuery, RunQueueMoveBody, RunQueueWriteResponse>;
  "GET /automate/lane-watchdog": Route<NoQuery, undefined, LaneWatchdogResponse>;
  "PUT /automate/lane-watchdog": Route<NoQuery, LaneWatchdogBody, LaneWatchdogWriteResponse>;
  "GET /automate/lane-limit": Route<NoQuery, undefined, LaneLimitResponse>;
  "PUT /automate/lane-limit": Route<NoQuery, LaneLimitBody, LaneLimitResponse>;
  "POST /automate/run-queue/:queue_id/remove": Route<NoQuery, Record<string, never>, RunQueueWriteResponse>;
  /** D262: how many cards wait, and the oldest three by number and what they are for. */
  "GET /voice-approval/names": Route<NoQuery, undefined, { readonly count: number; readonly names: readonly string[] }>;
  "GET /away": Route<NoQuery, undefined, AwayResponse>;
  "PUT /away": Route<NoQuery, AwaySetting, AwayResponse>;
  "POST /away/off": Route<NoQuery, undefined, AwayResponse>;
  "POST /away/keep": Route<NoQuery, undefined, AwayResponse>;
  "GET /loomwright/overview": Route<NoQuery, undefined, LoomwrightOverviewResponse>;
  "GET /loomwright/workspaces/:id/pr-reviewers": Route<LoomwrightPrReviewersQuery, undefined, LoomwrightPrReviewersResponse>;
  "GET /loomwright/doing": Route<LoomwrightDoingQuery, undefined, LoomwrightDoingResponse>;
  "GET /loomwright/doing/step": Route<LoomwrightDoingStepQuery, undefined, LoomwrightDoingStepResponse>;
  "GET /loomwright/doing/ask": Route<LoomwrightDoingQuery, undefined, LoomwrightDoingAskResponse>;
  "POST /loomwright/doing/ask": Route<undefined, LoomwrightDoingAskBody, LoomwrightDoingAskStarted>;
  "POST /loomwright/doing/ask/stop": Route<undefined, undefined, LoomwrightDoingAskStarted>;
  "GET /loomwright/workspaces/:id": Route<NoQuery, undefined, LoomwrightWorkspaceResponse>;
  "POST /loomwright/workspaces/:id/refresh": Route<NoQuery, LoomwrightRefreshBody, LoomwrightRefreshResponse>;
  "GET /loomwright/workspaces/:id/modes": Route<NoQuery, undefined, LoomwrightModesResponse>;
  "PUT /loomwright/workspaces/:id/modes": Route<NoQuery, LoomwrightModeSetBody, LoomwrightModesResponse>;
  "POST /loomwright/workspaces/:id/actions/:action/start": Route<NoQuery, LoomwrightActionStartBody, LoomwrightActionStartResponse>;
  "GET /loomwright/action-runs/:id": Route<NoQuery, undefined, LoomwrightActionRunResponse>;
  "PUT /loomwright/workspaces/:id/schedule": Route<NoQuery, LoomwrightScheduleSetBody, LoomwrightScheduleResponse>;
  "GET /loomwright/workspaces/:id/item-refresh": Route<NoQuery, never, ItemRefreshResponse>;
  "PUT /loomwright/workspaces/:id/item-refresh": Route<NoQuery, ItemRefreshSetBody, ItemRefreshResponse>;
  "POST /loomwright/workspaces/:id/readiness": Route<NoQuery, undefined, LoomwrightReadinessRunResponse>;
  "POST /loomwright/workspaces/:id/catch-up": Route<NoQuery, undefined, LoomwrightCatchUpResponse>;
  "POST /loomwright/action-runs/:id/stop": Route<NoQuery, undefined, LoomwrightActionRunResponse>;
  "POST /loomwright/action-runs/:id/kill": Route<NoQuery, undefined, LoomwrightActionRunResponse>;
  "GET /loomwright/workspaces/:id/automate-runs": Route<LoomwrightAutomateRunsQuery, undefined, LoomwrightAutomateRunsResponse>;
  "GET /loomwright/workspaces/:id/automate-runs/:run_id": Route<NoQuery, undefined, LoomwrightRunDetailResponse>;
  "GET /loomwright/workspaces/:id/automate-runs/:run_id/metrics": Route<NoQuery, undefined, LoomwrightRunMetricsResponse>;
  "GET /loomwright/workspaces/:id/manager": Route<NoQuery, undefined, ProjectManagerResponse>;
  "PUT /loomwright/workspaces/:id/manager": Route<NoQuery, ProjectManagerBody, ProjectManagerResponse>;
  "POST /loomwright/workspaces/:id/manager/offer": Route<NoQuery, Record<string, never>, ProjectManagerResponse>;
  "GET /loomwright/workspaces/:id/manager/questions": Route<NoQuery, undefined, ProjectQuestionSettingsResponse>;
  "PUT /loomwright/workspaces/:id/manager/questions": Route<NoQuery, ProjectQuestionSettingsBody, ProjectQuestionSettingsResponse>;
  "PUT /loomwright/workspaces/:id/manager/help-hold": Route<NoQuery, { readonly minutes: number }, ProjectQuestionSettingsResponse>;
  "GET /loomwright/workspaces/:id/manager/answers": Route<ManagerAnswersQuery, undefined, ManagerAnswersResponse>;
  "GET /loomwright/machine-watch": Route<NoQuery, undefined, MachineWatchResponse>;
  "PUT /loomwright/machine-watch": Route<NoQuery, MachineWatchBody, MachineWatchResponse>;
  "GET /wright/access": Route<NoQuery, undefined, WrightAccessResponse>;
  "PUT /wright/access": Route<NoQuery, WrightAccessBody, WrightAccessResponse>;
  "GET /fence": Route<NoQuery, undefined, FenceResponse>;
  "PUT /fence": Route<NoQuery, FenceResponse, FenceResponse>;
  "GET /loomwright/workspaces/:id/lanes": Route<NoQuery, undefined, WorkspaceLanesResponse>;
  "POST /loomwright/workspaces/:id/lanes/answer": Route<NoQuery, LaneAnswerBody, LaneAnswerResponse>;
  "GET /loomwright/workspaces/:id/lanes/:run_id": Route<NoQuery, undefined, LanePageResponse>;
  "POST /loomwright/workspaces/:id/lanes/stop": Route<NoQuery, LaneStopBody, LaneStopResponse>;
  "POST /loomwright/workspaces/:id/lanes/continue": Route<NoQuery, LaneStopBody, LaneContinueResponse>;
  "POST /loomwright/workspaces/:id/lanes/tell": Route<NoQuery, LaneTellBody, LaneTellResponse>;
  "GET /loomwright/workspaces/:id/lanes/tell/:note": Route<LaneTellStatusQuery, undefined, LaneTellStatusResponse>;
  "POST /loomwright/workspaces/:id/lanes/guard-off-relaunch": Route<NoQuery, LaneStopBody, LaneGuardOffResponse>;
  "POST /loomwright/workspaces/:id/lanes/network-retry": Route<NoQuery, LaneStopBody, LaneNetworkRetryResponse>;
  "POST /loomwright/workspaces/:id/lanes/recheck": Route<NoQuery, LaneStopBody, LaneRecheckResponse>;
  "POST /loomwright/workspaces/:id/lanes/parallel": Route<NoQuery, LaneParallelBody, LaneParallelResponse>;
  "GET /loomwright/lane-sessions": Route<NoQuery, undefined, LaneSessionsResponse>;
  "GET /loomwright/lane-sessions/:session/log": Route<NoQuery, undefined, LaneSessionLogResponse>;
  "GET /loomwright/workspaces/:id/ready-check": Route<NoQuery, undefined, ReadyCheckResponse>;
  "POST /loomwright/workspaces/:id/ready-check": Route<NoQuery, undefined, ReadyCheckResponse>;
  "POST /loomwright/workspaces/:id/ready-check/pull": Route<NoQuery, undefined, ReadyPullResponse>;
  "GET /loomwright/plugin-update": Route<NoQuery, undefined, PluginUpdateResponse>;
  "POST /loomwright/plugin-update": Route<NoQuery, undefined, PluginUpdateResponse>;
  "POST /loomwright/plugin-update/hold": Route<NoQuery, undefined, PluginUpdateResponse>;
  "POST /loomwright/plugin-update/hold/cancel": Route<NoQuery, undefined, PluginUpdateResponse>;
  "POST /loomwright/plugin-update/hold/stop": Route<NoQuery, PluginUpdateHoldStopBody, PluginUpdateResponse>;
  "GET /health": Route<NoQuery, undefined, HealthResponse>;
  "GET /health/summary": Route<NoQuery, undefined, HealthSummaryResponse>;
  "GET /health/groups": Route<NoQuery, undefined, HealthGroupsResponse>;
  "GET /usage-window": Route<NoQuery, undefined, UsageWindowResponse>;
  "PUT /usage-window": Route<NoQuery, { readonly days: number }, UsageWindowResponse>;
  "GET /health/stuck": Route<NoQuery, undefined, HealthStuckResponse>;
  "PUT /health/stuck": Route<NoQuery, HealthStuckBody, HealthStuckResponse>;
  "POST /health/kill": Route<NoQuery, HealthKillBody, HealthKillResponse>;
  "GET /health/storage": Route<{ readonly fresh?: "1" }, undefined, HealthStorageResponse>;
  "POST /health/hold": Route<NoQuery, HealthHoldBody, HealthHoldResponse>;
  "GET /health/disk": Route<NoQuery, undefined, DiskResponse>;
  "POST /health/disk/measure": Route<NoQuery, DiskMeasureBody, DiskMeasureResponse>;
  "POST /health/disk/clean": Route<NoQuery, DiskCleanBody, DiskCleanResponse>;
  "GET /power": Route<NoQuery, undefined, PowerResponse>;
  "PUT /power/alerts": Route<NoQuery, PowerAlertsBody, PowerAlertsResponse>;
  "PUT /power/keep-awake": Route<NoQuery, KeepAwakeBody, KeepAwakeResponse>;
  "POST /app/heartbeat": Route<NoQuery, AppHeartbeatBody, AppHeartbeatResponse>;
  "POST /app/failures": Route<NoQuery, AppFailureBody, AppHeartbeatResponse>;
  "GET /browser/asks": Route<NoQuery, undefined, BrowserAskResponse>;
  "POST /browser/asks/:id": Route<NoQuery, BrowserAnswerBody, { readonly ok: boolean }>;
  "GET /browser/tasks": Route<NoQuery, undefined, BrowserTasksResponse>;
  "GET /browser/tasks/:id": Route<NoQuery, undefined, BrowserTaskResponse>;
  "POST /browser/tasks/:id/stop": Route<NoQuery, undefined, { readonly stopped: boolean }>;
  "POST /browser/ask-wright": Route<NoQuery, AskWrightBody, AskWrightResponse>;
  "POST /browser/read-page": Route<NoQuery, ReadPageBody, AskWrightResponse>;
  "POST /browser/model-questions/:id/answer": Route<NoQuery, BrowserModelAnswerBody, BrowserModelAnswerResponse>;
  "POST /browser/read-parts": Route<NoQuery, ReadPartsBody, AskWrightResponse>;
  "GET /standing-answers": Route<StandingAnswersQuery, undefined, StandingAnswersResponse>;
  "POST /standing-answers/:id/revoke": Route<NoQuery, undefined, StandingAnswerResponse>;
  "GET /approvals/:id/standing-answer": Route<NoQuery, undefined, CardStandingResponse>;
  "POST /approvals/:id/standing-answer": Route<NoQuery, StandingAnswerBody, StandingAnswerResponse>;
  "GET /automate/tiers/:run_id": Route<StandingAnswersQuery, undefined, RunTiersResponse>;
  "GET /gateway": Route<NoQuery, undefined, GatewayResponse>;
  "POST /gateway/remote": Route<NoQuery, { readonly on: boolean }, GatewayResponse>;
  "GET /gateway/telegram": Route<NoQuery, undefined, TelegramResponse>;
  "POST /gateway/telegram/token": Route<NoQuery, { readonly token: string }, TelegramResponse>;
  "POST /gateway/telegram/pair": Route<NoQuery, Record<string, never>, TelegramPairResponse>;
  "POST /gateway/telegram/unpair": Route<NoQuery, Record<string, never>, TelegramResponse>;
  "POST /gateway/telegram/disconnect": Route<NoQuery, Record<string, never>, TelegramResponse>;
  "PUT /gateway/telegram/text-mode": Route<NoQuery, { readonly text_mode: "full" | "brief" }, TelegramResponse>;
  "GET /loomwright/workspaces/:id/merge-overlap": Route<{ readonly run: string; readonly fresh?: "1" }, undefined, LanesOverlapResponse>;
  "GET /loomwright/workspaces/:id/merge-overlap/policy": Route<NoQuery, undefined, MergeOverlapPolicyResponse>;
  "PUT /loomwright/workspaces/:id/merge-overlap/policy": Route<NoQuery, MergeOverlapPolicyBody, MergeOverlapPolicySaveResponse>;
  "GET /loomwright/merge-overlap/pr": Route<{ readonly repo: string; readonly pr: string; readonly fresh?: "1" }, undefined, PrOverlapResponse>;
  "GET /loomwright/workspaces/:id/wave-mode": Route<{ readonly fresh?: "1" }, undefined, WaveModeResponse>;
  "PUT /loomwright/workspaces/:id/wave-mode": Route<NoQuery, WaveModeBody, WaveModeSaveResponse>;
  "GET /loomwright/workspaces/:id/merge-mode": Route<{ readonly fresh?: "1" }, undefined, MergeModeResponse>;
  "PUT /loomwright/workspaces/:id/merge-mode": Route<NoQuery, MergeModeBody, MergeModeSaveResponse>;
  "GET /loomwright/workspaces/:id/cleanup-mode": Route<{ readonly fresh?: "1" }, undefined, CleanupModeResponse>;
  "PUT /loomwright/workspaces/:id/cleanup-mode": Route<NoQuery, CleanupModeBody, CleanupModeSaveResponse>;
  "GET /loomwright/workspaces/:id/risk-paths": Route<{ readonly fresh?: "1" }, undefined, RiskPathsResponse>;
  "PUT /loomwright/workspaces/:id/risk-paths": Route<NoQuery, PathListBody, RiskPathsSaveResponse>;
  "GET /loomwright/workspaces/:id/append-files": Route<{ readonly fresh?: "1" }, undefined, AppendFilesResponse>;
  "PUT /loomwright/workspaces/:id/append-files": Route<NoQuery, PathListBody, AppendFilesSaveResponse>;
  "GET /loomwright/workspaces/:id/lane-default": Route<{ readonly fresh?: "1" }, undefined, LaneDefaultResponse>;
  "PUT /loomwright/workspaces/:id/lane-default": Route<NoQuery, LaneDefaultBody, LaneDefaultSaveResponse>;
  "GET /loomwright/workspaces/:id/parallel-resolve": Route<NoQuery, undefined, ParallelResolveResponse>;
  "GET /loomwright/workspaces/:id/requirements": Route<NoQuery, undefined, RequirementsResponse>;
  "GET /loomwright/workspaces/:id/requirements/file": Route<{ readonly path: string; readonly place: RequirementPlace }, undefined, RequirementFileResponse>;
  "POST /loomwright/workspaces/:id/requirements/threads": Route<NoQuery, RequirementThreadStartBody, RequirementTurnResponse>;
  "GET /loomwright/requirement-threads/:id": Route<NoQuery, undefined, RequirementThreadResponse>;
  "POST /loomwright/requirement-threads/:id/turns": Route<NoQuery, RequirementTurnBody, RequirementTurnResponse>;
  "POST /loomwright/requirement-threads/:id/add": Route<NoQuery, RequirementAddBody, RequirementAddResponse>;
  "POST /loomwright/requirement-threads/:id/close": Route<NoQuery, undefined, RequirementThreadCloseResponse>;
  "POST /loomwright/requirement-threads/:id/reopen": Route<NoQuery, undefined, RequirementThreadCloseResponse>;
  "POST /loomwright/workspaces/:id/requirements/mark-done": Route<NoQuery, { readonly path: string; readonly pr: number }, RequirementMarkDoneResponse>;
  "POST /loomwright/requirement-threads/:id/close-drafts": Route<NoQuery, RequirementCloseDraftsBody, RequirementCloseDraftsResponse>;
  "GET /loomwright/workspaces/:id/ai-routing": Route<{ readonly fresh?: "1" }, undefined, AiRoutingResponse>;
  "PUT /loomwright/workspaces/:id/ai-routing": Route<NoQuery, AiRoutingSaveBody, AiRoutingWriteResponse>;
  "POST /loomwright/workspaces/:id/ai-routing/grants": Route<NoQuery, AiRoutingGrantBody, AiRoutingWriteResponse>;
  "GET /loomwright/setup-review": Route<NoQuery, undefined, SetupReviewResponse>;
  "POST /loomwright/setup-review/read": Route<NoQuery, undefined, SetupReviewReadResponse>;
  "POST /loomwright/setup-review/lines": Route<NoQuery, SetupReviewLinesBody, SetupReviewLinesResponse>;
  "POST /loomwright/setup-cards/:id/open": Route<NoQuery, undefined, SetupCardOpenResponse>;
  "POST /loomwright/setup-cards/:id/approve": Route<NoQuery, SetupCardApproveBody, SetupCardApproveResponse>;
  "POST /loomwright/setup-cards/:id/later": Route<NoQuery, undefined, SetupCardLaterResponse>;
  "GET /loomwright/approved-setup": Route<NoQuery, undefined, ApprovedSetupResponse>;
  "POST /loomwright/approved-setup/open": Route<NoQuery, ApprovedSetupOpenBody, ApprovedSetupOpenResponse>;
  "POST /loomwright/approved-setup/approve": Route<NoQuery, ApprovedSetupApproveBody, ApprovedSetupResponse>;
  "POST /loomwright/approved-setup/turn-off": Route<NoQuery, undefined, ApprovedSetupTurnOffResponse>;
}

/** lq8 (D60): one lane of a kernel-started parallel run, as Loomwright's `lane-status` and the kernel's usage count report it. */
export interface LaneView {
  readonly lane: string;
  readonly item: string | null;
  readonly state: string;
  readonly reason: string | null;
  readonly pr: string | null;
  /** Its questions that ask the owner: a held lane that waits for another lane, or continues by itself, asks none. */
  readonly questions: number;
  readonly counted_tokens: number;
  /** Some of its usage came from a session that ended with no result: a lower bound. */
  readonly partial: boolean;
  /** D184: set only for a lane that was put off, not lost; absent otherwise and from an older kernel. */
  readonly put_off?: LanePutOff;
}

/** lq8 (D60): a lane's pending question (Loomwright's `lane-status --inbox --json`), data only. */
/** One part of a lane question (S10): one question of the lane's `AskUserQuestion` call, answered with one of its own labels. */
export interface LaneQuestionPart {
  readonly question: string | null;
  readonly header: string | null;
  readonly options: readonly string[];
}

export interface LaneQuestion {
  readonly lane: string;
  readonly tool_use_id: string;
  /** The first part's text, header and options. */
  readonly question: string | null;
  readonly header: string | null;
  readonly options: readonly string[];
  readonly asked_at: string | null;
  /** S10: every part, in order; absent from a kernel before S10 (then the question is its one part). */
  readonly parts?: readonly LaneQuestionPart[];
  /** Only for a lane held `scope_hold` (Loomwright's scope re-gate, `tool_use_id` `scope_hold`), answered by `lane-answer … scope_hold` (18.15.0+). */
  readonly scope?: ScopeHoldView;
  /** D190: the answer Loomwright keeps for this question until it can start the lane again: it asks nobody meanwhile. Untrusted label. */
  readonly held_answer?: { readonly label: string; readonly held_at: string; readonly answered_by?: AnsweredBy };
}

/**
 * A lane held before it writes code (Loomwright's scope re-gate). `gate` is the question's header (`LP-SCOPE`,
 * `AUT-OVERLAP`, …; `scope_clear` and `scope_wait` take no answer); `answerable` whether Studio can answer it here
 * (Loomwright 18.15.0 or later, and the question has options; else it is shown read-only); `waits_for` the lane a
 * chosen Serialize waits for; `check` Loomwright's read-only re-check lines; `in_approvals` whether the hold's own
 * card is pending in Approvals now (D87: say so only when it is).
 */
export interface ScopeHoldView {
  readonly gate: string | null;
  readonly answerable: boolean;
  readonly in_approvals?: boolean;
  readonly waits_for: string | null;
  readonly check: readonly string[] | null;
}

/** lq8 (D60): one kernel-started parallel run in the workspace's checkout. */
export interface LaneRunView {
  readonly lane_run: number;
  readonly parent_run_id: string;
  readonly coordinator_session: number;
  readonly agent: string;
  readonly settled: boolean;
  readonly coordinator_tokens: number;
  readonly lane_tokens: number;
  readonly lanes: readonly LaneView[];
  readonly questions: readonly LaneQuestion[];
  readonly read_error: string | null;
  readonly not_cli_login: readonly { readonly lane: string; readonly api_key_source: string | null }[];
  readonly last_stop: { readonly at: string; readonly why: string; readonly lanes: readonly { readonly lane: string; readonly outcome: string; readonly detail: string }[] } | null;
  /** D170: Loomwright's last lane fill for the run (D118's record), or null; absent from an older kernel. */
  readonly fill?: LaneFill | null;
}

export interface WorkspaceLanesResponse {
  readonly workspace_id: number;
  readonly runs: readonly LaneRunView[];
}

/** lq8 (D60): the owner's answer to one lane question: one of its own option labels. */
export interface LaneAnswerBody {
  readonly parent_run_id: string;
  readonly lane: string;
  readonly tool_use_id: string;
  /** The first part's choice (the only one for a one-part question). */
  readonly label: string;
  /** S10: one choice per part, in order, for a question with several parts; `labels[0]` is `label`. Sent together as one answer. */
  readonly labels?: readonly string[];
  /** Accepted and ignored since D79 (recorded on the event only): Loomwright's rebuilt scope question names the lane a Serialize waits for. */
  readonly after?: string;
  /**
   * S2: a relayed question only (a scope hold takes none): the owner's note, at most 2000 characters, passed to
   * Loomwright's `lane-answer` as its note (recorded verbatim and given to the lane with the answer, never the decision).
   */
  readonly note?: string;
}

/** What a scope hold's answer came to: the `lane-scope-decide` Loomwright ran after `lane-answer … scope_hold` (D79). */
export type ScopeAnswerStatus = "released" | "relaunch_not_started" | "held" | "integrate" | "deferred" | "dropped" | "done";

/** `line`: Loomwright's last line, or for a scope hold the outcome in words, with Loomwright's own `lines`. A refusal may carry `lines` too. */
export interface LaneAnswerResponse {
  readonly ok: true;
  readonly line: string;
  /** A scope answer's status, or `kept` (S4): Loomwright kept the answer until the run's load allows the lane's relaunch. */
  readonly status?: ScopeAnswerStatus | "kept";
  readonly lines?: readonly string[];
}

/** One display line of a lane stream log (`kernel/src/loomwright/lane-log.ts`): never a tool result's content. */
export interface LaneLogLine {
  readonly kind: "start" | "text" | "tool" | "ok" | "error";
  readonly at: string | null;
  readonly tool: string | null;
  readonly text: string;
  readonly session: string | null;
}

/**
 * Where a lane stands, as the kernel's `readLanesOf` reads it (the same read as the Tasks card's lane summary).
 * `closing` (D168): its process ended and its own run file says its work finished (merged, closed out), but it is still
 * on the lane table: the coordinator's next close-out removes it. Not a halt: `stopped` is a lane that ended with no
 * question, no fresh answer and no finished work.
 */
export type LaneKernelState = "running" | "awaiting_input" | "resuming" | "done" | "closing" | "abandoned" | "stopped";

/** One step of a lane's timeline, as Loomwright's `lane-status --json` reports it. */
export interface LaneStep {
  readonly id: string;
  readonly name: string;
  /** Loomwright's word: `done`, `active`, `waiting`, `held`, `trouble`, `pending`. */
  readonly state: string;
  readonly started_at: string | null;
  readonly ended_at: string | null;
}

/** D222: the Mac was asleep for `asleep_ms` of the last `of_ms` (`kernel/src/loomwright/slowed.ts`), which slowed a lane or run at work. */
export interface Slowed {
  readonly asleep_ms: number;
  readonly of_ms: number;
}

/** One lane block of the Lanes page (`GET …/lanes/:run_id`). */
export interface LaneDetail {
  readonly lane: string;
  readonly kernel_state: LaneKernelState | null;
  readonly state: string | null;
  readonly reason: string | null;
  readonly item: string | null;
  readonly branch: string | null;
  readonly pr: string | null;
  readonly pr_state: string | null;
  /** The kernel's PR tracker's CI read (`green`, `pending`, `failing`, `none`), null when it doesn't track the PR. */
  readonly ci: string | null;
  readonly ci_slot: { readonly state: string; readonly position: number | null } | null;
  readonly started_at: string | null;
  readonly ended_at: string | null;
  readonly steps: readonly LaneStep[];
  readonly wave: { readonly wave: number | null; readonly state: string | null; readonly pr: string | null; readonly branch: string | null } | null;
  /**
   * D118: who acts next on the lane, from Loomwright's state word (`laneNextOf` in `kernel/src/loomwright/lane-page.ts`):
   * the lane or Loomwright, the run's coordinator, the owner, or nobody. Null for an unread or unknown state.
   */
  readonly next?: LaneNext | null;
  /**
   * The spans the lane was held before its Supervisor phase (`scope_hold` to its release, a Serialize behind another
   * lane included), read from its own run file (`laneHoldsOf` in `kernel/src/loomwright/lane-page.ts`); `to` is null
   * while still held. `null` when the run file can't be read: the elapsed time is then shown whole.
   */
  readonly holds: readonly { readonly from: string; readonly to: string | null }[] | null;
  /** D222: only for a lane at work that the Mac's sleep slowed lately, and not once the owner's Stop on it is in flight; absent from an older kernel. */
  readonly slowed?: Slowed | null;
  /**
   * D222: how long the Mac was asleep since the lane started, until it ended or now: all of it, and the part outside
   * `holds`, which its working time leaves out. Null when unread, absent from an older kernel.
   */
  readonly asleep?: { readonly total_ms: number; readonly working_ms: number } | null;
  readonly counted_tokens: number;
  readonly partial: boolean;
  readonly progress: readonly LaneLogLine[];
  readonly questions: readonly LaneQuestion[];
  /**
   * Whether the owner can tell this lane something now (`kernel/src/loomwright/lane-note.ts`): `ready` (a parked lane
   * on an active Loomwright with `--owner-note-file`, 18.13.0 on), `ready_working` (a working lane on one with
   * `lane-note`), or why not.
   */
  readonly tell: LaneTellState;
  /**
   * The owner's notes to this lane as Loomwright reports them; null when it can't read them (never "none"). Absent on a
   * Loomwright without `lane-note`, and from an older kernel.
   */
  readonly notes?: readonly LaneOwnerNote[] | null;
  /** D123: set only for a lane Loomwright reads `stalled` or `died`; null otherwise. */
  readonly continue?: LaneContinueState | null;
  /**
   * D149: what the lane waits for on purpose, in the kernel's words, when the stuck-lane watchdog leaves it alone (a
   * Serialize hold behind a live lane, a merge park with its merge watcher running); null otherwise. Absent from an
   * older kernel: read as null.
   */
  readonly waiting_for?: string | null;
  /** D156: the lane's newest relaunch with the test-integrity guard off (the owner's choice, once); absent from an older kernel. */
  readonly guard_off?: LaneGuardOff | null;
  /**
   * D163: a lane whose drain stopped because GitHub could not be reached, and where Loomwright's own retries stand
   * (`laneNetworkOf` in `kernel/src/loomwright/lane-network-retry.ts`); null for every other lane and on a Loomwright
   * that reports no network cause. Absent from an older kernel.
   */
  readonly network?: LaneNetwork | null;
  /** D163: the lane's newest owner Retry of such a park; absent from an older kernel. */
  readonly network_retry?: { readonly at: string; readonly by: "owner" } | null;
  /**
   * D174: set only for a lane parked for the owner's merge whose PR head moved on GitHub since it parked
   * (`kernel/src/loomwright/lane-recheck.ts`): the owner's "Re-check this PR" runs Loomwright's re-drain. Absent from an
   * older kernel.
   */
  readonly recheck?: LaneRecheck | null;
  /** D174: the lane's newest owner Re-check and its outcome; absent from an older kernel. */
  readonly recheck_last?: LaneRecheckLast | null;
  /**
   * D179: why a lane that left the run without landing ended, and what became of its item (Loomwright's `lane-status
   * --json` `end`, `kernel/src/loomwright/lane-end.ts`). Null for every other lane and on a Loomwright that does not
   * report it; absent from an older kernel. Every string is Loomwright's (data).
   */
  readonly end?: LaneEnd | null;
  /** D184: set only for a lane that was put off, not lost; absent from an older kernel. */
  readonly put_off?: LanePutOff | null;
  /** The owner's Stop on this lane, running now or why nothing runs it; absent from an older kernel. */
  readonly owner_stop?: LaneOwnerStop | null;
}

/**
 * The owner's Stop on one lane (`ownerStopOf` in `kernel/src/loomwright/lane-page.ts`): the kernel is carrying it out
 * since `at`, or it is why nothing runs the lane. `held` (D208): it stays stopped until the owner continues it; else
 * (Loomwright did not hold it, or an older kernel) the run's coordinator may start the lane again.
 */
export interface LaneOwnerStop {
  readonly state: "stopping" | "stopped";
  readonly at: string;
  /** What Loomwright said (data). */
  readonly detail: string;
  readonly held?: boolean;
}

/**
 * D184: a lane Loomwright put off (`kernel/src/loomwright/lane-tries.ts`). `item`: `retried` (`retried_as`, the newest
 * later lane, has it), `waiting` (to be tried again), `done` / `dropped` (checked off with no later lane) or `ended` (the
 * run is over). `reason` is one plain sentence that may quote file paths (data).
 */
export interface LanePutOff {
  readonly item: "retried" | "waiting" | "done" | "dropped" | "ended";
  readonly retried_as: string | null;
  readonly reason: string;
}

/** D179: Loomwright's `end` of one lane. `outcome` null: one Studio does not know, shown by `reason`. */
export interface LaneEnd {
  readonly outcome: "deferred" | "stopped" | "failed" | "superseded" | null;
  /** The gate or state that ended it (`AUT-OVERLAP`, `LP-SCOPE`, `AUT-DRIFT`, `no_pr_stop`, `pr_closed`, `owner_stop`, …). */
  readonly reason_code: string | null;
  readonly reason: string | null;
  /** The lanes it clashed with and their PRs, the shared files (at most 20 of `paths_total`), and whether the clash cleared. */
  readonly blocker: { readonly lanes: readonly { readonly lane: string; readonly pr: string | null }[]; readonly paths: readonly string[]; readonly paths_total: number; readonly cleared: boolean } | null;
  /** `requeued` (lane: the newest later lane on it, null while none started), `done_by` (lane and PR), `dropped`. */
  readonly item_fate: { readonly state: "requeued" | "done_by" | "dropped"; readonly lane: string | null; readonly pr: string | null } | null;
  readonly clears_when: string | null;
}

/** D174: the lane's PR moved since it parked: the head it parked on and the head on GitHub now (full shas). */
export interface LaneRecheck {
  readonly pr: string;
  readonly parked_sha: string;
  readonly head_sha: string;
}

/** D174: the lane's newest owner Re-check: when, whether Loomwright took it, and its line or why not. */
export interface LaneRecheckLast {
  readonly at: string;
  readonly ok: boolean;
  readonly said: string;
  readonly parked_sha: string;
  readonly head_sha: string;
}

/**
 * D163: Loomwright's network state of a lane: `retrying` — it is re-draining now; `waiting` — parked, Loomwright retries
 * on its own when GitHub answers; `exhausted` — parked, its automatic retries are used up. `step` and `error` are
 * Loomwright's words for the GitHub call that failed.
 */
export interface LaneNetwork {
  readonly state: "retrying" | "waiting" | "exhausted";
  readonly used: number;
  readonly max: number;
  readonly step: string | null;
  readonly error: string | null;
}

/** D118: who acts next on a lane. */
export interface LaneNext {
  readonly who: "loomwright" | "coordinator" | "owner" | "none";
  readonly words: string;
}

/** D118: one slot of Loomwright's last lane fill that runs no lane (`lane-status --json` `fill.slots[]`). */
export interface LaneFillSlot {
  readonly slot: number;
  readonly kind: string;
  readonly text: string;
  readonly fixable: boolean;
  readonly fix: string | null;
  readonly item: string | null;
  readonly lane: string | null;
}

/** D118: Loomwright's last lane fill: running K of N lanes, and why each other slot runs none. */
export interface LaneFill {
  readonly at: string | null;
  readonly running: number;
  readonly max: number;
  readonly slots: readonly LaneFillSlot[];
}

/** D173: one plain-words group of a run's unchecked Queue items. */
export interface LanePoolGroup {
  readonly key: string;
  readonly words: string;
  readonly count: number;
}

/** D173: the lane pool now: lanes running from the live lane states, Loomwright's plan slots that still hold, the queue grouped. */
export interface LanePool {
  readonly running: number;
  readonly max: number | null;
  readonly plan_at: string | null;
  readonly slots: readonly LaneFillSlot[];
  readonly dropped: number;
  readonly queue: { readonly left: number; readonly groups: readonly LanePoolGroup[] } | null;
}

/**
 * Why "Tell this lane" is on or off for one lane. `ready`: parked, and the note starts it again. `ready_working`: working,
 * and the note waits for its next step. `starting`: started again, not working yet. `working`: working, on a Loomwright
 * that takes no note for a working lane.
 */
export type LaneTellState = "ready" | "ready_working" | "needs_loomwright" | "working" | "starting" | "waiting_question" | "closed";

/** One note of the owner's to a lane, as Loomwright reports it. */
export interface LaneOwnerNote {
  readonly id: string;
  /** The words, for a note sent from Studio; null for any other (Loomwright reports no text). */
  readonly text: string | null;
  readonly queued_at: string | null;
  /** `read`: handed to the lane, never that it did what was asked. `closed_unread`: the lane ended before reading it. */
  readonly state: "waiting" | "read" | "closed_unread";
  readonly read_at: string | null;
  readonly closed_at: string | null;
  /** Whether Loomwright's merge gate waits for it: the lane's own PR won't merge while true. */
  readonly holds_merge: boolean;
}

export interface LanePageView {
  readonly lane_run: number;
  readonly parent_run_id: string;
  readonly coordinator_session: number;
  readonly agent: string;
  readonly settled: boolean;
  readonly counts: { readonly total: number; readonly running: number; readonly waiting: number; readonly done: number; /** D168: finished, waiting for close-out; absent from an older kernel. */ readonly closing?: number; readonly abandoned: number; readonly stopped: number; /** D184: of the abandoned, put off and tried again by a later lane; absent for none. */ readonly retried?: number; /** D184: of the abandoned, put off with no later lane yet; absent for none. */ readonly deferred?: number } | null;
  readonly generated_at: string | null;
  readonly run_started_at: string | null;
  readonly lanes: readonly LaneDetail[];
  /** D118: `per_pr` (Loomwright's `wave_mode: off`: each lane's PR merges on its own), `wave`, or null when unread. */
  readonly mode?: "wave" | "per_pr" | null;
  /** D118: Loomwright's last lane fill, or null when Loomwright reports none (an older install, or no fill recorded yet). */
  readonly fill?: LaneFill | null;
  /** D173: the pool led by the live lane states; absent from an older kernel (the page then shows `fill` as before). */
  readonly pool?: LanePool | null;
  readonly read_error: string | null;
  /**
   * Whether the kernel read where each lane stands now (its lane table, each lane's process and inbox). False when that
   * read failed (for example `ps` timed out under load): every `kernel_state` is then null, never a guessed "stopped".
   */
  readonly lane_states_read: boolean;
  /**
   * D175: the run's lanes at once as Loomwright reads it now and whether the owner's Change is offered (Loomwright's
   * `automate-lane-parallel`), with why not; absent from an older kernel, null when the count is unread.
   */
  readonly lanes_at_once?: LanesAtOnce | null;
  /** D175: the owner's newest Change of the count and its outcome; absent from an older kernel. */
  readonly lanes_at_once_last?: LanesAtOnceLast | null;
}

export interface LanePageResponse {
  readonly workspace_id: number;
  readonly run: LanePageView;
}

/** The owner's Stop on one lane: Loomwright's `lane-remove --stop` through the kernel's `stopLane`. Owner-only. */
export interface LaneStopBody {
  readonly parent_run_id: string;
  readonly lane: string;
}

/** The owner's note to one parked lane: Loomwright's `lane-launch --resume-run --owner-note-file`. Owner-only. */
export interface LaneTellBody {
  readonly parent_run_id: string;
  readonly lane: string;
  /** Plain text, not blank, at most 8 KiB of UTF-8. */
  readonly note: string;
  /**
   * D116: the app's id for this note (8 to 64 letters, digits or dashes), one per note the owner writes. The kernel
   * never queues one id twice: a second send waits for a launch still running for it, or answers with the note it queued.
   */
  readonly client_note_id?: string;
}

/** D116: which lane a client note id was sent to. */
export interface LaneTellStatusQuery {
  readonly parent_run_id: string;
  readonly lane: string;
}

/**
 * D116: where one note the app sent stands. `pending`: its launch runs now. `sent`: Loomwright queued it. `not_sent`: its
 * last launch was refused or failed. `none`: the kernel never took it, or refused it before any launch.
 */
export type LaneTellStatusResponse = { readonly client_note_id: string } & (
  | { readonly state: "pending" }
  | { readonly state: "sent"; readonly note_id: string; readonly line: string }
  | { readonly state: "not_sent"; readonly error: string; readonly message: string; readonly line: string }
  | { readonly state: "none" }
);

/**
 * D156: the owner's one-shot relaunch of one stalled lane with Loomwright's test-integrity guard off: the resume its
 * Loomwright reason names (`continue` = `lane-launch --continue`, `resume_run` = `--resume-run`), with the opt-out in
 * that one launch's env only.
 */
export interface LaneGuardOffResponse {
  readonly ok: true;
  readonly form: "continue" | "resume_run";
  /** Loomwright's `lane-launch: launched <lane> …` line. */
  readonly line: string;
}

/** D175: a live run's lanes at once and whether the owner's Change is offered (2..10), with why not. */
export interface LanesAtOnce {
  readonly value: number;
  readonly changeable: boolean;
  readonly why: string | null;
  readonly min: number;
  readonly max: number;
}

/** D175: the owner's newest Change of a run's lanes at once: when, whether Loomwright took it, and its words or why not. */
export interface LanesAtOnceLast {
  readonly at: string;
  readonly ok: boolean;
  readonly from: number | null;
  readonly to: number;
  readonly said: string;
}

/** `POST …/lanes/parallel`: the owner's Change. 403 from a session. */
export interface LaneParallelBody {
  readonly parent_run_id: string;
  readonly lanes: number;
}

/** D175: Loomwright changed the count (or it was already that): its line, and whether a raise resumed the coordinator. */
export interface LaneParallelResponse {
  readonly ok: true;
  readonly line: string;
  readonly from: number | null;
  readonly to: number;
  readonly effect: "raised" | "lowered" | "unchanged";
  readonly wake: string | null;
}

/** D174: the owner's Re-check of a lane's moved PR: Loomwright's declared re-drain started. */
export interface LaneRecheckResponse {
  readonly ok: true;
  /** Loomwright's `lane-launch: launched <lane> …` line. */
  readonly line: string;
  readonly parked_sha: string;
  readonly head_sha: string;
}

/** D163: the owner's Retry of a lane parked on the network: Loomwright's own resume, which re-drains it once. */
export interface LaneNetworkRetryResponse {
  readonly ok: true;
  /** Loomwright's `lane-launch: launched <lane> …` line. */
  readonly line: string;
}

/** D156: a lane's newest relaunch with the test-integrity guard off: when, that the owner chose it, and which resume ran. */
export interface LaneGuardOff {
  readonly at: string;
  readonly by: "owner";
  /** D156's manual relaunch (`continue`, `resume_run`), or D158's answer to Loomwright's AUT-OPTOUT question (`aut_optout`). */
  readonly form: "continue" | "resume_run" | "aut_optout";
  /** D158: Loomwright kept the answer until the run's load allows the relaunch. */
  readonly kept?: boolean;
}

export interface LaneTellResponse {
  readonly ok: true;
  /** Loomwright's id for the queued note. */
  readonly note_id: string;
  /** Loomwright's own line: `lane-launch: NOTE_QUEUED — …` (it resumed the lane) or `lane-note: NOTE_QUEUED — …` (the lane was working). */
  readonly line: string;
}

/**
 * D123: the owner's Continue on one stalled lane: one wake of the run's coordinator, which continues the lane as
 * Loomwright's protocol says. `already_queued`: a resume of the run was already waiting, so nothing new was queued.
 * On a lane the owner stopped it releases that stop first, and may start the lane itself: `started`, or `waiting` for
 * the machine to have room, when Loomwright starts it.
 */
export type LaneContinueResponse =
  | { readonly ok: true; readonly outcome: "queued" | "already_queued"; readonly queue_id: number; readonly lane: string }
  | { readonly ok: true; readonly outcome: "started" | "waiting"; readonly lane: string };

/** D123: for a lane Loomwright reads `stalled` or `died`: whether Continue acts now (`ready`), or what will move it instead. */
export interface LaneContinueState {
  readonly state: "ready" | "coming";
  readonly why: string | null;
}

export interface LaneStopResponse {
  readonly ok: true;
  readonly outcome: { readonly lane: string; readonly outcome: "removed" | "stopped" | "term_sent" | "not_running" | "failed"; readonly detail: string };
  /** Whether the lane stays stopped until the owner continues it, or why it may be started again; null once it is removed. Absent from an older kernel. */
  readonly hold?: { readonly held: true } | { readonly held: false; readonly why: string } | null;
}

/** One lane session (`lane_sessions`), nested under its coordinator on the Sessions page. */
export interface LaneSessionRow {
  readonly claude_session: string;
  readonly coordinator_session: number;
  readonly lane_run: number;
  readonly parent_run_id: string;
  readonly lane: string;
  /** `lane` or `phase:<launch-pad|supervisor|drain>`. */
  readonly source: string;
  readonly api_key_source: string | null;
  readonly seen_at: string;
  /** The saved workspace whose checkout the run is in, for a link to its Lanes page; null when none is saved. */
  readonly workspace_id: number | null;
}

export interface LaneSessionsResponse {
  readonly sessions: readonly LaneSessionRow[];
}

export interface LaneSessionLogResponse {
  readonly session: LaneSessionRow;
  readonly lines: readonly LaneLogLine[];
  /** The log is longer than the end that was read. */
  readonly cut: boolean;
}

/**
 * lq3 (D57): a project's question routing. `allowed_kinds` are Loomwright gate-catalog codes the active install marks
 * policy-answerable, or `run_stop_question`. D100: there is no per-run answer cap; a kernel before it took `answer_cap` (null for no limit).
 * Owner-only: the API server refuses
 * the PUT to a kernel-started session (`403 session_refused`).
 */
export interface ProjectQuestionSettingsBody {
  readonly allowed_kinds: readonly string[];
  /** D65: the owner's auto mode. Absent keeps the saved value (off for a new project). Sent only to a kernel that reports it. */
  readonly auto_mode?: boolean;
}

/** How a saved kind reads against the active catalog now. */
export type QuestionKindState = "selectable" | "human_only" | "policy_exempt" | "unknown" | "catalog_unreadable";

/** One kind of question in Loomwright's catalog. */
export interface QuestionCatalogCode {
  readonly code: string;
  readonly policy: string;
  readonly labels: readonly string[];
  /** D203: what the question is about, in Loomwright's own words; empty when it gives none. Absent from an older kernel. */
  readonly purpose?: string;
}

export interface ProjectQuestionSettingsResponse {
  readonly workspace_id: number;
  readonly allowed_kinds: readonly { readonly kind: string; readonly state: QuestionKindState }[];
  readonly set_at: string | null;
  /**
   * D65: auto mode. On, the Manager answers every run question (Loomwright's human-only codes and a coordinator's own
   * questions included) and hands the owner only a risky one or a diversion; approval cards stay the owner's. Off by
   * default. Absent from an older kernel.
   */
  readonly auto_mode?: boolean;
  /** True while no settings are saved or the list is empty (and auto mode is off): every question stays the owner's. An unset cap is no limit (D64). */
  readonly answers_nothing: boolean;
  /**
   * The answer tools the project's Manager's own charter does not grant (`[]` when none or no Manager). While any is
   * missing the Manager can't answer or hand a question back, the kernel doesn't wake it, and Wright is asked once to
   * draft the charter change for the owner's approval. Absent from an older kernel.
   */
  readonly manager_grant_missing?: readonly string[];
  /** D206: how many minutes LW Manager waits after "Help me decide" brings its help. Absent from an older kernel. */
  readonly help_hold_minutes?: number;
  /** What the owner may choose now: `run_stop_question` and every policy-answerable catalog code. */
  readonly selectable: readonly string[];
  readonly catalog:
    | { readonly version: string; readonly codes: readonly QuestionCatalogCode[] }
    | { readonly error: string };
}

/** D70: where the one Studio-wide "Watch this machine" switch stands. */
export type MachineWatchState = "off" | "awaiting_approval" | "watching";

/**
 * D70: the one Studio-wide "Watch this machine" switch, naming one crew member as the watcher. Naming it grants no
 * tool: Wright drafts the watcher's charter change (adding `tool`), which the owner approves in Approvals
 * (`pending_approval`); only then is the watcher woken, once per crossing of the owner's hold rule (`rule`; null: no
 * rule, no wakes), whatever the number of projects.
 */
export interface MachineWatchResponse {
  readonly enabled: boolean;
  readonly watcher: string | null;
  readonly set_at: string | null;
  readonly state: MachineWatchState;
  readonly granted: boolean;
  readonly tool: string;
  readonly pending_approval: number | null;
  /**
   * Crew members other than the watcher that still hold the tool (`holds`: each removal waits for the owner), or for
   * which a change adding it is pending (`holds: false`: the owner should deny it). None is woken for the machine.
   */
  readonly holders: readonly { readonly agent: string; readonly holds: boolean; readonly pending_approval: number | null }[];
  readonly rule: string | null;
  readonly crossing: { readonly at: string; readonly latched: boolean } | null;
}

/** The owner's write: the crew member to watch, or null for off. */
export interface MachineWatchBody {
  readonly watcher: string | null;
}

/** D217: one thing the owner can let Wright see beyond its tool list: `live_work`, and (D219) `open_screens`. */
export interface WrightAccessState {
  readonly access: string;
  readonly given: boolean;
  readonly changed_at: string | null;
  /** The card in Approvals that asks for it now, or null. */
  readonly waiting_approval: number | null;
  /** The owner said "Not now" or took it back: Wright does not ask again. */
  readonly refused: boolean;
}

/** `GET` and `PUT /wright/access`. */
export interface WrightAccessResponse {
  readonly access: readonly WrightAccessState[];
}

/** The owner's switch. A session is refused. */
export interface WrightAccessBody {
  readonly access: "live_work" | "open_screens";
  readonly given: boolean;
}

/** D235: `GET` and `PUT /fence`, and the write's body: the fence around Studio's saved keys. A session's write is refused. */
export interface FenceResponse {
  readonly sessions: "on" | "off";
}

/** One answer the project's Manager gave (a `run_question_answered` event), newest first. */
export interface ManagerAnswer {
  readonly id: number;
  readonly at: string;
  readonly by: string;
  readonly kind: string;
  readonly workspace_id: number;
  readonly run_id: string;
  readonly session: number;
  readonly approval_id?: number;
  readonly question: string;
  readonly answer: string;
  readonly citations: readonly { readonly file: string; readonly quote: string }[];
  /** D65: `auto` for an answer given in auto mode, `allowed` under the allowed list. Absent from an older kernel. */
  readonly mode?: "auto" | "allowed";
  /** D65: the Manager's reason (required for an abandon, delete, dismiss or waive answer in auto mode). Untrusted text. */
  readonly reason?: string;
  /** D65: a waive's check to run after the merge, and its tracked follow-up task. */
  readonly post_merge_validation?: string;
  readonly follow_up_task?: number;
  /** D83: how this answer stands to each earlier answer in the run on the same gate and lane (`same` or `unrelated`; a `differs` answer is held for the owner, never recorded here). */
  readonly prior_answers?: readonly { readonly id: number; readonly stance: "same" | "differs" | "unrelated"; readonly why?: string }[];
}

/** lq5: the Manager's newest "run next" suggestion for one queued run (a `run_next_suggested` event). The order is the owner's. */
export interface ManagerSuggestion {
  readonly id: number;
  readonly at: string;
  readonly by: string;
  readonly workspace_id: number;
  readonly queue_id: number;
  /** The Manager's words: untrusted, shown as text. */
  readonly reason: string;
}

/** D203: one page of answers: `limit` (1 to 100; 100 when absent), and `before`, the id of the oldest answer already shown. */
export interface ManagerAnswersQuery {
  readonly limit?: string;
  readonly before?: string;
}

export interface ManagerAnswersResponse {
  readonly workspace_id: number;
  readonly answers: readonly ManagerAnswer[];
  /** D203: every answer there is, not only this page's. Absent from an older kernel. */
  readonly total?: number;
  /** D203: when the first was given; null with none. */
  readonly first_at?: string | null;
  /** D203: how many questions the Manager handed back to the owner. */
  readonly handed?: number;
  /** lq5: newest per queued run, newest first. Absent from an lq3 kernel. */
  readonly suggestions?: readonly ManagerSuggestion[];
}

export type RouteKey = keyof ContractRouteMap;

// ---- D70: System health (read-only) ------------------------------------------------------
// Mirrors `kernel/src/health/types.ts`. Numbers and facts only: no threshold ships (invariant 1), so nothing here is
// a verdict. Loomwright's own admission state is Loomwright's, shown as its behaviour.

export type HealthMemoryPressure = "normal" | "warn" | "critical";

export type HealthProcessOwner =
  | { readonly kind: "studio_session"; readonly session_id: number; readonly agent: string | null }
  | { readonly kind: "lane"; readonly checkout: string; readonly run_id: string; readonly lane: string }
  | { readonly kind: "checkout"; readonly checkout: string; readonly worktree: string | null }
  | { readonly kind: "loomwright"; readonly detail: string }
  | { readonly kind: "host_session" }
  /** Studio itself: its kernel daemon, or the app and its Electron helpers (never offered a kill). */
  | { readonly kind: "studio"; readonly part: "kernel" | "app" }
  | { readonly kind: "other" };

export interface HealthProcess {
  readonly pid: number;
  readonly ppid: number;
  readonly started_at: IsoTime;
  readonly age_s: number;
  readonly cpu_pct: number;
  readonly rss_mb: number;
  readonly command: string;
  readonly cmd_hash: string;
  readonly cwd: string | null;
  readonly owner: HealthProcessOwner;
  readonly session_on_chain: boolean;
  readonly kill: { readonly offered: boolean; readonly why: string };
}

export interface HealthDisk {
  readonly mount: string;
  readonly holds: readonly string[];
  readonly free_mb: number;
  readonly total_mb: number;
  /** What is used, by Linux's own count: total less free is more, because Linux keeps a part back. Only from Studio's Linux on Windows; absent when not read, then it is "Not known". */
  readonly used_mb?: number;
}

/** The whole computer's figures, given by Windows. A figure it does not know is null. Mirrors `ComputerReading` in `kernel/src/health/types.ts`. */
export interface HealthComputer {
  readonly at: IsoTime;
  /** 0 to 100. */
  readonly cpu_percent: number | null;
  readonly memory_total_mb: number;
  readonly memory_free_mb: number | null;
  /** Windows' own word that memory is short. */
  readonly memory_low: boolean | null;
  readonly disks: readonly { readonly name: string; readonly free_mb: number; readonly total_mb: number }[];
}

export interface HealthReading {
  readonly schema_version: 1;
  readonly at: IsoTime;
  readonly source: "loomwright" | "kernel";
  readonly fallback_reason: string | null;
  readonly loomwright: {
    readonly status: "ok" | "absent" | "error";
    readonly version: string | null;
    readonly machine_health: boolean;
    readonly hold: boolean;
    readonly message: string | null;
  };
  readonly load: { readonly one: number; readonly five: number; readonly fifteen: number } | null;
  readonly cpus: number;
  readonly memory: {
    readonly total_mb: number;
    /** The memory in use, from the kernel's own read: apps + wired + compressed. Null when not read. Absent from a kernel older than this field. */
    readonly use?: { readonly used_mb: number; readonly app_mb: number; readonly wired_mb: number; readonly compressed_mb: number } | null;
    readonly free_mb: number | null;
    /** What the OS can hand out without swapping; null when not reported. Absent from a kernel older than this field. */
    readonly available_mb?: number | null;
    /** macOS compressor memory; null when not reported. Absent from a kernel older than this field. */
    readonly compressed_mb?: number | null;
    readonly pressure: HealthMemoryPressure | null;
    readonly swap_used_mb: number | null;
    readonly swap_total_mb: number | null;
  };
  readonly disks: readonly HealthDisk[];
  readonly processes: readonly HealthProcess[];
  readonly processes_note: string | null;
  readonly admission: {
    readonly state: string;
    readonly reason: string | null;
    /** The one-minute load Loomwright counts as busy, and as overloaded; null when it gave none. Absent from a kernel older than these fields. */
    readonly busy_at?: number | null;
    readonly overloaded_at?: number | null;
  } | null;
  /** Loomwright's own warnings, in its words (D70 ruling 2: low free disk warns at Loomwright's level). Studio ships none. */
  readonly warnings: readonly string[];
  /** The whole PC, by Windows' word, where the rest of this reading is only Studio's Linux (D238); null when not known. Absent on the Mac. */
  readonly computer?: HealthComputer | null;
}

/** A kill card's state: `outcome` is null until the kernel settles it. Mirrors `kernel/src/health/kill.ts`. */
export type HealthKillOutcome = "terminated" | "killed" | "gone" | "changed" | "not_offered" | "denied" | "signal_failed";

export interface HealthKillRecord {
  readonly approval_id: number;
  readonly pid: number;
  readonly status: string;
  readonly outcome: HealthKillOutcome | null;
  readonly text: string | null;
  /** The name of a process that was asked about because it looks stuck. */
  readonly stuck?: string;
}

/** One linked parallel run and its hold, as Loomwright's `automate-hold.sh status --json` reads it. Mirrors `kernel/src/health/hold.ts`. */
export interface HealthHoldRun {
  readonly lane_run: number;
  readonly checkout: string;
  readonly run_id: string;
  readonly run_file: string;
  /** null: not held. Absent: Loomwright's status could not be read (`status_note` says why). */
  readonly hold?: { readonly state: string; readonly by: string | null; readonly since: string | null; readonly reason: string | null } | null;
  readonly status_note: string | null;
}

/** `GET /health`. `holds` is empty unless the active Loomwright has `automate-hold.sh`. */
/** How old the served reading is (D70): the kernel serves the last good reading at once while it takes a newer one. */
export interface HealthFreshness {
  /** Seconds since the served reading was finished. */
  readonly age_s: number;
  /** A newer reading is being taken now. */
  readonly refreshing: boolean;
  /** Why the newest reading did not replace this one (machine-health.sh failed or timed out), or null. */
  readonly note: string | null;
}

export interface HealthResponse {
  readonly health: HealthReading;
  /** Absent from a kernel older than the single sampler. */
  readonly freshness?: HealthFreshness;
  readonly kills?: readonly HealthKillRecord[];
  readonly holds?: readonly HealthHoldRun[];
}

/** What started a group (D227): proven from what started what, else `ended` or `unknown`, never guessed. */
export type HealthGroupStarter =
  | { readonly kind: "studio_session"; readonly session_id: number; readonly agent: string | null }
  /** `title` is null when Claude Code's own session file gave none: then the folder names it. */
  | { readonly kind: "claude_session"; readonly pid: number; readonly title: string | null; readonly folder: string | null; readonly lane: { readonly run_id: string; readonly lane: string } | null }
  | { readonly kind: "studio" }
  | { readonly kind: "app"; readonly name: string }
  | { readonly kind: "ended" }
  | { readonly kind: "unknown" };

export interface HealthGroupMember {
  readonly pid: number;
  readonly started_at: IsoTime;
  /** Its app's, program's or script's file name; never another argument. */
  readonly name: string;
  readonly cpu_pct: number;
  readonly memory_mb: number;
}

export interface HealthGroup {
  /** The same group keeps its key from one reading to the next. */
  readonly key: string;
  readonly kind: "tests" | "session" | "studio" | "app" | "program";
  readonly name: string;
  /** How many test runs (`kind: "tests"`), else null. */
  readonly runs: number | null;
  readonly count: number;
  readonly cpu_pct: number;
  readonly memory_mb: number;
  /** `resident`: from `ps`, which misses compressed memory; `mixed`: some of each. */
  readonly memory_from: "system" | "resident" | "mixed";
  readonly age_s: number;
  readonly started_by: HealthGroupStarter;
  /** Empty when not looked up or not known. */
  readonly folders: readonly string[];
  /** The heaviest by CPU; `count` is all of them. */
  readonly processes: readonly HealthGroupMember[];
}

/** A process that looks stuck (D303): all three of D227's conditions hold. Mirrors `kernel/src/health/groups.ts`. */
export interface HealthStuckProcess {
  readonly pid: number;
  readonly started_at: IsoTime;
  readonly name: string;
  /** The test tool it belongs to, or null. */
  readonly test: string | null;
  /** The program that started it still runs, but what started that one has ended. */
  readonly under_another: boolean;
  /** How long it was busy without a break while the kernel watched, and the CPU time it used in that time. */
  readonly busy_s: number;
  readonly cpu_s: number;
  /** `busy_s` goes back to the process's own start. */
  readonly from_start: boolean;
  readonly folder: string | null;
  /** The key of its group. */
  readonly group: string;
  /** With `pid` and `started_at`, which process a stop is for. Absent, as `kill`, on a kernel that can't stop one. */
  readonly cmd_hash?: string;
  /** Whether the owner may ask to stop it, or why not. */
  readonly kill?: { readonly offered: boolean; readonly why: string };
}

/** `GET` and `PUT /health/stuck` (D303): the owner's minutes before a process looks stuck. `PUT` is the owner's only. */
export interface HealthStuckResponse {
  readonly stuck: { readonly after_min: number; readonly state: "set" | "unset" | "invalid" };
}

/** 5 to 240 whole minutes, or null for the default. */
export interface HealthStuckBody {
  readonly after_min: number | null;
}

/** `GET /health/groups` (D227): the processes in groups. Its own read, taken only when asked. Mirrors `kernel/src/health/groups.ts`. */
export interface HealthGroupsResponse {
  readonly groups: {
    readonly schema_version: 1;
    readonly at: IsoTime;
    readonly groups: readonly HealthGroup[];
    readonly rest: { readonly count: number; readonly cpu_pct: number; readonly memory_mb: number };
    /** Absent on a kernel without it. `can_tell` false: the list then says nothing. `count` is all, `processes` the longest busy. */
    readonly stuck?: { readonly after_min: number; readonly can_tell: boolean; readonly count: number; readonly processes: readonly HealthStuckProcess[] };
    /** Why there are no groups, or null. */
    readonly note: string | null;
  };
  readonly freshness: HealthFreshness;
}

/** `POST /health/kill`: the owner's ask, with the identity `GET /health` gave. 403 from a session, 409 `gone`/`changed`/`not_offered` after the kernel's re-check. */
export interface HealthKillBody {
  readonly pid: number;
  readonly started_at: IsoTime;
  readonly cmd_hash: string;
  /** For a process that looks stuck, not a leftover in a saved project. */
  readonly stuck?: true;
}

export interface HealthKillResponse {
  readonly approval_id: number;
  readonly deduped: boolean;
}

/** A storage row of the Optimise list. `janitor`: the Cleanup section's janitor rows clear it; `report`: nothing in Studio does. */
export interface HealthStorageRow {
  readonly id: string;
  readonly what: string;
  readonly path: string;
  readonly size_mb: number | null;
  readonly action: "report" | "janitor";
  readonly why: string;
  /** The saved workspace a checkout row belongs to: its Cleanup section is `#/loomwright/<id>/cleanup`. */
  readonly workspace_id: number | null;
}

/** `GET /health/storage`: measured on demand (cached five minutes; `?fresh=1` re-measures). */
export interface HealthStorageResponse {
  readonly storage: { readonly at: IsoTime; readonly rows: readonly HealthStorageRow[]; readonly total_mb: number };
}

// ---- The disk detail page (D133). Mirrors `kernel/src/health/disk/types.ts` and `kernel/src/health/disk/clean.ts`. ----

export type DiskSectionId = "docker" | "leftovers" | "worktrees" | "caches" | "downloads";
export type DiskKind = "cache" | "docker_image" | "docker_build_cache" | "docker_container" | "docker_volume" | "leftover" | "worktree" | "user_data" | "system_temp";
export type DiskSafety = "safe" | "caution" | "risky";

export interface DiskRow {
  readonly id: string;
  readonly what: string;
  readonly path: string | null;
  readonly size_mb: number | null;
  readonly kind: DiskKind;
  readonly why: string;
  readonly facts: readonly string[];
  /** The id of the action that cleans it, or null (report only). */
  readonly action: string | null;
  readonly link: { readonly href: string; readonly label: string } | null;
}

export interface DiskAction {
  readonly id: string;
  readonly section: DiskSectionId;
  readonly title: string;
  readonly command: string;
  readonly frees_mb: number | null;
  readonly removes: readonly string[];
  readonly costs: string;
  readonly safety: DiskSafety;
  readonly undo: string;
  /** D71: false when no check can prove the clean loses nothing; shown with its command, report only. */
  readonly offered: boolean;
  /** D71: the no-loss check it passes (and re-runs before it runs), or why it is report only. */
  readonly check: string;
}

export interface DiskSection {
  readonly id: DiskSectionId;
  readonly title: string;
  readonly state: "ok" | "absent" | "unavailable" | "unmeasured";
  readonly at: IsoTime | null;
  readonly took_ms: number | null;
  readonly note: string | null;
  readonly rows: readonly DiskRow[];
  readonly actions: readonly DiskAction[];
  readonly total_mb: number;
}

export type DiskCleanOutcome = "done" | "failed" | "denied" | "refused" | "changed" | "interrupted";

export interface DiskCleanRecord {
  readonly approval_id: number;
  readonly action_id: string;
  readonly title: string;
  readonly status: string;
  readonly outcome: DiskCleanOutcome | null;
  readonly text: string | null;
}

/** `GET /health/disk`: each section's last measurement, at once; only the cheap ones are measured by the first read. */
export interface DiskResponse {
  readonly sections: readonly DiskSection[];
  readonly measuring: readonly DiskSectionId[];
  readonly cleans: readonly DiskCleanRecord[];
}

export interface DiskMeasureBody {
  readonly section: DiskSectionId;
}
export interface DiskMeasureResponse {
  readonly measuring: true;
}

/** `POST /health/disk/clean`: the owner's ask for one cleanup; 403 from a session, 409 not_offered | refused. */
export interface DiskCleanBody {
  readonly action: string;
}
export interface DiskCleanResponse {
  readonly approval_id: number;
  readonly deduped: boolean;
}

/** `POST /health/hold`: the owner's Hold or Release of one linked run. 403 from a session, 409 without automate-hold.sh or on Loomwright's refusal. */
export interface HealthHoldBody {
  readonly lane_run: number;
  readonly verb: "hold" | "release";
  readonly reason?: string;
}

export interface HealthHoldResponse {
  readonly output: string;
}

export interface HealthSummary {
  readonly at: IsoTime;
  readonly load1: number | null;
  readonly cpus: number;
  readonly swap_used_mb: number | null;
  readonly pressure: HealthMemoryPressure | null;
  /** Loomwright's warnings (`HealthReading.warnings`); the kernel always sends the array, empty when there are none. */
  readonly warnings: readonly string[];
}

/** `GET /health/summary`: the Dock's numbers. */
export interface HealthSummaryResponse {
  readonly summary: HealthSummary;
  readonly freshness?: HealthFreshness;
}

// ---- Phase 8 item 17: summarize a thread, start fresh from its summary, rename it -------
// `:thread` is a thread id (its first message's id). Summarize and start-fresh each queue
// one owner message (source `ask`); rename only stores the owner's title. None starts a
// session itself.

/** `POST /threads/:agent/:thread/summarize`: the queued summary request; its reply becomes `file`. */
export interface ThreadSummarizeResponse {
  readonly message_id: number;
  readonly queue_id: number;
  readonly thread: number;
  /** `memory/<agent>/threads/<thread>.md`, relative to the data dir. */
  readonly file: string;
}

/** `GET /threads/:agent/:thread/summary`: the summary file as it is on disk now (owner-editable markdown, untrusted text). */
export interface ThreadSummaryResponse {
  readonly thread: number;
  readonly file: string;
  readonly text: string;
  /** `null` when the whole file is in `text`. */
  readonly truncated: { readonly chars_cut: number; readonly at_least: boolean } | null;
}

/** `POST /threads/:agent/:thread/start-fresh`: `summary` (the owner's edit) is written back to the file; `text` is the new thread's first message. */
export interface ThreadStartFreshBody {
  readonly summary?: string;
  readonly text?: string;
}

export interface ThreadStartFreshResponse {
  readonly message_id: number;
  readonly queue_id: number;
  /** The new thread's id (its first message's). */
  readonly thread: number;
  /** The thread it was started fresh from (now marked summarized into `thread`). */
  readonly from: number;
  readonly file: string;
}

/** `POST /threads/:agent/:thread/rename`: the owner's title for the thread (one line, at most 80 characters), or `null` to clear it back to the derived title. */
export interface ThreadRenameBody {
  readonly title: string | null;
}

export interface ThreadRenameResponse {
  readonly thread: number;
  /** The thread's title now: the rename, or the derived title once cleared. */
  readonly title: string;
  readonly renamed: boolean;
}

// ---- Phase 8 item 18c: saved workspaces --------------------------------------------------
// The owner's one list of repo folders (`saved_workspaces`), kept by the kernel. Only these
// owner routes (bearer token) write it: no session tool and no `studio` subcommand does. Every
// `GET` re-reads each folder, so `state` is now, never cached.

/**
 * What re-reading a saved folder found: `ready` (a git checkout whose remotes were read), `missing`
 * (the folder or its `.git` is gone: moved, renamed or deleted) or `unreadable` (a read failed,
 * `EACCES`/`EPERM`). Only `ready` is a folder a crew member can use.
 */
export type SavedWorkspaceState = "ready" | "missing" | "unreadable";

/** Why a project isn't in Studio's Linux (D267). `taken`: something else is in its folder. `git`: git stopped. */
export type ProjectCopyStop = "no_access" | "offline" | "space" | "taken" | "git";

/** One project GitHub lets Studio see, on a Windows PC: whether Studio's own copy of it is here (D267). */
export type ProjectCopy =
  | { readonly repo: string; readonly state: "none" | "done" }
  /** `percent`: git's own. `mb`: what has come so far. Nobody knows the whole before the end. */
  | { readonly repo: string; readonly state: "copying"; readonly percent: number; readonly mb: number }
  /** `said`: git's last words. Untrusted text. */
  | { readonly repo: string; readonly state: "failed"; readonly why: ProjectCopyStop; readonly at: IsoTime; readonly said?: string };

/** `GET /workspaces/copies`. On a Mac, and with no GitHub connection, `connected` is false and there are none. */
export interface ProjectCopiesResponse {
  readonly connected: boolean;
  readonly projects: readonly ProjectCopy[];
}

/** `POST /workspaces/copies` (202; 409 `not_here`, `kill_switch_engaged`; 404 `repo_not_reached`) and `…/stop` (200). */
export interface ProjectCopyBody {
  readonly repo: string;
}

export interface ProjectCopyResponse {
  readonly project: ProjectCopy;
}

/** One saved workspace. */
export interface SavedWorkspace {
  readonly id: number;
  /** Absolute, with symlinks resolved; show it from `~` through `formatHomePath`. */
  readonly path: string;
  /** The first GitHub remote (`owner/repo`) when it was saved; `null` when it had none (never matched by a lookup). */
  readonly repo: string | null;
  readonly added_at: IsoTime;
  readonly last_used_at: IsoTime;
  readonly state: SavedWorkspaceState;
}

/** `GET /workspaces?repo=<owner>/<repo>`: the lookup (400 `invalid_input` when `repo` is not `<owner>/<repo>`). Without it, every row. */
export interface SavedWorkspacesQuery {
  readonly repo?: string;
}

/**
 * `GET /workspaces`: most recently used first. With `repo`: the rows whose remotes, read now, name it
 * (case-insensitive), plus the rows saved with it that now read `missing` or `unreadable`.
 */
export interface SavedWorkspacesResponse {
  readonly workspaces: readonly SavedWorkspace[];
}

/**
 * `POST /workspaces`: save a folder, or touch it (last used = now) when it is already saved. Refused
 * (400) before anything is written: `invalid_input` (not an absolute path), `protected_folder`
 * (inside `~/Documents`, `~/Desktop`, `~/Downloads` or iCloud Drive, D31; `message` says why in plain
 * words), `not_checkout` (missing, or not a git checkout) or `unreadable` (a read failed).
 */
export interface SaveWorkspaceBody {
  readonly path: string;
}

export interface SaveWorkspaceResponse {
  readonly workspace: SavedWorkspace;
  /** `null`, or (when `workspace.repo` is null) a plain sentence: the folder has no GitHub remote, so it won't be matched to a repo. */
  readonly note: string | null;
}

/** `POST /workspaces/:id/remove`: that row only (404 `not_found` otherwise). No crew member's settings file is read or written. */
export interface RemoveWorkspaceResponse {
  readonly removed: number;
}

/**
 * `POST /workspaces/:id/restore` (D313): the owner's Undo. The removed row is back as it was, under its id, with all its
 * project had. 404 `not_found` (nothing removed has that id); 400 `already_saved`, `folder_changed` or `protected_folder`.
 */
export type RestoreWorkspaceResponse = SaveWorkspaceResponse;

// ---- Phase 8 item 23j: a paused Loomwright run and its Resume ----------------------------
// `kernel/src/gui/paused-runs.ts`. A run that parks (for example `pause_reason: trail_pr_open`
// before it picked an item, so with no PR) is listed from each crew member's workspaces; Resume
// queues the kernel's own resume run for it. A stranded run (23l: its file still reads `running`
// while its run lock has no live holder) is listed the same way, with `stranded: true`. A parallel
// run whose coordinator ended while its lanes go on is listed with `lanes` and `stranded: false`,
// blocked `lanes_running` (Resume, Reply, Retire and Discard all answer 409) until they settle.
// Run-file text (title, pause reason, item, PR) is
// untrusted data: render it as text only.

/**
 * Why a listed paused run can't be resumed now; `null` when Resume is allowed. The same words are the 409 `error`. The
 * kernel names the first that holds, in this order: `discard_running` or `retire_running` (a Discard of the run's
 * checkout, 23s, or a Retire of a run in it, 28c, is running; every run in that checkout reads it), `lanes_running` (a
 * parallel run in the checkout has lanes in flight), `no_kernel_run`,
 * `kill_switch_engaged`, `agent_not_active`, `playbook_not_live`, `run_live`, `resume_queued`, `continuation_queued`,
 * `lock_settling`. A mirror of the kernel's `ResumeBlock` (`kernel/src/gui/paused-runs.ts`).
 */
export type PausedRunBlock = "discard_running" | "retire_running" | "lanes_running" | "no_kernel_run" | "run_live" | "resume_queued" | "continuation_queued" | "playbook_not_live" | "manager_not_assigned" | "agent_not_active" | "kill_switch_engaged" | "lock_settling";

/** One paused run in a crew member's workspace. */
export interface PausedRunView {
  readonly agent: string;
  /** The workspace folder (absolute) the run file is in. */
  readonly checkout: string;
  /** The repo of the kernel run that last drained the checkout; `null` without one. */
  readonly repo: string | null;
  readonly run_id: string;
  readonly title: string;
  readonly pause_reason: string | null;
  readonly item: string | null;
  /** The current item's PR URL, as the run file wrote it (untrusted). */
  readonly pr: string | null;
  /** 23l: the run file still reads `running` but no lock holder is alive and no lane is in flight (its session ended mid-item). */
  readonly stranded: boolean;
  /**
   * A parallel run's lanes in flight (its coordinator ended, they did not): running, waiting on the owner's answer, or
   * resuming from one. `[]` when none. Absent from an older kernel.
   */
  readonly lanes?: readonly { readonly lane: string; readonly state: "running" | "awaiting_input" | "resuming" }[];
  /**
   * Every lane of a parallel run counted by where it stands: in flight (`running`, resuming included, and `waiting` on
   * the owner), `done` (closed out), `closing` (D168: finished, waiting for close-out), `abandoned`, `stopped` (ended
   * with no question and no finished work: parked, stalled or died). `null`
   * for a run with no lane. Absent from an older kernel.
   */
  readonly lane_counts?: { readonly total: number; readonly running: number; readonly waiting: number; readonly done: number; /** D168: finished, waiting for close-out; absent from an older kernel. */ readonly closing?: number; readonly abandoned: number; readonly stopped: number; /** D184: of the abandoned, put off and tried again by a later lane; absent for none. */ readonly retried?: number; /** D184: of the abandoned, put off with no later lane yet; absent for none. */ readonly deferred?: number } | null;
  /**
   * Every lane of a parallel run, in lane order, shown as rows in the run's own card: a lane's own run file (which
   * Loomwright places beside the parent's once the lane converts) is never a run of its own, so it has no Resume or
   * Retire. `state` is the lane's item status (`awaiting_merge`, …) or where it stands (`running`, `stopped`, …); every
   * value is run-file text (untrusted). `[]` for a run with no lane. Absent from an older kernel.
   */
  readonly lane_runs?: readonly { readonly lane: string; readonly run_id: string | null; readonly item: string | null; readonly state: string; readonly pr: string | null; /** D184: the lane was put off, not lost. */ readonly put_off?: LanePutOff; /** D304 */ readonly setup_stop?: RunSetupStop }[];
  /**
   * D97: the lanes neither in flight, done nor abandoned, each with its row's state (`awaiting_merge`, `stopped`, …):
   * parked, waiting on the run's coordinator. With any, the run is a parallel run between its coordinator's turns,
   * never `stranded`. Run-file text (untrusted). Absent from an older kernel.
   */
  readonly parked_lanes?: readonly { readonly lane: string; readonly state: string }[];
  /** The saved Loomwright workspace whose folder is the run's checkout, or `null`. Absent from an older kernel. */
  readonly workspace_id?: number | null;
  readonly blocked: PausedRunBlock | null;
  /**
   * D46: with `blocked: "lock_settling"`, when Loomwright takes back the stopped holder's run lock (ISO 8601), or
   * `null` when the lock's age cannot be read. A lock one of the kernel's own ended sessions left never blocks.
   */
  readonly resume_at: string | null;
  /**
   * The run's newest kernel run session and the last thing it said (model text: untrusted, shown as text), or `null`
   * when the kernel started none for this run id. Absent from an older kernel.
   */
  readonly last_session?: { readonly id: number; readonly status: string; readonly message: string | null } | null;
  /**
   * Why the owner can't reply to `last_session` now, or `null` when a reply would be queued. Unlike `blocked`, the run's
   * own lanes in flight don't block it: a reply continues the run's own coordinator. A held run lock or a live run
   * session reads `run_live`. Absent from an older kernel (the card then reads `blocked`).
   */
  readonly reply_blocked?: PausedRunBlock | null;
  /**
   * D129: where the Tasks board shows the run, as the kernel decided it. `working`: its file reads `running` and its own
   * lanes are in flight with nothing waiting on the owner, so it is a Working card with no Resume, Retire or Discard.
   * `parked`: it waits on the owner, or every lane has settled. Absent from an older kernel: read as `parked`.
   */
  readonly board_column?: "working" | "parked";
  /**
   * D298: only with `pause_reason: claimed_elsewhere`, while every item the run has left is in another run. `items` is
   * the run file's own line (untrusted, render as text only), `more` how many were left out, `state` what the holding
   * runs are doing, the one that needs the owner most first. Absent otherwise and from an older kernel.
   */
  readonly held_elsewhere?: HeldElsewhere;
  /** D304: only while Loomwright stopped the run itself for its setup (a lane's is on its row in `lane_runs`). */
  readonly setup_stop?: RunSetupStop;
  /** D304: the cards in Approvals that answer a setup stop of this run (`lane` null) and of its lanes: each may have its own. */
  readonly setup_cards?: readonly { readonly lane: string | null; readonly card: number }[];
}

/** D298: which run has the items a paused run has left (`kernel/src/automate/held-elsewhere.ts`). */
export interface HeldElsewhere {
  readonly items: readonly { readonly item: string | null; readonly why: string; readonly run_id: string | null }[];
  readonly more: number;
  readonly state: "stopped" | "merge" | "going" | "finished" | "unknown";
}

/** A workspace whose run state could not be read. */
export interface PausedRunUnreadable {
  readonly agent: string;
  readonly checkout: string;
  readonly reason: string;
}

// ---- A project's Manager (lq2, D56) -----------------------------------------------------------------------------
// A mirror of `kernel/src/loomwright/project-crew.ts`. The slot is the owner's: the kernel refuses a write from a
// kernel-started session (`403 session_refused`).

/**
 * Where a project's Manager stands (`managerStatus` in the kernel): `assigned`; `drafting` (Wright has the offer, in
 * chat thread `thread_id` when known); `draft_waiting` (Wright's charter draft is approval `approval_id`); `draft_approved`
 * (the owner approved a drafted crew member that is not assigned yet); `none` (nothing under way; `last_offer` says
 * whether the last draft was denied).
 */
export type ProjectManagerStatus =
  | { readonly state: "assigned"; readonly manager: string; readonly set_at: string }
  | { readonly state: "drafting"; readonly offer_queue_id: number; readonly offered_at: string; readonly thread_id: number | null }
  | { readonly state: "draft_waiting"; readonly approval_id: number; readonly name: string | null; readonly agent: string | null }
  | { readonly state: "draft_approved"; readonly approval_id: number; readonly agent: string; readonly name: string | null }
  | {
      readonly state: "none";
      readonly last_offer: { readonly queue_id: number; readonly offered_at: string; readonly ended: "denied" | "no_draft" } | null;
      /** Crew members the owner may assign now with no new charter (existing Managers first). Optional: an earlier lq2 kernel sends none. */
      readonly candidates?: readonly { readonly agent: string; readonly name: string; readonly manages: number }[];
    };

/**
 * `GET|PUT /loomwright/workspaces/:id/manager` and `POST …/manager/offer`: the project's Manager (a crew member id), or
 * null when none, and where it stands. `POST …/offer` (the owner's "Ask Wright again") sends Wright one offer only
 * while the status is `none`, else `409 manager_offer_open`.
 */
export interface ProjectManagerResponse {
  readonly workspace_id: number;
  readonly manager: string | null;
  readonly set_at: string | null;
  /** Optional: a kernel from before the status (the first lq2 build) sends none. */
  readonly status?: ProjectManagerStatus;
}

/**
 * `PUT /loomwright/workspaces/:id/manager`: a crew member id, or null to empty the slot. Refused 400 `invalid_input`,
 * 404 for an unknown workspace or crew member, 409 `agent_not_active`, `manager_is_wright` or `manager_scope_too_broad`
 * (with `gaps`: its charter grants Skill, a merge or charter tool, GitHub write or a shell prefix).
 */
export interface ProjectManagerBody {
  readonly agent: string | null;
}

// ---- The run queue (lq1, D55) -----------------------------------------------------------------------------------
// A mirror of `kernel/src/automate/run-queue.ts` and `kernel/src/gui/run-queue.ts`. Every write is the owner's: the
// kernel refuses one from a kernel-started session (`403 session_refused`).

/** The owner's runs-at-once limit across checkouts. `unset` (and an `invalid` file) start one run at a time. */
export interface RunQueueLimit {
  readonly state: "set" | "unset" | "invalid";
  readonly runs_at_once: number | null;
  readonly effective: number;
}

/** One queued `/automate` run: its event, position (1 runs next), what it runs and why it waits (one line). */
export interface QueuedRunView {
  readonly queue_id: number;
  readonly position: number;
  readonly sort: number;
  readonly agent: string;
  readonly kind: "backlog" | "resume";
  readonly checkout: string;
  readonly repo: string | null;
  readonly backlog: string | null;
  readonly run_id: string | null;
  readonly source: "playbook" | "manual";
  readonly enqueued_at: string;
  readonly not_before: string | null;
  readonly waiting: string | null;
}

/** One checkout: its running session, its queued runs (queue ids), why it is busy, and the parked runs that block it. */
export interface RunQueueCheckoutView {
  readonly checkout: string;
  readonly running: { readonly session_id: number; readonly agent: string } | null;
  readonly queued: readonly number[];
  readonly busy: string | null;
  readonly blocked_by: readonly { readonly run_id: string; readonly reason: string | null; readonly stranded: boolean }[];
}

/** `GET /automate/run-queue`. */
export interface RunQueueResponse {
  readonly limit: RunQueueLimit;
  readonly running: readonly { readonly session_id: number; readonly agent: string; readonly checkout: string }[];
  readonly queued: readonly QueuedRunView[];
  readonly checkouts: readonly RunQueueCheckoutView[];
}

/** `PUT /automate/run-queue/limit`: a whole number from 1 to 32, or null for unset. 400 `invalid_body` otherwise. */
export interface RunLimitBody {
  readonly runs_at_once: number | null;
}

export interface RunLimitResponse {
  readonly limit: RunQueueLimit;
}

/** D119: the owner's lanes at once across all runs (`config/lane-limit.json`). `unset` and `invalid` are no limit. */
export type LaneLimit =
  | { readonly state: "set"; readonly lanes_at_once: number }
  | { readonly state: "unset"; readonly lanes_at_once: null }
  | { readonly state: "invalid"; readonly lanes_at_once: null; readonly reason: string };

/** D119: one lane the kernel holds for a slot, through Loomwright's hold (its reason is Loomwright's record). */
export interface SlotHeldLane {
  readonly lane_run: number;
  readonly parent_run_id: string;
  readonly checkout: string;
  readonly lane: string;
  readonly since: string | null;
  readonly reason: string;
}

/** `GET|PUT /automate/lane-limit`: the limit, and what the kernel's last slot pass saw (`null` before its first). */
export interface LaneLimitResponse {
  readonly limit: LaneLimit;
  readonly max: number;
  readonly seen: {
    readonly at: string;
    /** Lanes in flight across all runs; `null` when they could not be read. */
    readonly in_flight: number | null;
    readonly held: readonly SlotHeldLane[];
    readonly unread: readonly string[];
  } | null;
}

/** `PUT /automate/lane-limit`: a whole number from 1 to `max`, or null for no limit. Owner only (403 from a session). */
export interface LaneLimitBody {
  readonly lanes_at_once: number | null;
}

/** D87: what the lane watchdog may do when a lane waits with no card and nothing coming. */
export type LaneWatchdogAction = "wake_or_card" | "card" | "off";

/** D87: the lane watchdog's setting. `unset` and `invalid` run the visible `default`; `effective` is what runs. */
export interface LaneWatchdogSetting {
  readonly state: "set" | "unset" | "invalid";
  readonly after_minutes: number | null;
  readonly action: LaneWatchdogAction | null;
  readonly effective: { readonly after_minutes: number; readonly action: LaneWatchdogAction };
  readonly default: { readonly after_minutes: number; readonly action: LaneWatchdogAction };
  readonly reason?: string;
}

/** `GET /automate/lane-watchdog`: the setting and every lane wait the watchdog has open. */
export interface LaneWatchdogResponse {
  readonly setting: LaneWatchdogSetting;
  readonly waits: readonly { readonly lane_run: number; readonly parent_run_id: string; readonly key: string; readonly since: string }[];
}

/** `PUT /automate/lane-watchdog`: minutes 1 to 1440 and an action, or `{setting: null}` for the default. Owner only. */
export type LaneWatchdogBody = { readonly after_minutes: number; readonly action: LaneWatchdogAction } | { readonly setting: null };

export interface LaneWatchdogWriteResponse {
  readonly setting: LaneWatchdogSetting;
}

/** `POST /automate/run-queue/:queue_id/move`: 1 runs it next. 400 `invalid_position` / `invalid_body`, 404 `not_queued`. */
export interface RunQueueMoveBody {
  readonly position: number;
}

/** A move's or a removal's answer: the queued runs in their new order. A removal is refused 409 `starting` while it starts. */
export interface RunQueueWriteResponse {
  readonly queued: readonly QueuedRunView[];
}

/** `GET /automate/paused-runs`. */
export interface PausedRunsResponse {
  readonly runs: readonly PausedRunView[];
  /** D196: the runs whose own coordinator is working now, only to be shown: nothing may be sent for one. Absent from an older kernel. */
  readonly going?: readonly PausedRunView[];
  readonly unreadable: readonly PausedRunUnreadable[];
  /**
   * Runs the owner retired that Loomwright has not closed (its run file is still there and not `done`), each with the
   * recorded close's outcome; `POST …/:run_id/close` runs the close again. Absent from an older kernel: read as `[]`.
   */
  readonly unclosed?: readonly UnclosedRunView[];
}

/** One retired run Loomwright did not close (`kernel/src/gui/paused-runs.ts` `UnclosedRunView`). `title`, `reason` and `pause_reason` are run-file or script text: untrusted, render as text only. */
export interface UnclosedRunView {
  readonly agent: string;
  readonly checkout: string;
  readonly run_id: string;
  readonly title: string;
  readonly outcome: "parked" | "failed" | "unsupported";
  readonly reason: string | null;
  readonly pause_reason: string | null;
}

/**
 * `POST /automate/paused-runs/:run_id/resume`: exactly these two keys. Refused with 400 `invalid_run_id` /
 * `invalid_body`, 404 `not_found` (no such paused run for that agent and checkout), or 409 with a `PausedRunBlock`
 * (`discard_running` among them while the owner's Discard of a run in that checkout is clearing it, 23s).
 */
export interface PausedRunResumeBody {
  readonly agent: string;
  readonly checkout: string;
}

/**
 * `POST /automate/paused-runs/:run_id/reply`: the owner's answer to the run's last message (1 to 4000 characters after
 * trimming). It continues that run's newest session. Refused with 400 `invalid_run_id` / `invalid_body`, 404
 * `not_found`, or 409 with a `PausedRunBlock` (bar `lock_settling`; `discard_running` among them while a Discard of a run
 * in that checkout is clearing it, 23s), `no_run_session` or `not_kernel_run`.
 */
export interface PausedRunReplyBody {
  readonly agent: string;
  readonly checkout: string;
  readonly text: string;
}

export interface PausedRunReplyResponse {
  readonly queue_id: number;
  /** The run session the reply continues. */
  readonly session: number;
  readonly run_id: string;
  readonly agent: string;
  readonly checkout: string;
}

export interface PausedRunResumeResponse {
  readonly queue_id: number;
  readonly run_id: string;
  readonly agent: string;
  readonly checkout: string;
}

/**
 * `POST /automate/paused-runs/:run_id/retire` (phase 8 items 27b, 28c): exactly these two keys. The kernel closes the
 * run for Loomwright through Loomwright's own abandon path (each unchecked queue item checked off `abandoned` by
 * Loomwright's `queue-checkoff`, then Loomwright's driver once; the kernel never writes the run file itself), then
 * records that the owner retired the run (one `automate_run_retired` event, with that outcome); it is no longer listed
 * or resumable, and no later handover carries its unfinished items. The retire is recorded whatever Loomwright did;
 * `note` says plainly when Loomwright did not close the run. It can take a minute (Loomwright's driver is slow).
 * Refused with 400 `invalid_run_id` / `invalid_body`, 404 `not_found`, or 409 `discard_running`, `retire_running`,
 * `lanes_running`, `run_live`, `resume_queued`, `continuation_queued`, `approval_pending`, `run_state_unreadable`,
 * `run_file_unreadable` or `too_many_items`, each with nothing run. Any other `PausedRunBlock` does not stop a retire.
 */
export interface PausedRunRetireBody {
  readonly agent: string;
  readonly checkout: string;
}

export interface PausedRunRetireResponse {
  readonly run_id: string;
  readonly agent: string;
  readonly checkout: string;
  /** The studio item file names (`ticket-….md`) the run file named, which no later handover carries. */
  readonly items: readonly string[];
  /** 28c: what closing the run for Loomwright did (`kernel/src/loomwright/run-close.ts`). Script-derived text: untrusted. */
  readonly loomwright: {
    /** The queue items Loomwright checked off as abandoned. */
    readonly abandoned: readonly string[];
    readonly close: {
      readonly outcome: "done" | "parked" | "failed" | "unsupported";
      readonly do?: string;
      readonly status?: string;
      readonly pause_reason?: string;
      readonly reason?: string;
    };
  };
  /** True only when Loomwright reached `done`: its run file no longer reads unfinished. */
  readonly loomwright_closed: boolean;
  /** The kernel's plain words when Loomwright did not close the run (its next `/automate` start will ask about it), else `null`. */
  readonly note: string | null;
}

// ---- Phase 8 item 23s: Discard a failed run attempt ----------------------------------------
// `kernel/src/gui/discard-attempt.ts`. The plan says exactly what a Discard would remove (the attempt's local branch,
// its remote branch only after a separate confirm, the run sessions' pending approvals, the janitor rows Loomwright's
// own `act` clears one by one) and what it would not (`unsupported`, `refused`). Every `what`, `name`, `reason` and
// `target` carries run-file, git or janitor text: untrusted data, render it escaped as text only.

/** `GET …/discard-plan`'s query: the run is named by its agent and checkout, as Resume names it. */
export interface DiscardPlanQuery {
  readonly agent: string;
  readonly checkout: string;
}

/** Why a branch the attempt names is never deleted (the kernel's `BranchRefusal`). */
export type DiscardRefusal = "base_branch" | "checked_out" | "checked_out_worktree" | "pr_named" | "pr_at_tip" | "pr_heads_unreadable" | "not_run_file_branch" | "not_a_branch_name" | "worktrees_unreadable";

/** Why a listed run can't be discarded now (the kernel's `DiscardBlock`); a pending approval is no block. */
export type DiscardBlock = "lanes_running" | "run_live" | "resume_queued" | "continuation_queued" | "run_state_unreadable";

/** A janitor row the Discard acts on through `janitor-report.sh act` (`config-restore` or `lock-reclaim`). */
export interface DiscardLeftover {
  readonly id: string;
  readonly what: string;
  readonly action: string;
}

/** Something the Discard does not clear, with its reason (`id` for a janitor row). */
export interface DiscardUnsupported {
  readonly what: string;
  readonly reason: string;
  readonly id?: string;
}

/** What a Discard would remove and what it would not (the kernel's `DiscardPlan`). */
export interface DiscardPlan {
  readonly run_id: string;
  readonly agent: string;
  readonly checkout: string;
  /** The attempt's local branches that exist and may go (deleted only while still at their `local_tips` sha). */
  readonly local_branch: readonly string[];
  /** Each `local_branch` entry's tip when the plan was read: the Discard deletes it only while it still points there. */
  readonly local_tips: readonly { readonly name: string; readonly sha: string }[];
  /**
   * The attempt branch `origin` has and its tip there: deleted only with `remote: true`, after its own second confirm,
   * and only while origin's tip is still `sha` (else that step is `failed: tip_moved: …`); else `null`.
   */
  readonly remote_branch: { readonly name: string; readonly sha: string; readonly needs_separate_confirm: true } | null;
  /** The pending approvals of this run's kernel run sessions: withdrawn, never decided. */
  readonly approvals: readonly number[];
  readonly leftovers: readonly DiscardLeftover[];
  readonly unsupported: readonly DiscardUnsupported[];
  /** The attempt's branch names that are never deleted, with their reason. */
  readonly refused: readonly { readonly name: string; readonly reason: DiscardRefusal }[];
  /** A hash of everything above: a POST naming another plan answers 409 `plan_changed`. */
  readonly plan_id: string;
}

/**
 * `GET /automate/paused-runs/:run_id/discard-plan?agent=&checkout=`: the plan and what blocks a Discard now. 404
 * `not_found`, 409 `run_state_unreadable`. It runs janitor's report, which can take tens of seconds (the main process
 * gives this call, and the Discard, `LONG_REQUEST_TIMEOUT_MS`).
 */
export interface DiscardPlanResponse extends DiscardPlan {
  readonly blocked: DiscardBlock | null;
}

/**
 * `POST /automate/paused-runs/:run_id/discard`: exactly these four keys. `remote: true` is sent only after the card's
 * second confirm. Refused with 400 `invalid_run_id` / `invalid_body`, 404 `not_found` (a retired run too), or 409 a
 * `DiscardBlock`, `discard_running` or `plan_changed`, each with nothing done. It recomputes the plan and runs
 * janitor's act and a fresh report, so it can take minutes (105 s in the 2026-11-28 real run).
 */
export interface DiscardBody {
  readonly agent: string;
  readonly checkout: string;
  readonly plan_id: string;
  readonly remote: boolean;
}

/** One step's outcome: `done`, `skipped`, or `failed: <reason>`. */
export type DiscardStepOutcome = "done" | "skipped" | `failed: ${string}`;

export interface DiscardStep {
  readonly step: "withdraw" | "janitor" | "local_branch" | "remote_branch" | "finding";
  readonly target: string;
  readonly outcome: DiscardStepOutcome;
}

export interface DiscardResponse {
  readonly run_id: string;
  readonly agent: string;
  readonly checkout: string;
  readonly steps: readonly DiscardStep[];
}

// ---- lc-1: the Loomwright cockpit's seams -------------------------------------------------
// `kernel/src/console/loomwright.ts`. lc-1 declared seven routes so the cockpit engine (lc-2) and
// screen (lc-3) code against one shape; lc-2 builds them and adds four (`PUT …/schedule`,
// `POST …/readiness`, `POST /loomwright/action-runs/:id/stop` and `…/kill`, origin `lc-2`). With
// no engine registered (the `studio` CLI) each answers
// `503 LoomwrightCockpitUnavailableError`. `:id` on `/loomwright/workspaces/:id…` is a saved
// workspace's id (`SavedWorkspace.id`); on `/loomwright/action-runs/:id` it is an action run's id.
// Every report body, reason, evidence line, signal explanation and outcome is Loomwright or report
// text: untrusted data, render it as text only, never run or follow it.
//
// A refusal is an `ApiError`: 400 `invalid_input` / `unknown_report`; 404 `not_found` /
// `action_unknown`; 409 for a state that refuses now (`workspace_unavailable`,
// `loomwright_unavailable`, `no_host_switch`, `kill_switch`, `schedules_unreadable`, and a start's
// `merge_refused`, `force_unlock_refused`, `protected_kernel_path`, `run_live`,
// `run_state_unreadable`, which also carry the `refused` run).

/** lc-1's stub answer (`501 {error: "not_built", message}`); since lc-2 no route answers it. Kept for the name. */
export interface LoomwrightNotBuiltError extends ApiError {
  readonly error: "not_built";
  readonly message: string;
}

/** What every cockpit route answers when no engine is registered (the `studio` CLI): `503`. */
export interface LoomwrightCockpitUnavailableError extends ApiError {
  readonly error: "cockpit_unavailable";
  readonly message: string;
}

/** Where a cockpit entry came from: the installed Loomwright's `capabilities.json`, or Studio's pinned table for its version. */
export type LoomwrightSource = "contract" | "pinned";

/** A report run's outcome (`loomwright_report_results.status`). */
export type LoomwrightReportStatus = "ok" | "failed" | "timeout" | "unreadable";

/** An action's mode (`loomwright_action_modes.mode`): an action with no stored mode is `manual`. */
export type LoomwrightActionMode = "manual" | "ask" | "auto";

/** Who started an action run (`loomwright_action_runs.started_by`). */
export type LoomwrightActionStarter = "owner" | "wright" | "signal";

/** A signal's severity, as the contract declares it. */
export type LoomwrightSignalSeverity = "info" | "attention" | "blocked";

/**
 * An action run's status (`LOOMWRIGHT_ACTION_RUN_STATUSES` in `kernel/src/loomwright/actions.ts`, closed in code):
 * `awaiting_approval` (an Ask card holds it), `running`, `done`, `failed`, `denied` (the owner decided the card other
 * than `once`), `refused` (a fixed exception, the kill switch or single drain refused it before anything ran),
 * `inert` (its card was approved after the contract dropped the action).
 */
export type LoomwrightActionRunStatus = "awaiting_approval" | "running" | "done" | "failed" | "denied" | "refused" | "inert";

/**
 * Why an action is always `manual`, whatever its stored mode (`ForcedManualReason` in
 * `kernel/src/loomwright/actions.ts`). `policy_blocked`: a command whose session policy leaves out a script it cannot
 * run without (18.3.0's `janitor`), so Studio never starts a session of it.
 */
export type LoomwrightForcedManual = "manual_only" | "never_from_host" | "secret_input" | "policy_blocked";

/** D155: when a timed-out report is retried on its own, and how many tries are left. */
export interface LoomwrightReportRetry {
  /** Whole seconds until the next retry is due (0: due now); null with no tries left. */
  readonly next_in_seconds: number | null;
  readonly tries_left: number;
  readonly max_tries: number;
}

/** One report's latest run for a workspace; `status` null when it has never run. */
export interface LoomwrightReportState {
  readonly report: string;
  /** Null for a stored row of a report the install no longer declares. */
  readonly source: LoomwrightSource | null;
  readonly plugin_version: string | null;
  readonly status: LoomwrightReportStatus | null;
  /** One line, clipped (untrusted text); null when `ok` or never run. */
  readonly reason: string | null;
  readonly started_at: IsoTime | null;
  readonly finished_at: IsoTime | null;
  /** Whole seconds since the last run finished; null when none has, or while one runs. */
  readonly age_seconds: number | null;
  /** A good body is cached. */
  readonly has_result: boolean;
  /** The last run failed and the cached body is an earlier good one. */
  readonly stale: boolean;
  readonly running: boolean;
  /** Never run: the source or Studio's host-mode probe marks it unsafe. */
  readonly host_mode_unsafe: boolean;
  /** Whether the installed Loomwright declares it now. */
  readonly declared: boolean;
  /**
   * D155: a timed-out report's automatic retry (`runDueReportRetries`); null for any other status or while it runs.
   * Optional: a kernel from before D155 leaves it out.
   */
  readonly retry?: LoomwrightReportRetry | null;
  /**
   * The report's declared scope (`project`, …) as the resolved contract holds it (lc-3, read only); null when the
   * contract does not say (every pinned 18.3.0 report) or no longer declares the report. Untrusted text: compared,
   * never run or followed.
   */
  readonly scope: string | null;
}

/** A signal that holds for a workspace now (on its report's last good body), and what resolves it. */
export interface LoomwrightSignalHit {
  readonly id: string;
  readonly report: string;
  readonly severity: LoomwrightSignalSeverity;
  /** Null when the install no longer declares the signal. */
  readonly source: LoomwrightSource | null;
  /**
   * One line from the contract (untrusted text); `null` when the contract gives none (`explain` is optional,
   * `CockpitSignal.explain` in the kernel): the screen then shows no explanation line, never a placeholder.
   */
  readonly explain: string | null;
  readonly resolve: { readonly action?: string; readonly command?: string; readonly args: readonly string[] };
  readonly state: "hit";
  /** The body it read is an earlier good one (its report's last run failed). */
  readonly stale: boolean;
  /** The sha256 of the signal and the value its field read (not the whole body): a signal start dedupes on `id` + this. */
  readonly fingerprint: string | null;
}

/** The owner's refresh schedule for a workspace (`config/loomwright-schedules.json`); null: off, the default. */
export interface LoomwrightSchedule {
  readonly path: string;
  readonly interval_minutes: number;
  readonly set_at: IsoTime;
}

/** A readiness check's state (`READINESS_STATES` in `kernel/src/loomwright/readiness.ts`). */
export type LoomwrightReadinessState = "ok" | "missing" | "partial" | "unknown";

/**
 * What fixes a check: a cockpit action (started like any other, in its mode); a place in Studio that does it (`studio`:
 * `repo_policy` opens Integrations, `refresh_reports` is the cockpit's report refresh); or a plain step only the owner takes.
 */
export type LoomwrightReadinessFix =
  | { readonly kind: "action"; readonly action: string; readonly args: readonly string[]; readonly step: string }
  | { readonly kind: "studio"; readonly place: "repo_policy" | "refresh_reports"; readonly step: string }
  | { readonly kind: "manual"; readonly step: string };

/** One readiness check: `install`, `not_protected`, `github_remote`, `base_branch`, `required_checks`, `setup:<module>`, `reports_first_run`. */
export interface LoomwrightReadinessCheck {
  readonly id: string;
  readonly state: LoomwrightReadinessState;
  /** One line (untrusted script text inside it). */
  readonly evidence: string;
  /** Null when `ok`. */
  readonly fix: LoomwrightReadinessFix | null;
}

/** A workspace's readiness: the latest finished run (null: none since the kernel started) and whether one runs now. */
export interface LoomwrightReadiness {
  readonly running: boolean;
  readonly result: {
    readonly workspace_id: number;
    readonly path: string;
    readonly started_at: IsoTime;
    readonly finished_at: IsoTime;
    readonly checks: readonly LoomwrightReadinessCheck[];
  } | null;
}

/** An action's effect class, as declared (`COCKPIT_EFFECTS` in `kernel/src/loomwright/cockpit-contract.ts`). */
export type LoomwrightEffect = "read" | "local-write" | "outward";

/**
 * lc-3: what runs in a workspace now (`workspaceRunningOf`, `kernel/src/loomwright/catalogue.ts`), read only. `loomwright`
 * is its Loomwright run state (retired runs left out): `live` when a run file reads `running` or the run lock is held,
 * else `parked` or `idle`, with the ids of the run files reading `running` in file-name order (a lane's run id keeps its
 * `-L<n>` suffix); or why it can't be read. `sessions` are the kernel's `starting` / `running` sessions whose cwd is
 * the workspace or inside it. Run ids and the message are untrusted text.
 */
export interface LoomwrightWorkspaceRunning {
  readonly loomwright:
    | { readonly state: "live" | "parked" | "idle"; readonly run_ids: readonly string[] }
    | { readonly error: "run_state_unreadable"; readonly message: string };
  readonly sessions: readonly { readonly id: number; readonly agent: string; readonly status: SessionStatus }[];
}

/**
 * lc-3: one cockpit action as its card shows it (`cockpitCatalogueOf`, `kernel/src/loomwright/catalogue.ts`), read only.
 * Every action the installed contract lists is one, in contract order (each command, then each guarded action);
 * Studio adds none. `description`, `refuses`, `changes`' contract parts and `last_run.outcome` are untrusted text.
 */
export interface LoomwrightCatalogueEntry {
  readonly name: string;
  readonly kind: "command" | "action";
  /** A command's one-line description from the install's contract; null for a guarded action or a command with none. */
  readonly description: string | null;
  /** As declared; null when nothing says (it then runs as `outward`, the strongest). */
  readonly effect: LoomwrightEffect | null;
  /** It takes the run lock: single drain refuses a start while a Loomwright run or another exclusive cockpit run is live. */
  readonly exclusive: boolean;
  /** The named inputs the owner fills (a guarded action's; a command takes none). */
  readonly needs_input: readonly string[];
  /** It is the fix of a setup module whose input is secret: only the owner can enter it. */
  readonly secret_input: boolean;
  /** A guarded action's own statement of what it refuses to do; null for a command. */
  readonly refuses: string | null;
  /** The report a guarded action acts on; null for a command, and for an action that takes no row ids (18.18.0's automate-hold). */
  readonly report: string | null;
  readonly source: LoomwrightSource | null;
  /** The owner's stored mode (no stored mode: `manual`); when `forced_manual` is set it runs as `manual` whatever this says. */
  readonly mode: LoomwrightActionMode;
  readonly forced_manual: LoomwrightForcedManual | null;
  /**
   * For a command Studio cannot run (`policy_blocked`), the guarded action the kernel runs instead: the one the install
   * declares on the report of the command's name (`janitor` → `janitor-act`). Null otherwise.
   */
  readonly handled_by: string | null;
  /** What running it changes, in one sentence: the same text its Ask approval card shows (`payload.changes`). */
  readonly changes: string;
  /** The workspace's latest run of it, or null. */
  readonly last_run: LoomwrightActionRun | null;
  /** For an exclusive action, why single drain refuses a start now; else null (read only: nothing was started). */
  readonly unavailable: { readonly error: "run_live" | "run_state_unreadable"; readonly message: string } | null;
  /**
   * For a command that takes a module or subcommand word first (`setup`): each word its start form offers, with the
   * effect a start naming it runs with and what that changes. Empty (or absent, from an older kernel) otherwise.
   */
  readonly modules?: readonly LoomwrightModuleChoice[];
}

/** One module or subcommand word a command's start form offers (`LoomwrightCatalogueEntry.modules`). */
export interface LoomwrightModuleChoice {
  readonly name: string;
  /** Other words that name this module in a start (readiness's checklist ids, such as `providers-routing`); absent: none. */
  readonly aliases?: readonly string[];
  readonly effect: LoomwrightEffect;
  readonly changes: string;
}

/**
 * Whether Studio knows an install's cockpit (its reports, actions, setup and signals): `declared` by the install,
 * `pinned` (Studio checked that exact version, or the owner's Catch up adopted a checked one), or `unchecked`.
 */
export type LoomwrightCockpitStatus = "declared" | "pinned" | "unchecked";

/** One saved workspace on the overview. */
export interface LoomwrightWorkspaceOverview {
  readonly workspace_id: number;
  readonly path: string;
  readonly repo: string | null;
  /** The folder read now (`SavedWorkspace.state`). */
  readonly state: SavedWorkspaceState;
  /** The Loomwright install that resolves for it, or why none does. */
  readonly loomwright:
    | { readonly plugin_version: string; readonly cockpit_status?: LoomwrightCockpitStatus }
    | { readonly error: "workspace_unavailable" | "loomwright_unavailable"; readonly message: string };
  readonly reports: readonly LoomwrightReportState[];
  readonly signals: readonly LoomwrightSignalHit[];
  readonly schedule: LoomwrightSchedule | null;
  readonly readiness: LoomwrightReadiness;
  /** What Catch up would adopt for this install, and what it leaves out. */
  readonly catch_up: LoomwrightCatchUp;
  /** lc-3: its live Loomwright runs and lanes, and the kernel sessions in it. */
  readonly running: LoomwrightWorkspaceRunning;
}

/** `GET /loomwright/overview`: one row per saved workspace. */
export interface LoomwrightOverviewResponse {
  readonly workspaces: readonly LoomwrightWorkspaceOverview[];
}

/**
 * `GET /loomwright/workspaces/:id`: the overview row plus each report's cached body by report name (untrusted data) and
 * (lc-3) the action catalogue, empty when no Loomwright contract resolves for the workspace.
 */
export interface LoomwrightWorkspaceResponse extends LoomwrightWorkspaceOverview {
  readonly actions: readonly LoomwrightCatalogueEntry[];
  readonly bodies: Readonly<Record<string, unknown>>;
  /** By report name: the cached body is an earlier good one (the last run failed). */
  readonly stale_bodies: Readonly<Record<string, boolean>>;
}

/** `GET /loomwright/doing` (D286): with `workspace`, the figures are that one project's. */
export interface LoomwrightDoingQuery {
  readonly workspace?: string;
}

export interface LoomwrightDoingReport {
  readonly report: string;
  readonly declared: boolean;
  readonly running: boolean;
  /** When the last run ended, good or not; null when it never has. */
  readonly read_at: IsoTime | null;
  /** `none`: never run here. `unknown_shape`: it ran and Studio can't read what it printed. */
  readonly result: "ok" | "failed" | "unknown_shape" | "none";
  readonly reason: string | null;
  /** The figures shown are from an earlier good run. */
  readonly stale: boolean;
  readonly plugin_version: string | null;
}

export interface LoomwrightDoingProject {
  readonly workspace_id: number;
  readonly path: string;
  readonly repo: string | null;
  readonly plugin_version: string | null;
  readonly problem: "workspace_unavailable" | "loomwright_unavailable" | null;
  /** Loomwright's own source, where a finding about it becomes a requirement (D287). */
  readonly is_loomwright: boolean;
  readonly reports: readonly LoomwrightDoingReport[];
  /** Whether its scorecard carries Loomwright's plain verdicts; null when it has no scorecard. */
  readonly plain_verdicts: boolean | null;
  /** Declared reports Studio has no place for yet. */
  readonly new_reports: readonly string[];
}

/** How many said yes, out of how many the report knows. */
export interface LoomwrightDoingShare {
  readonly yes: number;
  readonly known: number;
}

/** One project's results, counted from the `run` lines of its `loop-evidence`. */
export interface LoomwrightDoingTotals {
  readonly workspace_id: number;
  readonly runs: number;
  readonly merged: LoomwrightDoingShare;
  readonly clean: LoomwrightDoingShare;
  /** No revert or follow-up fix to the same files within 14 days. */
  readonly lasting: LoomwrightDoingShare;
  /** Merged less than 14 days ago, so not known yet. */
  readonly lasting_too_soon: number;
  /** Runs with at most one review round, of those whose rounds are recorded. */
  readonly one_round: LoomwrightDoingShare;
  /** Runs whose real token use is recorded. */
  readonly cost_known: number;
  /** What the report says it could not see. */
  readonly notes: readonly string[];
}

export type LoomwrightDoingActivity = "ran" | "never_ran" | "no_data" | "not_recorded" | "unreadable" | "unknown";

/** Loomwright's own plain verdict. `value` null: it judges this feature not at all, and `reason` says why. */
export interface LoomwrightDoingVerdict {
  readonly value: string | null;
  readonly runs: number | null;
  readonly caught: number | null;
  readonly reason: string | null;
}

export interface LoomwrightDoingMonth {
  /** `YYYY-MM`; null for runs with no readable date. */
  readonly month: string | null;
  readonly ran: number | null;
  readonly caught: number | null;
}

/** One feature in one project. */
export interface LoomwrightDoingFeaturePart {
  readonly workspace_id: number;
  /** `null`: this Loomwright doesn't say. */
  readonly state: "on" | "off" | "unknown" | null;
  readonly state_reason: string | null;
  readonly runs_when: string | null;
  readonly activity: LoomwrightDoingActivity;
  /** Why its records could not be read. */
  readonly problem: string | null;
  readonly runs_on_record: number | null;
  readonly ran: number | null;
  /** null: what it catches is not recorded. */
  readonly caught: number | null;
  /** Loomwright's own text (`real:…`, `proxy:…`); null when not reported. */
  readonly cost: string | null;
  readonly last_used: string | null;
  /** null: this Loomwright gives no plain verdict. */
  readonly verdict: LoomwrightDoingVerdict | null;
  readonly months: readonly LoomwrightDoingMonth[] | null;
  /** This checkout holds only runs that another one of the same repo holds too: they are counted there. */
  readonly counted_in: number | null;
}

export interface LoomwrightDoingFeature {
  readonly id: string;
  /** null: this Loomwright gives no plain name. */
  readonly name: string | null;
  readonly about: string | null;
  readonly parts: readonly LoomwrightDoingFeaturePart[];
  /** The figures over every project with runs, each run once; null when they must stay apart (`apart`). */
  readonly together: { readonly activity: LoomwrightDoingActivity; readonly ran: number | null; readonly caught: number | null; readonly last_used: string | null } | null;
  readonly apart: "no_run_ids" | "copies" | null;
}

// The parts Loomwright's other reports fill (`kernel/src/loomwright/doing-parts.ts`), each one project's own.

export interface LoomwrightDoingCount {
  readonly id: string;
  readonly count: number;
}

/** A time or a token count over the runs that recorded one. */
export interface LoomwrightDoingMeasure {
  readonly runs: number;
  readonly median: number | null;
  readonly total: number | null;
}

export interface LoomwrightDoingStep {
  readonly id: string;
  readonly name: string | null;
  readonly what_for: string | null;
  /** Loomwright's own answer: `as_expected`, `not_as_expected`, `not_enough_runs`, `no_rule`, `no_data`. */
  readonly answer: string;
  readonly rule: { readonly expected: string | null; readonly at_least: number | null } | null;
  readonly judged: number | null;
  readonly met: number | null;
  /** Runs that left a record of this step. */
  readonly recorded: number | null;
  /** Runs per outcome, the ones with a count. */
  readonly outcomes: readonly LoomwrightDoingCount[];
  /** null: not recorded. */
  readonly repeated: { readonly runs: number; readonly total: number | null; readonly of: number | null } | null;
  readonly asked: { readonly runs: number; readonly total: number | null; readonly of: number | null } | null;
  readonly seconds: LoomwrightDoingMeasure | null;
  /** What the time also holds: other steps, or `owner_waits`. */
  readonly seconds_include: readonly string[];
  readonly tokens_context: LoomwrightDoingMeasure | null;
  readonly tokens_output: LoomwrightDoingMeasure | null;
}

export interface LoomwrightDoingSteps {
  readonly workspace_id: number;
  readonly status: string;
  readonly error: string | null;
  readonly min_runs: number | null;
  /** Loomwright chose its limits, it did not measure them. */
  readonly limits_chosen: boolean;
  readonly runs: number | null;
  readonly first: string | null;
  readonly last: string | null;
  readonly steps: readonly LoomwrightDoingStep[];
}

/** One run behind a step's figures. */
export interface LoomwrightDoingStepRun {
  readonly run_id: string | null;
  readonly item: string | null;
  readonly lane: string | null;
  /** An https address, or null. */
  readonly pr: string | null;
  readonly picked_at: string | null;
  readonly outcome: string;
  /** `met`, `not_met` or `not_judged`. */
  readonly rule: string;
  readonly repeats: number | null;
  readonly asked: number | null;
  readonly seconds: number | null;
  readonly tokens_context: number | null;
  readonly tokens_output: number | null;
}

/** A sum over the rounds that reported one; `total` null: none did. */
export interface LoomwrightDoingSum {
  readonly total: number | null;
  readonly known: number | null;
  readonly rounds: number | null;
}

export interface LoomwrightDoingReviewer {
  readonly role: string;
  readonly provider: string | null;
  readonly model: string | null;
  readonly runs: number | null;
  readonly rounds_ran: number | null;
  readonly rounds_did_not_run: number | null;
  readonly did_not_run: readonly LoomwrightDoingCount[];
  readonly raised: number | null;
  readonly survived: number | null;
  readonly refuted: number | null;
  readonly not_checked: number | null;
  readonly fixed: number | null;
  readonly only_this: number | null;
  readonly only_survived_and_fixed: number | null;
  readonly tokens: LoomwrightDoingSum;
  readonly seconds: LoomwrightDoingSum;
  readonly verdict: string | null;
}

export interface LoomwrightDoingReviewers {
  readonly workspace_id: number;
  readonly status: string;
  readonly error: string | null;
  readonly setting: string;
  readonly runs_recorded: number | null;
  readonly runs_both: number | null;
  readonly runs_second_did_not_run: number | null;
  readonly verdict: { readonly status: string; readonly text: string | null };
  readonly reviewers: readonly LoomwrightDoingReviewer[];
  /** Loomwright's own sentences on what the figures do and don't show. */
  readonly notes: readonly string[];
}

/** Runs of one self-review outcome, and what PR review then found in them. `state` says why a number is null. */
export interface LoomwrightDoingLater {
  readonly state: string;
  readonly runs: number | null;
  /** Runs left out: no PR review on record, or it did not run. */
  readonly no_data: number | null;
  readonly not_run: number | null;
  readonly with_problem: number | null;
  readonly share_percent: number | null;
  readonly confirmed: number | null;
  readonly fixed: number | null;
}

export interface LoomwrightDoingAfterMerge {
  readonly state: string;
  readonly settled: number | null;
  readonly reverted: number | null;
  readonly followed_by_fix: number | null;
  readonly pending: number | null;
  readonly limit: string | null;
}

export interface LoomwrightDoingMisses {
  readonly workspace_id: number;
  readonly status: string;
  readonly min_runs: number | null;
  readonly after_merge_days: number | null;
  /** Self-review said pass: what it missed. */
  readonly passed: LoomwrightDoingLater & { readonly after_merge: LoomwrightDoingAfterMerge };
  /** Self-review ended with problems it knew of: never a miss. */
  readonly escalated: LoomwrightDoingLater & { readonly after_merge: LoomwrightDoingAfterMerge };
  readonly not_run: number | null;
  readonly switched_off: number | null;
  readonly not_finished: number | null;
  readonly months: readonly { readonly month: string | null; readonly passed: LoomwrightDoingLater; readonly escalated: LoomwrightDoingLater }[];
}

export interface LoomwrightDoingRoundCount {
  readonly state: string;
  readonly prs: number | null;
  readonly zero: number | null;
  readonly one: number | null;
  readonly two: number | null;
  readonly three_or_more: number | null;
  readonly total: number | null;
  readonly average: number | null;
}

export interface LoomwrightDoingRounds {
  readonly workspace_id: number;
  readonly status: string;
  readonly min_runs: number | null;
  readonly rounds: LoomwrightDoingRoundCount;
  /** Self-review's own rounds: shown apart, never added to `rounds`. */
  readonly self_rounds: LoomwrightDoingRoundCount;
  readonly escalated: { readonly state: string; readonly prs: number | null; readonly escalated: number | null };
  /** Merged PRs the checkout's history shows, and those with no review record. */
  readonly merged: { readonly state: string; readonly prs: number | null; readonly no_data: number | null };
  readonly causes: {
    readonly state: string;
    readonly with_cause: number | null;
    readonly unknown: number | null;
    readonly each: readonly LoomwrightDoingCount[];
    readonly most_common: readonly string[];
    readonly oldest: string | null;
    readonly newest: string | null;
  };
  readonly months: readonly { readonly month: string | null; readonly rounds: LoomwrightDoingRoundCount }[];
}

/** The trial of the check before planning: its state and counts. Never what it found. */
export interface LoomwrightDoingTrial {
  readonly workspace_id: number;
  readonly status: string;
  readonly trial: string;
  readonly finished: boolean | null;
  readonly answer: string | null;
  readonly judged: number | null;
  readonly marked: number | null;
  readonly waiting: number | null;
  readonly stops_right: number | null;
  readonly stops_wrong: number | null;
  readonly misses: number | null;
  readonly not_checked: number | null;
  readonly invalid: number | null;
  readonly unreadable: number | null;
  /** Marks still missing for an answer. */
  readonly needed_items: number | null;
  readonly needed_stops: number | null;
  readonly ends_at: number | null;
  readonly count_started_again: boolean | null;
}

/** One reviewer on one PR (`kernel/src/loomwright/pr-reviewers.ts`). null: the report has no number for it. */
export interface LoomwrightPrReviewer {
  readonly role: string;
  readonly providers: readonly { readonly provider: string | null; readonly model: string | null }[];
  readonly rounds_ran: number | null;
  readonly rounds_did_not_run: number | null;
  readonly did_not_run: readonly LoomwrightDoingCount[];
  readonly raised: number | null;
  readonly survived: number | null;
  readonly refuted: number | null;
  readonly not_checked: number | null;
  readonly fixed: number | null;
  readonly only_this: number | null;
  readonly only_survived_and_fixed: number | null;
  readonly tokens: LoomwrightDoingSum;
  readonly seconds: LoomwrightDoingSum;
}

/** One PR's two reviewers: `line` is the folded row's words and `text` the sentence, both Loomwright's own. */
export interface LoomwrightPrReviewers {
  readonly pr: number;
  readonly status: string;
  readonly line: string | null;
  readonly text: string | null;
  readonly runs: number | null;
  readonly rounds: number | null;
  readonly rounds_both_ran: number | null;
  readonly reviewers: readonly LoomwrightPrReviewer[];
}

/** `GET /loomwright/workspaces/:id/pr-reviewers?prs=1,2` (D294). `state` says why `prs` is empty when it isn't `ok`. */
export interface LoomwrightPrReviewersResponse {
  readonly workspace_id: number;
  readonly state: "ok" | "no_report" | "kill_switch" | "failed";
  readonly reason: string | null;
  readonly plugin_version: string | null;
  readonly prs: readonly LoomwrightPrReviewers[];
  readonly notes: readonly string[];
}

export interface LoomwrightPrReviewersQuery {
  readonly prs: string;
}

/** `GET /loomwright/doing/step?workspace=<id>&step=<id>`: the runs behind one step, newest first. */
export interface LoomwrightDoingStepResponse {
  readonly workspace_id: number;
  readonly step: string;
  readonly runs: readonly LoomwrightDoingStepRun[];
}
export interface LoomwrightDoingStepQuery {
  readonly workspace: string;
  readonly step: string;
}

/** `GET /loomwright/doing` (`kernel/src/loomwright/doing.ts`): how Loomwright is doing, from its own stored reports. */
export interface LoomwrightDoingResponse {
  /** Every saved project, whatever `workspace` asks for. */
  readonly projects: readonly LoomwrightDoingProject[];
  /** The project the figures are for; null is all of them. */
  readonly workspace: number | null;
  readonly totals: readonly LoomwrightDoingTotals[];
  readonly features: readonly LoomwrightDoingFeature[];
  /** Loomwright's verdict rule in its own words; one per wording. */
  readonly rules: readonly string[];
  /** Each project's own, for the ones whose report was read. Never added. */
  readonly steps: readonly LoomwrightDoingSteps[];
  readonly reviewers: readonly LoomwrightDoingReviewers[];
  readonly misses: readonly LoomwrightDoingMisses[];
  readonly rounds: readonly LoomwrightDoingRounds[];
  readonly trials: readonly LoomwrightDoingTrial[];
}

/** `POST /loomwright/doing/ask` (D287): `digest` is that of the text the owner was shown (`sends.digest`). */
export interface LoomwrightDoingAskBody {
  readonly workspace: number | null;
  readonly model: string;
  readonly digest: string;
}
export interface LoomwrightDoingAskStarted {
  readonly id: number;
}

export interface LoomwrightDoingFinding {
  readonly finding: string;
  readonly why: string;
  /** The page's figures it rests on, in the kernel's words. Empty: a guess. */
  readonly figures: readonly string[];
}

export interface LoomwrightDoingAsk {
  readonly id: number;
  readonly model: string;
  readonly status: "running" | "done" | "failed" | "stopped" | "lost";
  readonly outcome: string | null;
  readonly started_at: string;
  readonly ended_at: string | null;
  readonly findings: readonly LoomwrightDoingFinding[];
  /** null: not measured. */
  readonly tokens: number | null;
  /** The page's figures are no longer the ones it was sent. */
  readonly figures_changed: boolean;
}

/** One line of the page's figures, in the kernel's words; `feature` null for the results of runs. */
export interface LoomwrightDoingFigure {
  readonly id: string;
  readonly feature: string | null;
  readonly text: string;
}

/** `GET /loomwright/doing/ask` (`kernel/src/loomwright/doing-ask.ts`): what a press would send, and the last answer. */
export interface LoomwrightDoingAskResponse {
  readonly sends: { readonly text: string; readonly digest: string; readonly figures: readonly LoomwrightDoingFigure[] } | null;
  readonly running: { readonly id: number; readonly model: string; readonly started_at: string; readonly here: boolean } | null;
  readonly opinion: LoomwrightDoingAsk | null;
  readonly failed: LoomwrightDoingAsk | null;
}

/** `POST /loomwright/workspaces/:id/refresh`: the reports to run (absent: every resolved report). */
export interface LoomwrightRefreshBody {
  readonly reports?: readonly string[];
}

/** Which reports started now, which were already running and were joined, and which were skipped. */
export interface LoomwrightRefreshResponse {
  readonly workspace_id: number;
  readonly started: readonly string[];
  readonly joined: readonly string[];
  readonly skipped: readonly { readonly report: string; readonly reason: "host_mode_unsafe" | "unsafe_name" }[];
  /** 28r: the meta branch fetch the refresh ran first; null when there was nothing to fetch (no meta branch, or no repo). */
  readonly meta_fetch?: LoomwrightMetaFetch | null;
}

/** 28r: one fetch of a workspace's meta branch into the kernel's mirror. */
export type LoomwrightMetaFetch = { readonly ok: true; readonly commit: string; readonly fetched_at: string } | { readonly ok: false; readonly reason: string };

/** One action's mode for a workspace; `stored` false (and `set_at` null) when it reads `manual` because no mode is stored. */
export interface LoomwrightActionModeRow {
  readonly action: string;
  readonly mode: LoomwrightActionMode;
  readonly stored: boolean;
  readonly set_at: IsoTime | null;
  /** Set when the action is always `manual` whatever `mode` says. */
  readonly forced_manual: LoomwrightForcedManual | null;
}

/** `GET` and `PUT /loomwright/workspaces/:id/modes`: every cockpit action's mode for the workspace. */
export interface LoomwrightModesResponse {
  readonly workspace_id: number;
  readonly modes: readonly LoomwrightActionModeRow[];
}

/** `PUT /loomwright/workspaces/:id/modes`: the owner sets one action's mode (owner route only). */
export interface LoomwrightModeSetBody {
  readonly action: string;
  readonly mode: LoomwrightActionMode;
}

/** `POST /loomwright/workspaces/:id/actions/:action/start`: a command's args (words), or a guarded action's inputs by field name (`ids`, each `needs_input` field; never a secret). */
export interface LoomwrightActionStartBody {
  readonly args?: readonly string[];
  readonly input?: Readonly<Record<string, string>>;
  /** D194: the requirement files the owner ticked, for a run of exactly those (the `automate` action only, in place of `--backlog`). */
  readonly items?: readonly string[];
}

/** One action run (`loomwright_action_runs`). */
export interface LoomwrightActionRun {
  readonly id: number;
  readonly workspace_id: number;
  readonly action: string;
  /**
   * JSON text of the envelope it started with: `{source: "cockpit", kind, args, input, signal?}`. D293: a start from a
   * plan adds `left_out`, the kernel's sentence on the items it left out and where they are, once it has started.
   */
  readonly args: string | null;
  readonly started_by: LoomwrightActionStarter;
  readonly mode_at_start: LoomwrightActionMode;
  readonly approval_id: number | null;
  readonly session_id: number | null;
  readonly status: LoomwrightActionRunStatus;
  /** One line (untrusted text). */
  readonly outcome: string | null;
  readonly started_at: IsoTime;
  readonly finished_at: IsoTime | null;
}

/** What a start did: in `manual` (a forced-Manual action, or a Manual one Wright or a signal started) nothing runs (`run` null) and `step` says in plain words why; otherwise the run. */
export type LoomwrightActionStartResponse =
  | {
      readonly mode: "manual";
      readonly run: null;
      readonly step: string;
      /** The names of the non-secret inputs it needs. */
      readonly inputs: readonly string[];
      readonly forced_manual: LoomwrightForcedManual | null;
    }
  | {
      readonly mode: "ask" | "auto";
      readonly run: LoomwrightActionRun;
      readonly step: null;
      /** A signal start found a run for the same signal and report state: nothing new started. */
      readonly deduped: boolean;
    };

/**
 * `GET /loomwright/action-runs/:id`, and `POST /loomwright/action-runs/:id/stop` / `kill` (the owner's per-run Stop or
 * Kill of a guarded script, answered once the run has ended). Stop and Kill refuse a command run `409 session_run`
 * (with its `session_id`: stop its session instead), an ended run `409 not_running`, a run this kernel does not run
 * `409 not_live`.
 */
/** `GET /loomwright/workspaces/:id/automate-runs` (lc-6): which page (offset from 0; limit 1 to 200, default 50). */
export interface LoomwrightAutomateRunsQuery {
  readonly offset?: string;
  readonly limit?: string;
  /** lc-8: search every run (plain text, all terms, at most 200 characters); `total` then counts the matches. */
  readonly q?: string;
}

/** How a run's Queue line reads: not checked off, checked off, or checked off with the owner's reason. */
export type LoomwrightRunItemCheck = "open" | "done" | "skipped" | "abandoned";

/** One Queue item of a run (lc-6). Paths, reasons, branches and statuses are untrusted text from the run file. */
export interface LoomwrightRunItem {
  readonly path: string;
  readonly check: LoomwrightRunItemCheck;
  /** The `# skipped:` / `# abandoned:` reason, else null. */
  readonly reason: string | null;
  /** The item `## Current` names. */
  readonly current: boolean;
  readonly current_status: string | null;
  readonly branch: string | null;
  /** Plain GitHub pull URLs only: the item's own PRs first, then the wave PRs that carried its lane. */
  readonly prs: readonly { readonly url: string; readonly number: number; readonly kind: "item" | "wave" }[];
  /** The job brief the item's done stamp records, else null ("no job recorded"). */
  readonly brief: string | null;
}

/** Where a run file or plan doc was read (lc-7): the checkout's own files, or its Loomwright meta branch. */
export type LoomwrightRunOrigin = "checkout" | "meta";

/** One run file of the page (lc-6): a run as read, or a row saying why it can't be read. */
export type LoomwrightAutomateRun =
  | {
      readonly kind: "run";
      readonly origin: LoomwrightRunOrigin;
      readonly run_id: string;
      readonly title: string;
      /** The run file's `## Status:` (kept open: render an unknown word as text). */
      readonly status: string;
      readonly pause_reason: string | null;
      readonly source: { readonly kind: "backlog" | "folder" | "prompt" | "other"; readonly value: string } | null;
      readonly parallel: number | null;
      readonly items: readonly LoomwrightRunItem[];
      readonly checked: number;
      readonly first_at: string | null;
      readonly last_at: string | null;
      /** 2026-12-11: a parallel run's waves (null without `- parallel: N`); absent from an older kernel. */
      readonly waves?: LoomwrightRunWaves | null;
      /**
       * 2026-12-11: set on a lane's own run file (`<parent run id>-L<n>`), which is one lane of its parent, never a run
       * of its own. The Runs tab nests these under their parent (`lane_runs`); one shows as a row only when
       * its parent's file is gone. Null or absent for every other run.
       */
      readonly lane?: { readonly parent_run_id: string; readonly lane: string } | null;
      /** 2026-12-11: on the Runs tab, this run's lane run files in lane order (absent elsewhere). */
      readonly lane_runs?: readonly LoomwrightLaneRunRow[];
      /** D222: on the Runs tab, only for a run at work that the Mac's sleep slowed lately (absent elsewhere). */
      readonly slowed?: Slowed | null;
    }
  | { readonly kind: "problem"; readonly origin: LoomwrightRunOrigin; readonly run_id: string; readonly error: string; readonly message: string };

/** 2026-12-11: one lane run file of a parent run, as the Runs tab nests it (`RunLaneRow` in `kernel/src/automate/run-history.ts`). */
export interface LoomwrightLaneRunRow {
  readonly run_id: string;
  readonly lane: string;
  /** The lane run file's `## Status:` (kept open: render an unknown word as text). */
  readonly status: string;
  readonly pause_reason: string | null;
  readonly item: string | null;
  readonly check: LoomwrightRunItemCheck | null;
  readonly current_status: string | null;
  readonly prs: readonly { readonly url: string; readonly number: number; readonly kind: "item" | "wave" }[];
}

/** lc-9: what an item file's own `## Status:` stamps say, named as Loomwright's `/backlog` names them (`ItemStatus` in `kernel/src/automate/run-history.ts`). */
export type LoomwrightItemStatus = "done" | "abandoned" | "parked" | "proposed" | "brief_shipped" | "open" | "unknown";

/** lc-9: one run's details: the run, its config and `## Current` lines, and its Progress timeline. Text is untrusted. */
export interface LoomwrightRunDetailResponse {
  readonly workspace_id: number;
  readonly run: Extract<LoomwrightAutomateRun, { readonly kind: "run" }>;
  readonly meta: { readonly branch: string; readonly commit: string } | null;
  readonly config: readonly string[];
  readonly current: readonly string[];
  /**
   * D117: a scope answer step (`scope re-gate: <lane> … answered <gate>: <label> (…)`) also says who chose it:
   * `answered_by` from Studio's own record of that answer (`answered_by_source: "studio"`), else from the line's own
   * words (`"run_file"`). Loomwright 18.25 and older write "owner answered" for every answer, the Manager's too.
   */
  readonly progress: readonly { readonly at: string | null; readonly text: string; readonly answered_by?: AnsweredBy; readonly answered_by_source?: "studio" | "run_file" }[];
  /** How many older Progress lines were left out (the newest 1000 are kept). */
  readonly progress_cut: number;
}

/** D121: which figure (`kernel/src/automate/run-metrics.ts`). */
export type LoomwrightRunMetricKey = "items_per_day" | "hours_per_item" | "first_pass_waves" | "first_pass_lanes" | "owner_minutes_per_item" | "tokens_per_item" | "idle_slot_hours";

/** D121: one speed figure of a run, with its source and window, or why the records can't carry it. Text is the kernel's. */
export type LoomwrightRunMetric =
  | {
      readonly key: LoomwrightRunMetricKey;
      readonly state: "ok";
      readonly value: number;
      readonly text: string;
      readonly notes: readonly string[];
      readonly source: string;
      readonly window: { readonly from: string; readonly to: string };
    }
  | {
      readonly key: LoomwrightRunMetricKey;
      readonly state: "not_enough_data" | "not_applicable";
      readonly reason: string;
      readonly source: string;
      readonly window: { readonly from: string; readonly to: string } | null;
    };

/** D121: one run's speed figures. `shape`: one wave PR, each lane's own PR, or one item at a time. */
export interface LoomwrightRunMetricsResponse {
  readonly workspace_id: number;
  readonly run_id: string;
  readonly shape: "wave" | "per_pr" | "sequential";
  readonly parallel: number | null;
  readonly computed_at: string;
  readonly metrics: readonly LoomwrightRunMetric[];
}

/** lc-7: one `_BACKLOG*.md` plan doc, or (lc-9) a requirement folder with none: its items and the runs on it. */
export interface LoomwrightBacklogPlan {
  readonly kind: "plan" | "folder";
  readonly path: string;
  readonly origin: LoomwrightRunOrigin;
  readonly title: string;
  readonly status: string | null;
  /** Its status says it is an index document. */
  readonly index: boolean;
  /** Each checklist item's path and the plan's own check mark (the board's state is the authority). */
  /**
   * `queued_in` (D170, 2026-12-22): the newest unfinished run in this checkout whose Queue still holds the item
   * unchecked, else null; absent from an older kernel (read as none).
   */
  readonly items: readonly { readonly path: string; readonly checked: boolean; readonly run_check?: LoomwrightRunItemCheck | null; readonly run_checked_in?: string | null; readonly status?: LoomwrightItemStatus | null; readonly queued_in?: string | null }[];
  /**
   * Its runs, newest first. `parallel` and `waves` (2026-12-11, the Queue row's run state) are absent from an older
   * kernel; `waves` is null for a run with no `- parallel: N`. A lane's run file is never one of them.
   * `own` (2026-12-11): the run's `## Source` is this plan, so this plan started it; a run that only shares items with
   * the plan is `own: false`, and `shared_items` says how many of the plan's items its Queue names. Both are the
   * kernel's: the app never infers ownership (absent from an older kernel, read as not owned).
   */
  readonly runs: readonly {
    readonly run_id: string;
    readonly status: string;
    readonly origin: LoomwrightRunOrigin;
    readonly parallel?: number | null;
    readonly waves?: LoomwrightRunWaves | null;
    readonly own?: boolean;
    readonly shared_items?: number;
  }[];
}

/**
 * A parallel run's waves, read only from its run file (`wavesOf`, `kernel/src/automate/run-history.ts`): `## Current`'s
 * `wave: N`, each `wave built:` line's wave, round and PR number, whether an `auto-resume: wave_closed — <pr> merged`
 * line follows it, and how many lanes a `fleet closeout: L<n>` line closed out.
 */
export interface LoomwrightRunWaves {
  readonly current: number | null;
  readonly built: readonly { readonly wave: number | null; readonly round: number | null; readonly pr: number; readonly merged: boolean }[];
  readonly closed_out: number;
  /**
   * D99: `## Run Config`'s `- wave_mode:` (loomwright#1200): `off` is per-PR mode, each lane merged on its own PR and no
   * wave PR built. Null (or absent, from an older kernel) when the run has no such line: a wave run.
   */
  readonly mode?: "on" | "off" | null;
}

/** lc-7: the meta branch the page read: none, the one read (and its commit), or why it can't be read. */
export type LoomwrightMetaState = null | { readonly branch: string; readonly commit: string } | { readonly branch: string; readonly error: string };

/** 28r: where the meta branch was read (the kernel's mirror, or the checkout's refs) and how fresh it is. */
export interface LoomwrightMetaFreshness {
  readonly source: "mirror" | "checkout";
  /** When the mirror's copy was fetched (`mirror` only), else null. */
  readonly fetched_at: string | null;
  /** The last fetch attempt, when it failed, else null. */
  readonly last_failure: { readonly at: string; readonly reason: string } | null;
}

/** One page of a workspace's `/automate` runs, newest first. */
export interface LoomwrightAutomateRunsResponse {
  readonly workspace_id: number;
  /** Run files in the checkout, on every page together. */
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly runs: readonly LoomwrightAutomateRun[];
  /** lc-7: the checkout's meta branch, when it names one. */
  readonly meta: LoomwrightMetaState;
  /** 28r: where and when the meta branch was read; null (or absent, from an older kernel) when there is none. */
  readonly meta_freshness?: LoomwrightMetaFreshness | null;
  /** lc-7: every plan doc, newest first (the same on every page). */
  readonly plans: readonly LoomwrightBacklogPlan[];
}

export interface LoomwrightActionRunResponse {
  readonly run: LoomwrightActionRun;
}

// lc-2's two routes.

/** `PUT /loomwright/workspaces/:id/schedule`: whole minutes (at least 5), or null to turn scheduled refresh off. Exactly this key. */
export interface LoomwrightScheduleSetBody {
  readonly interval_minutes: number | null;
}

/** The workspace's schedule after the write (null: off). */
export interface LoomwrightScheduleResponse {
  readonly workspace_id: number;
  readonly schedule: LoomwrightSchedule | null;
}

/** `POST /loomwright/workspaces/:id/readiness`: the run started (or joined) in the background; its result is served on the two reads. */
export interface LoomwrightReadinessRunResponse {
  readonly workspace_id: number;
  readonly joined: boolean;
  readonly readiness: LoomwrightReadiness;
}

/** One pin entry Catch up adopted or left out. */
export interface LoomwrightCatchUpItem {
  readonly kind: "report" | "action" | "signal" | "setup";
  readonly name: string;
  readonly script: string | null;
  readonly reason: string;
}

/** Whether this Loomwright's command effects are known. `unread`: each command stays outward until a pin is written. */
export type LoomwrightCatchUpEffects = "pinned" | "declared" | "unread";

/** What the Loomwright page reads before the owner presses Catch up. */
export interface LoomwrightCatchUp {
  readonly plugin_version: string | null;
  readonly from_version: string | null;
  readonly pending: readonly LoomwrightCatchUpItem[];
  readonly withheld: readonly LoomwrightCatchUpItem[];
  readonly effects: LoomwrightCatchUpEffects;
}

/** One saved workspace the catch-up refreshed, or why its refresh did not start. */
export interface LoomwrightCatchUpProject {
  readonly workspace_id: number;
  readonly started: readonly string[];
  readonly refresh_error: string | null;
  readonly readiness_started: boolean;
}

/** `POST /loomwright/workspaces/:id/catch-up`: the entries written for this install, and the refresh started for each project on it. */
export interface LoomwrightCatchUpResponse {
  readonly workspace_id: number;
  readonly plugin_version: string;
  readonly from_version: string | null;
  readonly adopted: readonly LoomwrightCatchUpItem[];
  readonly withheld: readonly LoomwrightCatchUpItem[];
  readonly effects: LoomwrightCatchUpEffects;
  readonly projects: readonly LoomwrightCatchUpProject[];
}

// ---- The bridge: what the preload exposes as `window.api` -------------------------------

/** What the main process found when it looked for the kernel. Never carries the token. */
export type KernelConnectionState =
  | { readonly state: "connected"; readonly port: number }
  /** No `api.json`: the kernel was never started here (the "kernel not installed" state, with the setup commands). */
  | { readonly state: "not_installed"; readonly dataDir: string }
  /** `api.json` exists but its pid is gone, the Keychain token is unreadable, or the API did not answer. */
  | { readonly state: "unreachable"; readonly reason: KernelUnreachableReason; readonly answer?: KernelErrorAnswer };

/** What a kernel that did answer its status check said instead of a status (D240): the HTTP status, the code and the kernel's own words. */
export interface KernelErrorAnswer {
  readonly status: number;
  readonly body: ApiError;
}

/**
 * `connection_failed`: no connection, and none right after it either, so the kernel is down. `connection_dropped`: one call lost
 * its connection while nothing says the kernel is down. `answered_error`: the kernel answered its status check with an error.
 */
export type KernelUnreachableReason = "api_info_unreadable" | "daemon_not_running" | "token_unavailable" | "token_rejected" | "connection_failed" | "connection_dropped" | "answered_error" | "timeout";

/** One API call's outcome, as the main process hands it to the renderer. */
export type ApiResult<R> =
  | { readonly ok: true; readonly status: number; readonly body: R }
  | { readonly ok: false; readonly status: number; readonly body: ApiError }
  | { readonly ok: false; readonly status: 0; readonly connection: Exclude<KernelConnectionState, { readonly state: "connected" }> };

/** A request: `params` fill the path's `:segments`. */
export interface ApiRequest {
  readonly method: HttpMethod;
  readonly path: RoutePath;
  readonly params?: Readonly<Record<string, string | number>>;
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: unknown;
}

/** What the main process forwards from the feed: each server frame, and the socket's close. */
export type FeedRelayFrame = FeedServerFrame | { readonly type: "closed"; readonly code: number; readonly reason: string };

/** `window.api`: the ONE key the preload exposes. Every call crosses to the main process; the token never crosses back. */
/** The computer Studio's window runs on. */
export type StudioPlatform = "mac" | "windows";

export interface StudioBridge {
  /** The computer's name, for its words and keys (`src/platform/`). Optional: a bridge without it reads as the Mac. */
  readonly platform?: StudioPlatform;
  /** Where the kernel is (re-checked on every call). */
  connection(): Promise<KernelConnectionState>;
  /** One API call, made by the main process with the bearer token. */
  request<R = unknown>(request: ApiRequest): Promise<ApiResult<R>>;
  readonly feed: {
    /** Open (or reopen) the feed from `after`; frames arrive through `onFrame`. */
    subscribe(after: number): Promise<KernelConnectionState>;
    unsubscribe(): Promise<void>;
    /** Returns the unsubscribe for this listener. */
    onFrame(listener: (frame: FeedRelayFrame) => void): () => void;
  };
  /** A `loomwright-studio://` link the app was opened with (item 17), as an app route. */
  onNavigate(listener: (route: string) => void): () => void;
  /** macOS's swipe between pages: the direction only. Navigation only, never an action. */
  onHistorySwipe?(listener: (direction: "back" | "forward") => void): () => void;
  /**
   * Open one address in the system browser. The main process refuses (answers `false`) anything off its
   * allowlist: the kernel's GitHub App start page, and two GitHub settings pages. Optional so a bridge
   * without it (a test fake) compiles; a caller treats a missing method as `false`.
   */
  openExternal?(url: string): Promise<boolean>;
  /**
   * The owner's home folder (the main process answers `app.getPath("home")`; no argument), so a screen can
   * show a path as `~/…` through `formatHomePath`. Read-only. Optional so a bridge without it (a test fake)
   * compiles; a caller treats a missing member as "home unknown" and shows the path in full.
   */
  homeDir?(): Promise<string>;
  /**
   * The owner's folder picker (phase 8 item 18c): the main process opens a choose-a-folder dialog for the
   * owner's window and answers the chosen absolute path, or `null` when cancelled. No argument; the
   * renderer never reads the disk itself. Optional so a bridge without it (a test fake) compiles; a caller
   * treats a missing member as "no picker" and offers no Add folder.
   */
  chooseFolder?(): Promise<string | null>;
  /**
   * Reveals the kernel service's own log (`<dataDir>/logs/kernel.err.log`) in Finder. It takes no argument: the
   * main process resolves the path itself and never opens one from the renderer. Works with the kernel down.
   * Optional so a bridge without it (a test fake) compiles; a caller treats a missing member as `"failed"`.
   */
  revealKernelLog?(): Promise<KernelLogReveal>;
  /**
   * The app's own preferences, kept by the main process (never in the kernel's store): launch at login
   * (read from the OS on every call), notifications and the theme, plus Reveal in Finder for the data
   * folder. Optional so a bridge without it (a test fake) compiles; a caller treats a missing member as
   * "preferences unavailable".
   */
  prefs?: AppPreferencesBridge;
  /** Wright's voice (D221), kept by the main process. It plays sound and never listens. Optional, as `prefs`. */
  voice?: VoiceBridge;
  /** The microphone permission (D221). It asks macOS and opens System Settings; it never listens. Optional, as `prefs`. */
  microphone?: MicrophoneBridge;
  /** A talk with Wright (D216). It carries words and states, never sound. Optional, as `prefs`. */
  talk?: TalkBridge;
  /** Wright above other apps during a talk (D323). Optional, as `prefs`. */
  floating?: FloatingBridge;
  /** Approving a card by voice (D243): the switch and the phrase. Optional, as `prefs`. */
  voiceApproval?: VoiceApprovalBridge;
  /** The page of a browser task (D230): where it sits in the window. Optional, as `prefs`. */
  browser?: BrowserPageBridge;
  /** The question before Studio quits while a browser task works (D263). Optional, as `prefs`. */
  quit?: QuitBridge;
  /** The owner's words to hold and end a talk (D277). Optional, as `prefs`. */
  talkPhrases?: TalkPhrasesBridge;
  /** The owner's own tabs in Studio's browser (D263). Absent where they are off: then nothing of them is drawn. */
  ownTabs?: OwnTabsBridge;
  /** The sites the owner stays signed in to (D283). Absent where that is off: then nothing of it is drawn. */
  keptTabs?: KeptTabsBridge;
  /** The first start on a Windows PC (D238). Only there. */
  setup?: SetupBridge;
  /** The first start on a Mac with a Studio from a DMG (D344). Only there. */
  macSetup?: MacSetupBridge;
  /** The kernel's update: on Windows, and on a Mac with a Studio from a DMG. */
  kernelUpdate?: KernelUpdateBridge;
}

/** Why a page of the owner's isn't there, or why something it asked for didn't happen. Fixed words: never a site's. */
export const OWN_TAB_REASONS = ["not-web", "private-address", "site-password", "not-found", "bad-certificate", "could-not-load", "stopped", "crashed", "download", "not-a-page", "outside-app", "too-many-tabs", "window", "empty-window", "no-other-browser", "local-link", "not-local", "studio-address", "studio-unsure", "no-answer"] as const;
export type OwnTabReason = (typeof OWN_TAB_REASONS)[number];
export interface OwnTabTrouble {
  readonly reason: OwnTabReason;
  /** There is no page to look at. Otherwise the page is as it was, and this is only said beside it. */
  readonly instead: boolean;
  /** With `window`: where the window would lead, as scheme, site and port. With `local-link`: the host and port on this computer. Nothing else of what the page asked for. */
  readonly site?: string;
}

/** One of the owner's tabs. `address` (cut when it is very long) and `title` are a site's own words: text only, and never on their way to the kernel or a log. */
export interface OwnTab {
  readonly id: number;
  readonly address: string;
  readonly title: string;
  readonly loading: boolean;
  /** Something was loaded in it. A new tab has no page yet. */
  readonly page: boolean;
  readonly back: boolean;
  readonly forward: boolean;
  readonly trouble: OwnTabTrouble | null;
  /** A window that a page opened without an address. Studio shows it once it has a page from the web. */
  readonly empty?: true;
  /** It is in the store of the sites the owner stays signed in to. Its page may have moved to another site since. Missing for an ordinary tab. */
  readonly kept?: true;
  /** Its page comes from a program on this computer (D329). It is in a store of its own, for that one address. */
  readonly local?: true;
  /** How large its page is drawn, in percent. Missing at 100. */
  readonly zoom?: number;
  /** The owner may just have signed in here: Studio asks whether they want to stay signed in to this host (D325). A guess, and one that a page can bring about for itself. */
  readonly offer?: string;
  /** With `offer`: Studio has read the username and password typed there, and asks whether to save them (D328). The password never comes here. `username` is what the page's field held, or empty. */
  readonly login?: { readonly site: string; readonly username: string };
  /** The page asks for a password, and one is saved for this exact address, as `https://shop.example` (D333). A guess of Studio's from the page's fields. Missing while the saved ones are locked. */
  readonly fills?: string;
  /** With `fills`: which page this is. Another page has another number, also at the same address. */
  readonly fillsOn?: number;
  /** For the open tab: it has been on another site since it came to this one, so its sign-in may have gone through that. Told only where staying signed in is offered. */
  readonly through?: true;
}
export interface OwnTabsState {
  readonly tabs: readonly OwnTab[];
  /** The tab the owner has open, or null for Wright's. */
  readonly open: number | null;
  /** The open tab's page has the keyboard, so the window sees none of what the owner types there. */
  readonly keyboard: boolean;
  /** The tab whose page is kept in a corner of the other screens (D307), and whether its sound is off. Missing while there is none. */
  readonly corner?: { readonly tab: number; readonly muted: boolean };
  /** Where Find's box lies, in the window's own points. Missing while it isn't open. */
  readonly find?: WindowPlace;
}
export type OwnTabsAction =
  | { readonly do: "new" | "wright" }
  | { readonly do: "pick" | "close" | "back" | "forward" | "reload" | "stop" | "dismiss" | "not-now" | "corner" | "corner-end" | "corner-mute"; readonly tab: number }
  /** `words`: an address, or words to search for. */
  | { readonly do: "open"; readonly tab: number; readonly words: string }
  /** One step larger or smaller, or back to 100%. For this tab alone (D314). */
  | { readonly do: "zoom"; readonly tab: number; readonly way: "in" | "out" | "reset" }
  /** Opens Find's box over the open tab's page, or gives it the keyboard (D315). What is typed there goes past the window. */
  | { readonly do: "find"; readonly tab: number }
  /** Opens the page's address in the owner's own browser. `address` is the one the owner sees, so that another can't take its place under the press. */
  | { readonly do: "outside"; readonly tab: number; readonly address: string }
  /** The window that was held back. `site` is the one the owner saw, so that another can't take its place under the press. */
  | { readonly do: "open-window"; readonly tab: number; readonly site: string };

/** A part of the window, in its own pixels, as `getBoundingClientRect` gives it. */
export interface WindowPlace {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** What Studio draws over the page: nothing, something the owner can leave alone, or a dialog, which also takes the keyboard. */
export type PageCover = "none" | "over" | "dialog";

/**
 * The text of the page the owner has open, as it would go to Wright (D299), or why it can't: it has a password field, its site forbids
 * reading by programs, it has no text, or it couldn't be read. A site's own words: text only, and to the kernel only by the owner's press.
 */
export type OwnPageText =
  | { readonly ok: true; readonly site: string; readonly text: string; readonly words: number; /** The page is longer than what goes. */ readonly cut: boolean }
  | { readonly ok: false; readonly why: "password" | "forbidden" | "empty" | "unread" };

/** A page of the owner's held still for them to pick parts of (D302): a picture of what is in sight, and what lies where on it. Fields and frames are covered in the picture. */
export type OwnPageStill =
  | {
      readonly ok: true;
      /** As `data:image/png;base64,…`, one pixel for each point. */
      readonly picture: string;
      readonly width: number;
      readonly height: number;
      /** How large one point of the page is in it: 1 unless the owner made the page larger or smaller. */
      readonly scale: number;
      /** From the outermost to the innermost. */
      readonly parts: readonly (PagePart & { readonly at: WindowPlace })[];
    }
  | { readonly ok: false; readonly why: "password" | "forbidden" | "unread" };

/** `window.api.ownTabs`. The main process has the pages; the window has what it draws around them. */
export interface OwnTabsBridge {
  get(): Promise<OwnTabsState>;
  act(action: OwnTabsAction): Promise<void>;
  /** Where the open tab's page goes, or null, and what lies over that place. Answers whether the page is there. `corner`: the place of the page in the corner. */
  place(place: WindowPlace | null, cover: PageCover, corner?: true, findFree?: boolean): Promise<boolean>;
  /** Reads the open tab's page once, for the owner to see, if it is still the one at `address`. Never a kept tab's. Optional: a window without it offers only the address. */
  read?(tab: number, address: string): Promise<OwnPageText>;
  /** A picture of the open tab's page as it is in sight, and its parts, under the same conditions. */
  still?(tab: number, address: string): Promise<OwnPageStill>;
  /** How much larger Studio's window is drawn than its pages are. */
  zoom?(): number;
  onState(listener: (state: OwnTabsState) => void): () => void;
}

/** `window.api.quit`: the main process asks, the window draws the question and answers. */
export interface QuitBridge {
  /** Whether the question is waiting: for a window that opened after it was asked. */
  waits(): Promise<boolean>;
  onAsked(listener: () => void): () => void;
  answer(how: "close" | "quit" | "cancel"): Promise<void>;
}

/** `window.api.browser`. The window names a place and learns which page is there; never its content. */
export interface BrowserPageBridge {
  /** Whether this Studio may show the page at all: not on a system where keeping the owner's input off it is unproven. */
  can(): Promise<boolean>;
  /** Puts the page there and keeps it there, also when the task's next page opens; null puts it in the background. Answers whether it is shown now. */
  place(place: WindowPlace | null): Promise<boolean>;
  /** The address of the page while it is in the window, also after it moved itself; null once it isn't. Text from a page. */
  onShown(listener: (address: string | null) => void): () => void;
}

/** A site the owner stays signed in to. */
export interface KeptSite {
  readonly name: string;
  /** Since when, as ISO time. */
  readonly since: string;
  /** Its sign-in is in the locked file. If not, it is gone with the next lock. */
  readonly saved: boolean;
  /** Its open tabs, as `OwnTab.id`. */
  readonly tabs: readonly number[];
}
export interface KeptTabsLock {
  readonly locked: boolean;
  /** How many tabs come back with the next unlock. */
  readonly waiting: number;
}
export interface KeptTabsState extends KeptTabsLock {
  /** The owner's finger can lock and open something here now. */
  readonly ready: boolean;
  /** Sign-ins are saved. */
  readonly saved: boolean;
  /** None while locked. */
  readonly sites: readonly KeptSite[];
  /** The hosts in the owner's ordinary tabs where Studio doesn't ask, because they said "Never for this site". None while saved sign-ins are locked. "unreadable": that list can't be read, so Studio asks nowhere. */
  readonly never?: readonly string[] | "unreadable";
  /** The saved logins, without their passwords (D328). Missing while locked. */
  readonly logins?: readonly KeptLogin[];
  /** `lost`: the list of logins can't be opened. `later`: not now, or not by this Studio. `older`: logins are there that the list doesn't name, so it may be an older one. */
  readonly loginsTrouble?: "lost" | "later" | "older";
}
export interface KeptLogin {
  /** Another one after each change. */
  readonly id: string;
  /** The exact address it is for, as `https://shop.example`. */
  readonly site: string;
  readonly username: string;
}
export type KeptTabsAction =
  /** `host`: the site's name as the owner saw it when they pressed. */
  | { readonly do: "keep" | "never" | "ask-again"; readonly tab: number; readonly host: string }
  /** The owner's answer to the question after a sign-in. At least one of the two. */
  | { readonly do: "remember"; readonly tab: number; readonly host: string; readonly stay: boolean; readonly login: boolean }
  /** `password`: a new one. It is the only password that ever passes the window, on its way in. */
  | { readonly do: "change-login"; readonly id: string; readonly username: string; readonly password?: string }
  | { readonly do: "delete-login" | "open-login"; readonly id: string }
  /** The owner pressed "Fill in". `site`: the address they were shown. The password goes from the locked file to that page, never through the window. */
  | { readonly do: "fill-login"; readonly tab: number; readonly id: string; readonly site: string }
  | { readonly do: "delete-all-logins" }
  | { readonly do: "save" | "open" | "sign-out"; readonly name: string }
  | { readonly do: "unlock" | "lock" | "sign-out-of-everything" };
/**
 * `refused`: the saved sign-ins can't be opened any more. `no-room`: too many tabs are open. The rest is about keeping: see
 * `KeepRefusal` in `electron/browser/signed-in.ts`. `unsure`: a page went or got stuck while a password was filled in.
 */
export type KeptTabsWhy = "cancelled" | "refused" | "failed" | "no-room" | "not-lasting" | "already" | "no-finger" | "locked" | "moved" | "off" | "bad-login" | "full" | "unsure";
/** After keeping, and `left` also after signing out of one site. `left`: an ordinary tab may still be signed in there. `also`: kept sites that had signed in through this one. */
/** `unsaved`: kept, but the file couldn't be written. */
/** `login`, after "remember": what came of the password, where it was to be saved. The rest is then about staying signed in, or `ok` says the same of the password if that wasn't asked for. */
export type KeptTabsAnswer = ({ readonly ok: true; readonly left?: true; readonly unsaved?: true; readonly also?: readonly string[] } | { readonly ok: false; readonly why: KeptTabsWhy }) & { readonly login?: "saved" | KeptTabsWhy };

/** `window.api.keptTabs`. */
export interface KeptTabsBridge {
  /** Asks nobody. */
  get(): Promise<KeptTabsState>;
  /** May take as long as the owner takes with their finger. */
  act(action: KeptTabsAction): Promise<KeptTabsAnswer>;
  onChange(listener: (now: KeptTabsLock) => void): () => void;
}

/** What Studio needs of a Windows PC. Chosen, not measured. */
export const PC_NEEDS = Object.freeze({ build: 22_000, memory_gb: 8, free_gb: 10 });

/** What the main process read of the PC. `null` and `unknown` are "Windows didn't say", never a no. */
export interface WindowsPc {
  /** Windows' own build number: 22000 and up is Windows 11. */
  readonly build: number;
  /** Whether this copy of Studio is made for the PC's processor. */
  readonly chip_fits: boolean;
  readonly memory_gb: number | null;
  /** The drive that would hold Studio's Linux ("C:"), and its free space. */
  readonly drive: string;
  readonly free_gb: number | null;
  readonly virtualization: "on" | "off" | "unknown";
  /** Linux on Windows (WSL). `off` also while Windows waits for a restart. */
  readonly linux: "on" | "off" | "old" | "not_allowed";
}

/** Why this PC can't run Studio yet. `unknown`: Windows didn't answer. */
export type SetupBlock = "windows_old" | "chip" | "memory" | "space" | "virtualization" | "not_allowed" | "unknown";

/** Why a step stopped. */
export type SetupStop =
  | "space"
  /** Windows couldn't start Linux at all. */
  | "virtualization"
  /** This copy of Studio has no Linux in it. */
  | "no_file"
  /** Another, unfinished Linux has Studio's name. */
  | "name_taken"
  /** A Linux's disk is in Studio's folder and Windows doesn't know it. */
  | "unknown_disk"
  /** Windows holds on to a half-copied Linux. */
  | "busy"
  | "no_answer"
  | "windows"
  | "kernel";

export interface SetupFailure {
  readonly at: "turn_on" | "linux" | "kernel";
  readonly why: SetupStop;
  /** When, as ISO time. */
  readonly when: string;
  /** Windows' own code or Studio's word for it. */
  readonly code: string;
  /** What Windows said, without the owner's folder. */
  readonly said?: string;
}

/** Where the first start is. Nothing on the PC has changed before `turning_on` or `linux`. */
export type SetupState =
  /** Nothing to set up: Studio opens as always. */
  | { readonly step: "none" }
  | { readonly step: "checking" }
  /** Waits for the owner's one yes. `refused`: Windows' question was answered with no. */
  | { readonly step: "ready"; readonly pc: WindowsPc; readonly refused: boolean }
  | { readonly step: "blocked"; readonly pc: WindowsPc | null; readonly why: SetupBlock }
  /**
   * `asking`: Windows' question for an administrator is still open. `long`: it takes longer than it should. Windows is
   * still waited for, and `check` looks whether the part is on. `looked`: when that last found it wasn't, as ISO time.
   */
  | { readonly step: "turning_on"; readonly asking: boolean; readonly update: boolean; readonly long?: { readonly looked: string | null } }
  /** `refused`: Windows didn't restart when asked. */
  | { readonly step: "restart"; readonly refused: boolean }
  | { readonly step: "linux"; readonly percent: number }
  | { readonly step: "kernel" }
  /** The kernel runs: the Claude key, GitHub and the first project, each of which can wait (D267). */
  | { readonly step: "accounts" }
  | { readonly step: "failed"; readonly failure: SetupFailure };

/** What the owner can press. The main process does only what fits the step it is at. */
export const SETUP_ACTIONS = ["go", "check", "restart", "later", "help", "open"] as const;
export type SetupAction = (typeof SETUP_ACTIONS)[number];

/** D267: the page of Anthropic's Console that makes an API key. The first start opens it, and the main process allows it. */
export const KEY_PAGE = "https://platform.claude.com/settings/keys";

/**
 * Why the last try to change the kernel came to nothing. `damaged`: the file isn't the one that was made. `no_claude`: it
 * lacks the Claude tool, which the one in use has. `copy`: Linux didn't take it. `no_start`: it was changed, didn't start, and the old one was put back. `interrupted`: the PC or Studio
 * ended in the middle, and the old one was put back.
 */
/** `no_kernel`, on a Mac: it didn't start, and the one from before doesn't run either. */
export type KernelUpdateStop = "damaged" | "no_claude" | "copy" | "no_start" | "interrupted" | "no_kernel";

/** Whether the kernel is the one that came with this Studio, and the way there: on Windows (D238), and on a Mac with a Studio from a DMG (D344). */
export type KernelUpdate =
  | { readonly state: "none" }
  /** Another one came with this Studio. `fits`: the one in use can work with this Studio. */
  | { readonly state: "offered"; readonly fits: boolean; readonly failed?: KernelUpdateStop }
  /** D344: the kernel was installed from the code. It stays unless the owner wants the change. `kept`: they said that it stays. */
  | { readonly state: "own"; readonly kept: boolean; readonly failed?: KernelUpdateStop }
  | { readonly state: "copying"; readonly percent: number }
  /** The running sessions finish, and no new one starts unless `holds` is false (on a Mac). `null`: how many isn't known. */
  | { readonly state: "waiting"; readonly running: number | null; readonly holds?: false }
  | { readonly state: "changing" }
  /** They don't fit, and this Studio brought no other. */
  | { readonly state: "misfit" }
  /** The old kernel could not be put back. */
  | { readonly state: "stuck" };

export interface KernelUpdateBridge {
  get(): Promise<KernelUpdate>;
  /** The owner's yes. */
  start(): Promise<KernelUpdate>;
  /** Don't wait any more. Too late once the kernel is being changed. */
  stop(): Promise<KernelUpdate>;
  /** D344: the kernel from the code stays. Only on a Mac. */
  keep?(): Promise<KernelUpdate>;
}

export interface SetupBridge {
  get(): Promise<SetupState>;
  /** `go`: the yes, or try again. `check`: read the PC again. `help`: open Windows' own page for the reason shown. `open`: from the accounts to Studio. */
  press(action: SetupAction): Promise<void>;
  onState(listener: (state: SetupState) => void): () => void;
}

/**
 * What `revealKernelLog` answers: `revealed` (Finder was asked to show the log), `missing` (there is no such file,
 * or it is not a regular file; nothing was revealed) or `failed` (any other error; nothing was revealed).
 */
export type KernelLogReveal = "revealed" | "missing" | "failed";

/** The theme the owner picked; `system` follows macOS. The main process applies it to `nativeTheme.themeSource`. */
export type ThemePreference = "system" | "light" | "dark";

export type BrowserTaskPlace = "background" | "window";

/** Where words typed in the owner's own tabs go (D263). A short list, because whatever stands here gets every search. The first is the default. */
export const SEARCH_ENGINES = ["duckduckgo", "google", "bing", "brave", "ecosia"] as const;
export type SearchEngine = (typeof SEARCH_ENGINES)[number];

/** The app's own preferences, as the main process reports them. */
export interface AppPreferences {
  /**
   * Launch at login, read from the OS each time, never from a stored value. `status` is the OS's own word
   * for the login item where it gives one (macOS 13+: `enabled`, `not-registered`, `requires-approval`,
   * `not-found`), else `null`; `enabled` can be `false` while `status` says `requires-approval`.
   */
  readonly launchAtLogin: { readonly enabled: boolean; readonly status: string | null };
  readonly theme: ThemePreference;
  /** Where a browser task starts (D230). Absent reads as `background`. */
  readonly browserTasks?: BrowserTaskPlace;
  /** Absent reads as the first of `SEARCH_ENGINES`. */
  readonly searchEngine?: SearchEngine;
  /**
   * Only in `set`'s answer, when the change could not be written to disk: it holds until the app quits (D240). The
   * system's own code for why (`ENOSPC`), or `unknown`; never a path.
   */
  readonly unsaved?: string;
}

/** What `prefs.set` accepts: known keys with valid values only. Anything else is refused whole and the state comes back unchanged. */
export interface AppPreferencesPatch {
  readonly launchAtLogin?: boolean;
  readonly theme?: ThemePreference;
  readonly browserTasks?: BrowserTaskPlace;
  readonly searchEngine?: SearchEngine;
}

/** `window.api.prefs`: three calls over three owner-only IPC channels. The renderer sends no path and names no channel. */
export interface AppPreferencesBridge {
  get(): Promise<AppPreferences>;
  /** Applies a valid patch and answers the state read back afterwards; an invalid patch changes nothing and answers the current state. */
  set(patch: AppPreferencesPatch): Promise<AppPreferences>;
  /** Opens the main process's own resolved data folder in Finder (it takes no path); `false` if it could not be opened. */
  revealDataDir(): Promise<boolean>;
}

/** One of this Mac's English voices. `region` is its country code ("IN"). */
export interface VoiceOption {
  readonly name: string;
  readonly region: string;
}

/** How fast Wright speaks, in words a minute. Measured on macOS 26: many voices sound the same below 150, and between steps smaller than this. */
export const VOICE_SPEED = Object.freeze({ min: 150, max: 300, step: 25, normal: 200 });

/** The one sentence Play sample speaks. Shown on the page, and spoken by the main process from here. */
export const VOICE_SAMPLE = "Lane 34 is waiting on you. Its pull request is ready, and every check has passed. Shall I open the card?";

export interface VoiceSettings {
  /** Empty when macOS listed none, or couldn't be asked (`unread`). */
  readonly voices: readonly VoiceOption[];
  /** The voice Wright uses: the owner's pick, or the default. `null` when there is none at all. */
  readonly voice: string | null;
  readonly wordsPerMinute: number;
  /** The owner's pick when it is no longer on this Mac; `voice` is then the default. */
  readonly gone: string | null;
  /** The list couldn't be read, so no voice here says nothing about this Mac's: the system's code for why, or `unknown`. */
  readonly unread?: string;
  /** Only in `set`'s answer, when the change couldn't be written: the rest is what is still kept. The system's code, or `unknown`. */
  readonly unsaved?: string;
}

/** What `voice.set` accepts: a listed voice, a speed on the scale, or both. Anything else changes nothing. */
export interface VoicePatch {
  readonly voice?: string;
  readonly wordsPerMinute?: number;
}

/** How a sample ended. */
export type VoicePlayed = "played" | "stopped" | "failed";

export interface VoiceBridge {
  get(): Promise<VoiceSettings>;
  set(patch: VoicePatch): Promise<VoiceSettings>;
  /** Speaks `VOICE_SAMPLE` in the chosen voice and answers when it has ended. */
  play(): Promise<VoicePlayed>;
  stop(): Promise<void>;
  /** Opens the System Settings page where macOS downloads voices. `false` when it couldn't. */
  more(): Promise<boolean>;
}

/**
 * Whether Studio may use the microphone: `ask` (macOS was never asked), `allowed`, `refused`, `blocked` (the Mac's own
 * settings, so nobody can be asked), `none` (no microphone found), `restart` (allowed after a refusal in this run, which
 * Studio picks up when it starts again) or `unknown` (macOS couldn't be read).
 */
export type MicrophoneState = "ask" | "allowed" | "refused" | "blocked" | "none" | "restart" | "unknown";

export interface MicrophoneBridge {
  get(): Promise<MicrophoneState>;
  /** Shows macOS's question if it was never answered; answers the state after it. */
  ask(): Promise<MicrophoneState>;
  /** Opens the microphone page of System Settings. `false` when it couldn't. */
  openSettings(): Promise<boolean>;
}

/**
 * What pressing Start talk came to: `started`, or why not. A `MicrophoneState` means what it means there; `older` is a Mac
 * without macOS 26 or Apple silicon, `missing` a Studio built without the listening helper; `phrase`: approving by voice is on,
 * and the owner's phrase can't be read, so it couldn't be kept from Wright (D243).
 */
export type TalkStart = "started" | "older" | "missing" | "phrase" | Exclude<MicrophoneState, "allowed">;

/**
 * Why the microphone closed. `stopped` is the owner's press or the window going away, and isn't told to the window; `locked`, `asleep`, `dark` (the screen turned
 * off) and `longest` are the main process, and the first three only put the talk on hold (D221); `files` (Apple's speech
 * files are not on this Mac), `permission`, `sound` (no sound arrives) and `broken` are the listening helper.
 */
export type TalkEnd = "stopped" | "locked" | "asleep" | "dark" | "longest" | "files" | "permission" | "sound" | "broken";

/** What the main process tells the window during a talk. `live` is the turn so far; `turn` is a finished one. */
export type TalkEvent =
  /** `last-minute`: the longest talk is a minute away. */
  | { readonly t: "ready" | "thinking" | "noise" | "last-minute" }
  | { readonly t: "level"; readonly n: number }
  | { readonly t: "live" | "turn"; readonly text: string }
  /** Right before a `turn`: it was much softer than the ones before it, or other sounds went with it. */
  | { readonly t: "about"; readonly faint: boolean; readonly noise: boolean }
  | TalkVoice
  /** D243: what was said had the owner's approval phrase in it, or something close, so it goes nowhere. */
  | { readonly t: "kept-back" }
  /** D243: the talk waits to start: macOS asks the owner about the Keychain, where the phrase's key is. */
  | { readonly t: "keychain" }
  | TalkCard
  | { readonly t: "ended"; readonly why: TalkEnd };

/**
 * D243: a card being approved by voice. It never holds what the owner said. `until` is a time as `Date.now()` gives it.
 * `over`: `sent`, `approved` (or `unsent`: approved, and Gmail didn't confirm it), `unclear` (the kernel stopped answering), or why the card still waits. `text` is the
 * sentence that says why it needs a press.
 */
export type TalkCard = { readonly t: "card" } & (
  | { readonly s: "reading"; readonly id: number; readonly now: string; readonly rest: string }
  | { readonly s: "listening"; readonly id: number; readonly ask: string; readonly until: number; readonly again?: "yes" | "wrong" | "early" }
  | { readonly s: "again"; readonly id: number; readonly why: "yes" | "wrong" }
  /** The phrase was heard. Studio says so, and then sounds the tone. */
  | { readonly s: "heard"; readonly id: number; readonly says: string }
  | { readonly s: "stopping"; readonly id: number; readonly until: number }
  | { readonly s: "sending"; readonly id: number }
  | {
      readonly s: "over";
      readonly id: number | null;
      readonly how: "approved" | "sent" | "unsent" | "unclear" | "kept" | "no" | "quiet" | "wrong" | "press" | "pressed" | "changed" | "noise" | "deaf" | "voice" | "failed" | "off" | "none" | "hold" | "mute" | "end-talk" | "ended";
      readonly text?: string;
    }
);

/** How much humour Wright has in a talk. */
export const TALK_TONES = ["off", "light", "playful"] as const;
export type TalkTone = (typeof TALK_TONES)[number];
export const TALK_TONE: TalkTone = "light";

/** D243: which cards to read: those that the owner's spoken message asked for, one of them, or all that wait. */
export type TalkCards = { readonly message: number } | { readonly card: number } | { readonly all: true };

/** Why words can't be an approval phrase: under three words, too long, everyday words, or words Studio uses itself. */
export type PhraseWeakness = "short" | "long" | "common" | "taken";

/** D243: approving by voice, as Settings shows it. The phrase itself is never here. */
export interface VoiceApprovalState {
  /** `null`: the kernel didn't answer. */
  readonly on: boolean | null;
  /** When the phrase was set, or `null` for none. */
  readonly since: IsoTime | null;
  /** Studio has no phrase it can read although one is needed: the Keychain said no, or the file is damaged or gone. */
  readonly unreadable: boolean;
}

/** How often the owner says a phrase before it is kept. */
export const VOICE_TRIES = 3;
/** One time the owner said the phrase to try it: what the Mac wrote, and whether that is close enough to it. */
export interface PhraseTry {
  readonly n: number;
  readonly words: string;
  readonly same: boolean;
}
/** How listening for a phrase ended. `works`: it can be saved. */
export type PhraseHeard = "works" | "differs" | "heard" | "quiet" | "talking" | "stopped" | Exclude<TalkStart, "started" | "phrase"> | TalkEnd;

export interface VoiceApprovalBridge {
  get(): Promise<VoiceApprovalState>;
  /** Turns it off, or on again with the phrase that is kept. Rejects when nothing changed. */
  set(on: boolean): Promise<VoiceApprovalState>;
  /** Whether these words could be a phrase; `null` when they could. */
  weakness(text: string): Promise<PhraseWeakness | null>;
  /** Opens the microphone once, to pick a phrase by saying it (`null`), or three times to try `text`. `onTry` tells each. */
  listen(text: string | null): Promise<PhraseHeard>;
  onTry(listener: (heard: PhraseTry) => void): () => void;
  /** Closes the microphone, and forgets what was tried. */
  cancel(): Promise<void>;
  /** Keeps the phrase that was just tried, and turns approving by voice on. Rejects when it couldn't. */
  save(): Promise<VoiceApprovalState>;
}

/** What a talk phrase does (D221). The words that start one come here once starting by name works. */
export type TalkPhraseKind = "hold" | "end";
export interface TalkPhrase {
  /** Small letters, no signs. */
  readonly text: string;
  /** Other ways the Mac writes it down, which count too. */
  readonly heard: readonly string[];
}
export type TalkPhrases = Readonly<Record<TalkPhraseKind, readonly TalkPhrase[]>>;
export const TALK_PHRASES_MOST = 3;
/** What Studio begins with (D239), and what Reset brings back. The Mac often writes "end the talk" as "and the talk". */
export const TALK_PHRASES: TalkPhrases = Object.freeze({
  hold: [{ text: "hold on", heard: [] }, { text: "one moment", heard: [] }],
  end: [{ text: "end the talk", heard: ["and the talk"] }, { text: "finish the talk", heard: [] }],
});
/**
 * Why words can't hold or end a talk: `taken`, they have a job already or are too close to words that do; `mine`, the owner has
 * nearly the same one; `full`, there are three; `unread`, Studio can't read the approval phrase to compare them with it.
 */
export type TalkPhraseProblem = "empty" | "long" | "taken" | "mine" | "full" | "unread";
/** How trying one ended. `works`: it can be saved. */
export interface TalkPhraseTried {
  readonly how: PhraseHeard;
  /** How many of the three the Mac wrote down as the phrase, or in one of `ways`. */
  readonly heard: number;
  readonly ways: readonly string[];
  /** People say it all the time, so the talk may stop by accident. */
  readonly often: boolean;
  readonly problem: TalkPhraseProblem | null;
}

/** D277: the owner's own words to hold and end a talk. A change counts the next time a talk starts or carries on. */
export interface TalkPhrasesBridge {
  get(): Promise<TalkPhrases>;
  check(kind: TalkPhraseKind, text: string): Promise<TalkPhraseProblem | null>;
  /** Opens the microphone once, to pick a phrase by saying it (`null`), or three times to try `text`. `onTry` tells each. */
  listen(kind: TalkPhraseKind, text: string | null): Promise<TalkPhraseTried>;
  onTry(listener: (heard: PhraseTry) => void): () => void;
  /** Closes the microphone, and forgets what was tried. */
  cancel(): Promise<void>;
  /** Keeps the phrase that was just tried. This, `remove` and `reset` reject when nothing changed. */
  save(): Promise<TalkPhrases>;
  /** The last one can't be removed. */
  remove(kind: TalkPhraseKind, text: string): Promise<TalkPhrases>;
  reset(kind: TalkPhraseKind): Promise<TalkPhrases>;
}

/**
 * How Wright's voice is getting on with answer `n`: `on` as sentence `i` begins, `done` when all of it was said, `cut` when
 * it was ended first (the owner spoke, or `hush`), `failed` when this Mac couldn't make the sound.
 */
export type TalkVoice =
  | { readonly t: "voice"; readonly s: "on"; readonly n: number; readonly i: number }
  | { readonly t: "voice"; readonly s: "done" | "cut" | "failed"; readonly n: number };

/** What the window gives the voice: sentence `i` of answer `n`, that no more of `n` is coming, or to end `n` and all before it at once. */
export type TalkSpeak =
  | { readonly t: "say"; readonly n: number; readonly i: number; readonly text: string }
  | { readonly t: "end" | "hush"; readonly n: number };

/** The choices Settings offers for when a talk rests and ends (D221). `null`, Never, is always one of them. */
export const TALK_LIMIT_CHOICES = Object.freeze({
  /** Seconds nobody speaks before the talk goes on hold. */
  quiet: [30, 60, 120, 300],
  /** Minutes on hold before it ends. */
  held: [10, 30, 120],
  /** The longest talk in minutes, not counting time on hold. */
  longest: [15, 30, 60, 120],
} as const);
export type TalkLimits = { readonly [K in keyof typeof TALK_LIMIT_CHOICES]: (typeof TALK_LIMIT_CHOICES)[K][number] | null };
export const TALK_LIMITS: TalkLimits = Object.freeze({ quiet: 60, held: 30, longest: 30 });

export interface TalkBridge {
  tone(): Promise<TalkTone>;
  /** Rejects when it can't be saved, and then nothing changed. */
  setTone(tone: TalkTone): Promise<TalkTone>;
  /** Opens the microphone, for a new talk or one on hold. Only the owner's press calls it. */
  start(): Promise<TalkStart>;
  /** Closes the microphone and ends Wright's voice, as `stop`, but the talk goes on at the next `start`. */
  hold(): Promise<void>;
  /**
   * D310: closes the microphone, and the talk goes on: `speak` still works. The next `start` opens it again. A talk on hold goes on
   * without it. `false`: no talk is on.
   */
  mute(): Promise<boolean>;
  /** Closes the microphone, and ends Wright's voice, at once. */
  stop(): Promise<void>;
  /** Wright's voice, only during a talk. Outside one it does nothing. */
  speak(part: TalkSpeak): Promise<void>;
  limits(): Promise<TalkLimits>;
  /** One or more of the choices above. Anything else changes nothing. Counts from the next talk. */
  setLimits(patch: Partial<TalkLimits>): Promise<TalkLimits>;
  /** D243: reads these cards to the owner, who may approve one with their phrase. `false`: that is off, and nothing was done. Answers when it is over. */
  cards(which: TalkCards): Promise<boolean>;
  /** Stops the card that is read, answered or about to be approved: it waits. */
  stopCard(): Promise<void>;
  onEvent(listener: (event: TalkEvent) => void): () => void;
}

/** The owner's choices for Wright above other apps (D323). `small`: it begins as only Wright. */
export interface FloatingSettings {
  readonly on: boolean;
  readonly small: boolean;
}
export const FLOATING_SETTINGS: FloatingSettings = Object.freeze({ on: false, small: false });

export const FLOATING_STATES = ["starting", "listening", "working", "speaking", "muted", "hold", "needs"] as const;
export type FloatingState = (typeof FLOATING_STATES)[number];
/** What the button with the microphone does now. `opening`: it is on its way, and a press keeps it closed. */
export const FLOATING_MICS = ["mute", "unmute", "carry-on", "opening", "none"] as const;
export type FloatingMic = (typeof FLOATING_MICS)[number];
/** A press that is about the talk. Each says what the owner saw, so one that comes after a change does nothing. */
export const FLOATING_PRESSES = ["mute", "unmute", "carry-on", "end"] as const;
export type FloatingPress = (typeof FLOATING_PRESSES)[number];

/** All that the floating window is told of a talk. Never what is on a card. */
export interface FloatingShown {
  readonly state: FloatingState;
  readonly mic: FloatingMic;
  /** The state in a word. */
  readonly title: string;
  readonly words: string;
  /** How loud it is, 0 to 5. */
  readonly level: number;
  /** How often something began to need the owner during this talk. */
  readonly needs: number;
}

/**
 * Where the owner looks, for what Studio's window tells of a talk. `off`: the setting is, and nothing is told. `front`: at
 * Studio itself. `away`: at another app, and the floating window isn't there. `seen`: it is, and the level is told too.
 */
export type FloatingWants = "off" | "front" | "away" | "seen";

export interface FloatingBridge {
  /** Null: this copy of Studio can't float. */
  get(): Promise<FloatingSettings | null>;
  /** Rejects when it can't be saved, and then nothing changed. */
  set(patch: Partial<FloatingSettings>): Promise<FloatingSettings>;
  wants(): Promise<FloatingWants>;
  onWants(listener: (wants: FloatingWants) => void): () => void;
  /** `null`: no talk is on. */
  tell(shown: FloatingShown | null): Promise<void>;
  onPress(listener: (press: FloatingPress) => void): () => void;
}

/** D143: what kind of AI tool a detected CLI is: runs Studio's sessions, a Loomwright routed step, listed only, or a plain tool. */
export type DetectKind = "anthropic" | "routed" | "listed" | "tool";

/** D143: one CLI the kernel looked for on this Mac, presence-only. `login` is null when Studio runs no login check for it. */
export interface DetectedCli {
  readonly id: string;
  readonly name: string;
  readonly kind: DetectKind;
  readonly found: boolean;
  readonly dir: string | null;
  readonly version: string | null;
  readonly login: "logged_in" | "not_logged_in" | "unknown" | null;
}

/** D143: one model an idle session on a provider is offered (`supportedModels()`), as a picker shows it. */
export interface DetectedModel {
  readonly value: string;
  readonly resolved: string | null;
  readonly display_name: string;
  readonly description: string;
  readonly effort: readonly string[];
}

/** D143: a provider's model list: `ok`, or `unavailable` (its credential isn't ready, or the list failed) with any earlier list. */
export type DetectedModels =
  | { readonly status: "ok"; readonly read_at: string; readonly rows: readonly DetectedModel[] }
  | { readonly status: "unavailable"; readonly reason: "provider_not_ready" | "list_failed"; readonly read_at: string | null; readonly rows: readonly DetectedModel[] };

/** D143: `GET /detect` and `POST /detect/refresh`: what this Mac has, presence-only. Never a value of a secret. */
export interface DetectResponse {
  readonly checked_at: string;
  /** False when the login shell could not be read: CLIs then read not found and every `env[].set` is null. */
  readonly shell_ok: boolean;
  readonly ai: readonly DetectedCli[];
  readonly tools: readonly DetectedCli[];
  readonly env: readonly { readonly name: string; readonly set: boolean | null }[];
  readonly files: readonly { readonly id: string; readonly name: string; readonly present: boolean }[];
  readonly mcp_servers: readonly { readonly source: string; readonly name: string; readonly found: boolean; readonly servers: readonly string[] }[];
  readonly apps: readonly { readonly id: string; readonly name: string; readonly present: boolean }[];
  /** Per auth provider id. */
  readonly models: Readonly<Record<string, DetectedModels>>;
  /** The auth provider this kernel's sessions run on, whose models a picker offers; null when the kernel doesn't say. */
  readonly in_use?: string | null;
}

/** D201: one AI tool's sign-in, by its own free check. `signed in` never says a Loomwright run can use it. */
export interface SignInRow {
  readonly id: string;
  readonly name: string;
  /** Null when this Mac could not be read: not the same as not installed. */
  readonly found: boolean | null;
  /** Null unless found. `unknown`: it didn't answer in time, or not in words Studio knows. */
  readonly login: "logged_in" | "not_logged_in" | "unknown" | null;
  /** Only when the tool says which. */
  readonly via: "account" | null;
  /** Null when the list was not read. */
  readonly models: readonly { readonly id: string; readonly label: string; readonly default: boolean }[] | null;
}

/** D201: `GET /detect/sign-ins` and `POST /detect/sign-ins/refresh`. Never an account name, an email or a credential. */
export interface SignInsResponse {
  readonly checked_at: string;
  readonly tools: readonly SignInRow[];
}

/** D313: `PUT /settings/notifications`, its body and its answer. A session's write is refused. */
export interface NotificationsSwitch {
  readonly on: boolean;
}

/** lq8 (D60): `PUT /settings/runs-auth-provider`: the provider Loomwright's runs use, or `null` for Studio's session provider. */
export interface RunsProviderChoiceBody {
  readonly provider: string | null;
}

/** Its answer: 202 when the kernel restarts on it (or records it for its next start), 200 when already in use. Refusals as the D42 switch's. */
export interface RunsProviderChoiceResponse {
  readonly in_use: string | null;
  readonly chosen: string | null;
  readonly restarting: boolean;
}

/** D61: one Ready check row; `fix_tab` names the project tab that has its fix (null: none to link). */
export interface ReadyCheckRow {
  readonly id: "base_branch" | "checkout_branch" | "github" | "runs" | "lanes";
  readonly state: "ok" | "warn" | "unknown";
  readonly text: string;
  readonly fix_tab: "queue" | "setup" | null;
  /** D72: an action the row offers in place (`pull`: the owner's guarded fast-forward), or null. */
  readonly action: "pull" | null;
}

/** D61: `GET`/`POST /loomwright/workspaces/:id/ready-check`: the checkout's Ready check (`POST` reads GitHub again now). */
export interface ReadyCheckResponse {
  readonly workspace_id: number;
  readonly base_branch: string;
  readonly base_source: "config" | "default";
  readonly rows: readonly ReadyCheckRow[];
  readonly remote: { readonly checked_at: IsoTime; readonly commit: string | null; readonly reason: string | null } | null;
  readonly remote_running: boolean;
  readonly attention: number;
}

/**
 * D72: `POST /loomwright/workspaces/:id/ready-check/pull`, the owner's Pull: the checkout's base branch fast-forwarded
 * to GitHub's, and the Ready check as it reads after. Refusals (409): `busy` (with `blockers`), `kill_switch_engaged`,
 * `pull_running`, `not_fast_forward`, `checked_out_elsewhere`, `local_filter`, `fetch_failed`, `git_refused`,
 * `no_local_branch`, `not_a_checkout`, `no_repo`; nothing changed in any of them. Refused to a kernel-started session.
 */
export interface ReadyPullResponse {
  readonly pull: { readonly ok: true; readonly branch: string; readonly from: string; readonly to: string; readonly moved: "none" | "ref" | "files"; readonly message: string };
  readonly check: ReadyCheckResponse;
}

/** D62: a version read from one of Claude Code's plugin files, or why there is none. */
export interface PluginVersionRead {
  readonly version: string | null;
  readonly reason: string | null;
}

/** D62: one of Update Loomwright's two commands as it ran (`command` is for display; it never runs through a shell). */
export interface PluginUpdateStep {
  readonly step: "marketplace" | "plugin";
  readonly command: string;
  readonly exit: number | null;
  readonly timed_out: boolean;
  readonly output: string;
}

/** D62: the current or last Update Loomwright. */
export interface PluginUpdateRun {
  readonly state: "running" | "updated" | "up_to_date" | "unchanged" | "refused" | "failed";
  /** D66: the owner's click, or the kernel at a safe point under the owner's unattended switch; D93: the owner's Update when ready, at its quiet point. */
  readonly by: "owner" | "unattended" | "hold";
  readonly started_at: IsoTime;
  readonly finished_at: IsoTime | null;
  readonly step: "marketplace" | "plugin" | null;
  readonly before: string | null;
  readonly marketplace: string | null;
  readonly after: string | null;
  readonly steps: readonly PluginUpdateStep[];
  readonly message: string | null;
  readonly note: { readonly path: string | null; readonly notification_id: number | null } | null;
  /** D104: Studio reads `after`'s command effects (its contract declares them, or an exact pin); false: every command reads outward. */
  readonly pinned: boolean | null;
  /** D104: where `after`'s cockpit is read from (`updated` only). */
  readonly cockpit?: InstallCockpit | null;
  /** D317: whether the owner's press was also the yes to the new files; null when that didn't come up. */
  readonly approval?: { readonly outcome: "recorded" } | { readonly outcome: "asks"; readonly why: "other" | "unproven" | "not_recorded" } | null;
}

/** D104: where Studio reads an install's cockpit from: its command effects, and its reports, actions, setup and signals. */
export interface InstallCockpit {
  readonly effects: "declared" | "pinned" | "unread";
  readonly sections: "declared" | "pinned" | "unchecked";
}

/** D62: `GET`/`POST /loomwright/plugin-update`: the versions, the two commands, what blocks an update now, and the current or last one. */
export interface PluginUpdateResponse {
  readonly plugin: string;
  readonly marketplace_name: string;
  readonly installed: PluginVersionRead;
  readonly marketplace: PluginVersionRead;
  readonly installed_pinned: boolean | null;
  readonly installed_cockpit?: InstallCockpit | null;
  readonly binary: string | null;
  readonly commands: readonly string[];
  readonly blockers: readonly { readonly workspace_id: number | null; readonly text: string }[];
  /**
   * Paused and stranded runs, and (S6) lanes awaiting the owner's answer (`<run_id> <lane>`), per workspace: they don't
   * block, and resume on whichever version is installed then.
   */
  readonly waiting: readonly {
    readonly workspace_id: number;
    readonly path: string;
    readonly stranded: readonly string[];
    readonly paused: readonly string[];
    readonly lanes_awaiting_input: readonly string[];
    /** D97: lanes of a running run parked on its coordinator (`<run_id> <lane>`); such a run is never stranded. Absent from an older kernel. */
    readonly lanes_parked?: readonly string[];
  }[];
  readonly configured_dir: string | null;
  readonly run: PluginUpdateRun | null;
  /** D66: the owner's unattended-update switch (off by default). */
  readonly unattended: { readonly enabled: boolean; readonly set_at: IsoTime | null };
  /** D93: the owner's Update when ready, the live sessions in saved workspaces, and how the last hold ended. */
  readonly hold: PluginUpdateHoldView;
}

/** D93: a run the hold stopped, resumed when it lifts. */
export interface PluginUpdateHoldStopped {
  readonly session: number;
  readonly agent: string;
  readonly checkout: string;
  readonly run_id: string;
  readonly at: IsoTime;
}

/** D93: a live kernel session in a saved workspace and what it waits on. */
export interface PluginUpdateHoldSession {
  readonly id: number;
  readonly agent: string;
  readonly workspace_id: number;
  readonly checkout: string;
  /** `question`: a pending card; `background`: its turn ended, only its own background work keeps it open; `working`: mid-turn. */
  readonly waiting: "question" | "background" | "working";
  readonly since: IsoTime | null;
  readonly card: { readonly id: number; readonly action: string } | null;
  readonly run_id: string | null;
  readonly stoppable: boolean;
  readonly why_not: string | null;
}

/** D93: `PluginUpdateResponse.hold`. */
export interface PluginUpdateHoldView {
  readonly hold: {
    readonly held_at: IsoTime;
    readonly phase: "waiting" | "installing";
    readonly update_started_at: IsoTime | null;
    readonly stopped: readonly PluginUpdateHoldStopped[];
    /** The hold file exists but can't be read: it still holds; Cancel removes it. */
    readonly unreadable: boolean;
  } | null;
  readonly sessions: readonly PluginUpdateHoldSession[];
  readonly last: {
    readonly at: IsoTime;
    readonly reason: string;
    readonly state: string | null;
    readonly before: string | null;
    readonly after: string | null;
    readonly message: string;
    readonly resumed: readonly { readonly session: number; readonly run_id: string; readonly queue_id: number | null }[];
  } | null;
}

/** D93: `POST /loomwright/plugin-update/hold/stop`, the owner's stop of one waiting session for the hold. */
export interface PluginUpdateHoldStopBody {
  readonly session: number;
}

/** D66: `PUT /loomwright/plugin-update/unattended`, the owner's switch. Answers `PluginUpdateResponse`. */
export interface PluginUpdateUnattendedBody {
  readonly enabled: boolean;
}

// ---- D80: merge overlap with a live parallel wave -------------------------------------------------------------------
// Mirrors `kernel/src/loomwright/merge-overlap.ts` and `kernel/src/loomwright/overlap-view.ts`. Every fact is
// Loomwright's `merge-overlap --json` (MERGE_OVERLAP_JSON v1); Studio computes no overlap. Paths, lane names and
// reasons are Loomwright's text: render as text only.

export type MergeOverlapMode = "warn" | "refuse" | "off";
export type ConflictGrade = "complex" | "simple" | "unknown" | "clean";

/** The owner's line between a simple and a complex conflict. */
export interface SimpleConflictLine {
  readonly max_files: number;
  readonly max_hunks: number;
  readonly max_hunk_lines: number;
}

export interface MergeOverlapPolicy {
  readonly mode: MergeOverlapMode;
  readonly source: "config" | "default";
  readonly note: string | null;
  readonly simple: SimpleConflictLine;
}

export interface OverlapLane {
  readonly lane: string;
  readonly run: string;
  readonly primary: string;
  readonly pr: string | null;
  readonly shared: readonly string[];
  readonly regenerated: readonly string[];
  readonly conflict: "yes" | "no" | "unknown" | null;
  readonly conflict_why: string | null;
  readonly conflict_grade: ConflictGrade | null;
  readonly conflict_files: readonly { readonly path: string; readonly hunks: number; readonly max_hunk_lines: number }[] | null;
}

export interface MergeOverlapReading {
  readonly pr: number;
  readonly repo: string | null;
  readonly base: string | null;
  readonly state: "conflict" | "overlap" | "unreadable" | "clear" | "own_wave" | "no_live_wave";
  readonly check_failed: boolean;
  readonly why: string | null;
  readonly policy: MergeOverlapPolicy;
  readonly conflict_grade: ConflictGrade | null;
  readonly waves: readonly { readonly parent_run_id: string; readonly primary: string; readonly found_by: string; readonly own_pr: boolean }[];
  readonly lanes: readonly OverlapLane[];
  readonly unreadable: readonly { readonly run: string; readonly lane: string | null; readonly why: string }[];
  readonly stale: readonly { readonly parent_run_id: string; readonly primary: string; readonly why: string }[];
}

/** One check: not offered by the active install, failed with why, or read. */
export type MergeOverlapCheck =
  | { readonly kind: "unsupported"; readonly why: string }
  | { readonly kind: "failed"; readonly why: string }
  | { readonly kind: "read"; readonly reading: MergeOverlapReading };

export interface LaneScope {
  readonly lane: string;
  readonly read: "ok" | "unreadable";
  readonly why: string | null;
  readonly base: string | null;
  readonly declared: readonly string[];
  readonly changed: readonly string[];
}

export interface OpenPrOverlap {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly draft: boolean;
  readonly check: MergeOverlapCheck;
}

export interface LanesOverlapView {
  readonly supported: boolean;
  readonly loomwright_version: string | null;
  readonly repo: string | null;
  readonly scope: { readonly state: "read"; readonly lanes: readonly LaneScope[] } | { readonly state: "failed" | "unsupported"; readonly why: string };
  readonly open_prs:
    | { readonly state: "read"; readonly prs: readonly OpenPrOverlap[]; readonly open_count: number; readonly cut: boolean }
    | { readonly state: "no_github" | "failed" | "unsupported"; readonly why: string };
  readonly read_at: IsoTime;
}

/** `GET /loomwright/workspaces/:id/merge-overlap?run=`: the Lanes page's block, from the kernel's slow cache (`overlap` null until the first read lands). */
export interface LanesOverlapResponse {
  readonly workspace_id: number;
  readonly run_id: string;
  readonly overlap: LanesOverlapView | null;
  readonly reading: boolean;
}

/** `GET /loomwright/merge-overlap/pr?repo=&pr=`: one PR's check, for the merge approval card. */
export interface PrOverlapResponse {
  readonly repo: string;
  readonly pr: number;
  readonly overlap: { readonly check: MergeOverlapCheck; readonly read_at: IsoTime } | null;
  readonly reading: boolean;
}

/** `GET /loomwright/workspaces/:id/merge-overlap/policy`: the project's repo policy as Loomwright reads it. */
export interface MergeOverlapPolicyResponse {
  readonly workspace_id: number;
  readonly repo: string | null;
  /** Whether the active install declares MERGE_OVERLAP_JSON v1. */
  readonly supported: boolean;
  /** Why the policy can't be shown or saved now; null when it can. */
  readonly why: string | null;
  readonly policy: MergeOverlapPolicy | null;
}

/**
 * D99: the project's wave PR switch, Loomwright's automation-profile key `wave` (`kernel/src/loomwright/wave-mode.ts`).
 * `available` only when the active install's own `automation-profile.get` lists the key; otherwise `absent` with why
 * (an older Loomwright names its version), or `reading` while Loomwright's read runs.
 */
export type WaveModeView =
  | {
      readonly state: "available";
      readonly value: "on" | "off";
      /** `profile`: set for this repo; `default`: nothing set, Loomwright's default. */
      readonly source: "profile" | "default";
      readonly repo: string | null;
      readonly advisory: string | null;
      readonly plugin_version: string;
    }
  | { readonly state: "reading"; readonly plugin_version: string | null }
  | { readonly state: "absent"; readonly why: string; readonly plugin_version: string | null };

/** `GET /loomwright/workspaces/:id/wave-mode` (`?fresh=1`: read it again now). */
export interface WaveModeResponse {
  readonly workspace_id: number;
  readonly wave: WaveModeView;
}

/** `PUT …/wave-mode`: the owner's switch, through the cockpit action `automation-profile.set`. 403 from a session. */
export interface WaveModeBody {
  readonly value: "on" | "off";
}

/**
 * 200: Loomwright saved it (`ok: true`). 202: the action's mode held it on an Approvals card (`awaiting_approval`), so
 * nothing is saved yet. Unreachable while Loomwright declares the action `manual_only`, but never read as saved.
 */
export type WaveModeSaveResponse =
  | { readonly ok: true; readonly wave: WaveModeView }
  | { readonly ok: false; readonly awaiting_approval: true; readonly wave: WaveModeView };

/** D119: Loomwright's `merge` key, the project's one merge setting. */
export type MergeModeValue = "auto" | "ask" | "never";

/** D119: the project's merge switch, read as D99 reads `wave` (`kernel/src/loomwright/merge-mode.ts`). */
export type MergeModeView =
  | {
      readonly state: "available";
      readonly value: MergeModeValue;
      readonly source: "profile" | "default";
      readonly repo: string | null;
      readonly advisory: string | null;
      readonly plugin_version: string;
    }
  | { readonly state: "reading"; readonly plugin_version: string | null }
  | { readonly state: "absent"; readonly why: string; readonly plugin_version: string | null };

/** `GET /loomwright/workspaces/:id/merge-mode` (`?fresh=1`: read it again now). */
export interface MergeModeResponse {
  readonly workspace_id: number;
  readonly merge: MergeModeView;
}

/** `PUT …/merge-mode`: the owner's switch, through the cockpit action `automation-profile.set`. 403 from a session. */
export interface MergeModeBody {
  readonly value: MergeModeValue;
}

/** 200 saved; 202 held on an Approvals card (nothing saved yet), as for the wave switch. */
export type MergeModeSaveResponse =
  | { readonly ok: true; readonly merge: MergeModeView }
  | { readonly ok: false; readonly awaiting_approval: true; readonly merge: MergeModeView };

/** D151: Loomwright's `cleanup` key, the project's close-out cleanup setting. */
export type CleanupModeValue = "auto" | "ask";

/** D151: the project's cleanup switch, read as D99 reads `wave` (`kernel/src/loomwright/cleanup-mode.ts`). */
export type CleanupModeView =
  | {
      readonly state: "available";
      readonly value: CleanupModeValue;
      readonly source: "profile" | "default";
      readonly repo: string | null;
      readonly advisory: string | null;
      readonly plugin_version: string;
    }
  | { readonly state: "reading"; readonly plugin_version: string | null }
  | { readonly state: "absent"; readonly why: string; readonly plugin_version: string | null };

/** `GET /loomwright/workspaces/:id/cleanup-mode` (`?fresh=1`: read it again now). */
export interface CleanupModeResponse {
  readonly workspace_id: number;
  readonly cleanup: CleanupModeView;
}

/** `PUT …/cleanup-mode`: the owner's switch, through the cockpit action `automation-profile.set`. 403 from a session. */
export interface CleanupModeBody {
  readonly value: CleanupModeValue;
}

/** 200 saved; 202 held on an Approvals card (nothing saved yet), as for the merge switch. */
export type CleanupModeSaveResponse =
  | { readonly ok: true; readonly cleanup: CleanupModeView }
  | { readonly ok: false; readonly awaiting_approval: true; readonly cleanup: CleanupModeView };

/** D172: Loomwright's two owner-only path-list keys, `risk_paths` (loomwright#1269) and `append_files` (loomwright#1270). */
export type PathListKey = "risk_paths" | "append_files";

/**
 * D172: one path list, read as D99 reads `wave` (`kernel/src/loomwright/path-lists.ts`). `undeclared`: the active install
 * has no such key, so the row is not shown. An `available` empty list is "not set": Loomwright's built-in check.
 */
export type PathListView =
  | {
      readonly state: "available";
      readonly value: readonly string[];
      readonly source: "profile" | "default";
      readonly repo: string | null;
      readonly advisory: string | null;
      readonly plugin_version: string;
    }
  | { readonly state: "reading"; readonly plugin_version: string | null }
  | { readonly state: "absent"; readonly why: string; readonly plugin_version: string | null }
  | { readonly state: "undeclared"; readonly why: string; readonly plugin_version: string | null };

/** `GET /loomwright/workspaces/:id/risk-paths` (`?fresh=1`: read it again now). */
export interface RiskPathsResponse {
  readonly workspace_id: number;
  readonly risk_paths: PathListView;
}

/** `GET /loomwright/workspaces/:id/append-files` (`?fresh=1`: read it again now). */
export interface AppendFilesResponse {
  readonly workspace_id: number;
  readonly append_files: PathListView;
}

/** `PUT …/risk-paths` and `PUT …/append-files`: the owner's Save, through `automation-profile.set`. 403 from a session. */
export interface PathListBody {
  readonly value: readonly string[];
}

/** 200 saved; 202 held on an Approvals card (nothing saved yet), as for the cleanup switch. */
export type RiskPathsSaveResponse =
  | { readonly ok: true; readonly risk_paths: PathListView }
  | { readonly ok: false; readonly awaiting_approval: true; readonly risk_paths: PathListView };
export type AppendFilesSaveResponse =
  | { readonly ok: true; readonly append_files: PathListView }
  | { readonly ok: false; readonly awaiting_approval: true; readonly append_files: PathListView };

/**
 * D175: the project's lanes-at-once default, Loomwright's owner-only `parallel` key (`kernel/src/loomwright/lane-default.ts`):
 * `0` not set (a run without --parallel is sequential) or `2`..`10`. `undeclared`: the install has no such key.
 */
export type LaneDefaultView =
  | {
      readonly state: "available";
      readonly value: number;
      readonly source: "profile" | "default";
      readonly repo: string | null;
      readonly advisory: string | null;
      readonly plugin_version: string;
    }
  | { readonly state: "reading"; readonly plugin_version: string | null }
  | { readonly state: "absent"; readonly why: string; readonly plugin_version: string | null }
  | { readonly state: "undeclared"; readonly why: string; readonly plugin_version: string | null };

/** `GET /loomwright/workspaces/:id/lane-default` (`?fresh=1`: read it again now), with the wave switch it applies under. */
export interface LaneDefaultResponse {
  readonly workspace_id: number;
  readonly parallel: LaneDefaultView;
  readonly wave: WaveModeView;
}

/** `PUT …/lane-default`: the owner's Save, through `automation-profile.set`. 403 from a session. */
export interface LaneDefaultBody {
  readonly value: number;
}

/** 200 saved; 202 held on an Approvals card (nothing saved yet), as for the path lists. */
export type LaneDefaultSaveResponse =
  | { readonly ok: true; readonly parallel: LaneDefaultView }
  | { readonly ok: false; readonly awaiting_approval: true; readonly parallel: LaneDefaultView };

/**
 * D175: the Start page's Parallel prefill, Loomwright's `parallel-resolve` in the checkout: `profile` the project's
 * default N; `none` no lanes (Loomwright's why); `unsupported` an install before 18.34.0; `unreadable` its answer failed.
 */
export type ParallelPrefill =
  | { readonly state: "profile"; readonly value: number }
  | { readonly state: "none"; readonly why: string }
  | { readonly state: "unsupported" }
  | { readonly state: "unreadable"; readonly why: string };

export interface ParallelResolveResponse {
  readonly workspace_id: number;
  readonly prefill: ParallelPrefill;
}

/** D147: one pipeline seat as Loomwright resolves it for this repo (`kernel/src/loomwright/ai-routing.ts`). */
export interface RoutingSeat {
  readonly id: string;
  /** `write`: the seat edits code; `read`: it reads and answers. */
  readonly kind: "read" | "write";
  /** The provider the next run uses, or null (Strict is on and the chosen provider can't run, so the seat stops). */
  readonly provider: string | null;
  readonly model: string | null;
  /** Which of Loomwright's settings won: default | config | route_flag | flag | voter_provider_alias. */
  readonly source: string | null;
  /** Why the seat is not on what was asked for (`provider_not_granted`, `write_not_granted`, …), or null. */
  readonly reason: string | null;
  readonly on_unavailable: string | null;
  /** The repo config's own cell for the seat: `<provider>[:<model>]`, an ordered list, or null (not set). */
  readonly configured: string | readonly string[] | null;
}

/** D147: the repo's routing as Loomwright's `routing-status` report answers it. */
export interface RoutingStatus {
  readonly repo: string | null;
  /** present | absent | no_config | unparseable. */
  readonly routing_state: string;
  /** The config's `routing.on_unavailable`, or null (Loomwright's default: use Claude instead). */
  readonly on_unavailable: string | null;
  /** Providers this repo may send to. */
  readonly grants: readonly string[];
  /** Per write seat, the providers it may edit code with. */
  readonly write_grants: Readonly<Record<string, readonly string[]>>;
  /** Providers the repo config asks for (nothing grants from it). */
  readonly requested: readonly string[];
  readonly seats: readonly RoutingSeat[];
}

/** D147: `available` only when the active install's own `routing-status` answered; else `absent` with why, or `reading`. */
export type AiRoutingView =
  | { readonly state: "available"; readonly status: RoutingStatus; readonly plugin_version: string; readonly writes: RoutingWrites }
  | { readonly state: "reading"; readonly plugin_version: string | null }
  | { readonly state: "absent"; readonly why: string; readonly plugin_version: string | null };

/** D147 step 3: what the active install lets the tab change, from its declared guarded routing actions. */
export interface RoutingWrites {
  /** Save: the steps and the "can't run" setting. */
  readonly save: boolean;
  /** Allow and Remove. */
  readonly grants: boolean;
  /** Why a part is off, in the owner's words; null when both are on. */
  readonly why: string | null;
}

/**
 * `PUT /loomwright/workspaces/:id/ai-routing`: the owner's Save. A seat set to null goes back to Claude; a value equal
 * to what is set is left out. Runs Loomwright's own routing writer; 403 from a session.
 */
export interface AiRoutingSaveBody {
  readonly seats?: Readonly<Record<string, string | null>>;
  readonly on_unavailable?: "fallback_to_default" | "strict";
}

/** `POST /loomwright/workspaces/:id/ai-routing/grants`: Allow (held on an approval card) or Remove (runs now); `seat`: that write step's grant. */
export interface AiRoutingGrantBody {
  readonly op: "allow" | "remove";
  readonly provider: string;
  readonly seat?: string;
}

/**
 * What a Save, Allow or Remove did: saved and confirmed by a fresh read (`ok`), or held on an approval card
 * (`awaiting_approval`, 202). A refusal (409) carries `runs`, `routing` and, for a Save, the `unsaved` seats.
 */
export type AiRoutingWriteResponse =
  | { readonly ok: true; readonly runs: readonly LoomwrightActionRun[]; readonly routing: AiRoutingView }
  | { readonly ok: false; readonly awaiting_approval: true; readonly run: LoomwrightActionRun; readonly runs: readonly LoomwrightActionRun[]; readonly routing: AiRoutingView };

/** `GET /loomwright/workspaces/:id/ai-routing` (`?fresh=1`: read it again now). Read only. */
export interface AiRoutingResponse {
  readonly workspace_id: number;
  readonly routing: AiRoutingView;
}

/** `PUT …/merge-overlap/policy`: the owner's Save, through Loomwright's one writer. 403 from a session. */
export interface MergeOverlapPolicyBody {
  readonly mode: MergeOverlapMode;
  readonly simple: SimpleConflictLine;
}

export interface MergeOverlapPolicySaveResponse {
  readonly ok: true;
  readonly line: string;
}

/**
 * D225: what Loomwright says changed in the setup and instruction files since the owner approved them
 * (`kernel/src/loomwright/setup-review-parse.ts`). `not_supported`: the installed Loomwright has no review. Neither it
 * nor `unreadable` means nothing changed.
 */
export type SetupReviewState = "none" | "changes" | "unreadable" | "not_supported";

/** Why a review is `unreadable`. `loomwright`: it said so itself, and `unreadable` lists its reasons. */
export type SetupReviewProblem = "timeout" | "too_large" | "failed" | "bad_answer" | "in_session" | "no_loomwright" | "no_folder" | "loomwright";

export interface SetupReviewSummary {
  readonly state: SetupReviewState;
  readonly reason: SetupReviewProblem | null;
  /** The fingerprint an approval names. Null unless everything was read. */
  readonly review_id: string | null;
  readonly can_approve: boolean;
  /** `absent`: nothing was ever approved, so the check is off and runs work as before. */
  readonly approved_file: string | null;
  readonly counts: { readonly changes: number; readonly cannot_approve: number; readonly first_approval: number; readonly via_git?: number };
  readonly unreadable: readonly { readonly kind: string; readonly name: string; readonly why: string }[];
  readonly read_at: string;
  readonly took_ms: number;
}

/** One changed item. `name` and `label` come from the owner's files: show them as text. */
export interface SetupReviewChange {
  readonly kind: string;
  readonly scope: string;
  readonly name: string;
  readonly label: string;
  readonly change: "new" | "changed" | "removed";
  readonly refuses_run: boolean;
  readonly cannot_approve: string | null;
  /** D304: an instruction file that is a link: its text is where it leads. */
  readonly link?: boolean;
  readonly not_shown: string | null;
  /** How many files it stands for, when a dependency folder's files are one change (Loomwright 19.5.3). */
  readonly files?: number;
  readonly lines_added: number;
  readonly lines_removed: number;
  readonly lines_omitted: number;
}

/** Untrusted text. `masked`: `[start, end)` counted in `Array.from(text)`, not in string units; a hint, never a promise. */
export interface SetupReviewLine {
  readonly text: string;
  readonly masked: readonly (readonly [number, number])[];
  readonly cut: boolean;
}

export interface SetupReviewTarget {
  /** Null: this Mac. */
  readonly workspace_id: number | null;
  readonly path: string;
}

/** `GET /loomwright/setup-review`, to the owner. `review` null: not read since the kernel started. */
export interface SetupReviewResponse {
  readonly reading: boolean;
  readonly targets: readonly (SetupReviewTarget & { readonly review: SetupReviewSummary | null })[];
}

/** `POST /loomwright/setup-review/read` (202). `started` false: a read was already running. */
export interface SetupReviewReadResponse extends SetupReviewResponse {
  readonly started: boolean;
}

export interface SetupReviewLinesBody {
  readonly workspace_id: number | null;
}

/** What a review says changed, with the lines. `lines[i]` belongs to `review.changes[i]`. Never save it. */
export interface SetupReviewRead {
  readonly review: SetupReviewSummary & { readonly changes: readonly SetupReviewChange[] };
  readonly lines: readonly { readonly added: readonly SetupReviewLine[] | null; readonly removed: readonly SetupReviewLine[] | null }[];
}

/** `POST /loomwright/setup-review/lines`, as slow as the read itself. */
export interface SetupReviewLinesResponse extends SetupReviewTarget, SetupReviewRead {}

/** D304: a stop Loomwright's setup check put a run or a lane in. `drift` and `unreadable` (and `unknown`) wait for the owner's approval. */
export interface RunSetupStop {
  readonly why: "drift" | "unreadable" | "cli_below_min" | "hooks_not_loaded" | "unknown";
  readonly at: string | null;
}

/** D304: the payload of a `setup-approval` card. It never names what changed: `open` answers that. `project` and `title` are untrusted text. */
export interface SetupCardPayload {
  readonly source: "setup-approval";
  readonly workspace_id: number;
  readonly project: string;
  /** The lane whose own folder changed, or null: the project and everything it loads. */
  readonly lane: { readonly run_id: string; readonly lane: string } | null;
  readonly waiting: readonly { readonly run_id: string; readonly lane: string | null; readonly at: string | null; readonly title: string }[];
  readonly state: "changes" | "unreadable";
  readonly review_id: string | null;
  readonly can_approve: boolean;
  readonly counts: { readonly changes: number; readonly cannot_approve: number };
  readonly kinds: readonly string[];
}

/** D304: what happened to a setup card. `runs`: each run and lane that goes on after the approval. `off`: the approved setup was turned off (D334). */
export interface SetupCardState {
  readonly left_at: IsoTime | null;
  readonly outcome: "recorded" | "covered" | "matches" | "over" | "off" | null;
  readonly runs: readonly { readonly run_id: string; readonly lane: string | null; readonly state: "waiting" | "starting" | "started" | "moved_on" | "not_started" }[];
}

/** `POST /loomwright/setup-cards/:id/open`: a fresh read, and the card as that read left it. */
export interface SetupCardOpenResponse extends SetupReviewRead {
  readonly card: Approval | null;
}

/** The `review_id` of the lines on the screen. */
export interface SetupCardApproveBody {
  readonly review_id: string;
}

/** `moved`, `refused`: nothing was approved. `partly`: recorded, less what can't be approved. `unknown`: only the next read can tell. */
export interface SetupCardApproveResponse {
  readonly outcome: "recorded" | "partly" | "moved" | "refused" | "unknown";
  readonly why?: string;
  readonly card: Approval | null;
}

export interface SetupCardLaterResponse {
  readonly card: Approval | null;
}

/**
 * D317: one place of the owner's press, and how it ended. `matches`: nothing was left to approve. `not_tried`: the shared
 * part wasn't approved, so nothing was. `refused` with `same_repo`: another copy of its repository was just approved.
 */
export interface ApprovedSetupPlaceResult {
  /** Null: what every project shares. */
  readonly workspace_id: number | null;
  readonly project: string | null;
  readonly outcome: "waiting" | "recorded" | "matches" | "moved" | "refused" | "unknown" | "not_tried";
  readonly why: string | null;
}

/** D317: one press that approved something, or that turned it all off (`off`, with no places; D334). `changes` counts files and entries; no name of one is ever kept. */
export interface ApprovedSetupPast {
  readonly at: IsoTime;
  readonly how: "first" | "projects" | "card" | "update" | "off";
  /** The Loomwright an update brought. */
  readonly version: string | null;
  readonly places: readonly { readonly workspace_id: number | null; readonly project: string | null; readonly lane: string | null; readonly changes: number; /** Something was left out that Loomwright can't approve. */ readonly partly: boolean }[];
}

/** `GET /loomwright/approved-setup`, to the app alone. It reads no setup. */
export interface ApprovedSetupResponse {
  /** False where Loomwright takes no approval from Studio: then the page offers none of this. */
  readonly available: boolean;
  /** Whether anything is approved, so that a changed setup stops a run. */
  readonly on: boolean;
  /** `covered_at`: when Studio last had a yes for it, or found nothing to approve. Not whether that is still so. */
  readonly projects: readonly { readonly workspace_id: number; readonly project: string; readonly covered_at: IsoTime | null }[];
  /** Folders Studio knows that aren't saved projects, by name: no press here covers them. */
  readonly unsaved: readonly string[];
  /** The press under way, or the last one since the kernel started. */
  readonly press: { readonly started_at: IsoTime; readonly finished_at: IsoTime | null; readonly places: readonly ApprovedSetupPlaceResult[] } | null;
  readonly approvals: readonly ApprovedSetupPast[];
  /** D334: whether the installed Loomwright can turn it off again. */
  readonly can_turn_off: boolean;
  readonly turning_off: boolean;
  /** When the owner turned it off here, while it is off and nothing was approved since. */
  readonly turned_off_at: IsoTime | null;
  /** Runs that are stopped for a changed setup. */
  readonly stopped_runs: number;
}

/**
 * D334: `POST /loomwright/approved-setup/turn-off`, for every project at once. `on`: it is still on, and `why` in
 * Loomwright's word, or null when it gave no answer. `unknown`: Studio can't tell. `file`: a file the owner has to look at.
 */
export interface ApprovedSetupTurnOffResponse {
  readonly outcome: "off" | "on" | "unknown";
  readonly why: string | null;
  readonly file: string | null;
  readonly view: ApprovedSetupResponse;
}

export interface ApprovedSetupOpenBody {
  readonly workspace_id: number | null;
}

/** `POST /loomwright/approved-setup/open`: one place read afresh. `shared`: changes left out because the shared part has them. */
export interface ApprovedSetupOpenResponse extends SetupReviewRead {
  readonly workspace_id: number | null;
  readonly project: string | null;
  readonly shared: number;
  /** Whether the installed Loomwright is exactly its published version; null when that can't be told. */
  readonly published: boolean | null;
}

/** Each place at the fingerprint on the screen. */
export interface ApprovedSetupApproveBody {
  readonly places: readonly { readonly workspace_id: number | null; readonly review_id: string }[];
}

/** D222: one reading of the Mac's power (`kernel/src/health/power.ts`). Null: the Mac did not say. */
export interface PowerReading {
  readonly lid_closed: boolean | null;
  readonly plugged_in: boolean | null;
  /** Null: no battery, or unread. */
  readonly battery_percent: number | null;
  /** macOS's estimate while on battery. Null: none yet. */
  readonly minutes_left: number | null;
  readonly charging: boolean;
}

/** One thing the power strip can say. `key` names the event, so closing one never closes the next. */
export interface PowerWarning {
  readonly kind: "low" | "slept" | "unplugged";
  readonly key: string;
  readonly slept: Slowed | null;
}

export interface PowerView {
  readonly read_at: string;
  readonly power: PowerReading | null;
  readonly run_working: boolean;
  /** Most pressing first. */
  readonly warnings: readonly PowerWarning[];
  /** The last day's latest sleep, with the short wakes inside it. */
  readonly sleep: { readonly asleep_ms: number; readonly from: string; readonly to: string } | null;
}

/** `all`: unplugged, low battery and after sleep. `low`: low battery only. */
export type PowerAlertChoice = "all" | "low" | "off";

export interface PowerAlertsSetting {
  readonly state: "set" | "unset" | "invalid";
  readonly low_percent: number;
  readonly alerts: PowerAlertChoice;
}

/** The owner's one saved choice: never, while a run works, for an hour, or until turned off. */
export type KeepAwakeChoice = "off" | "run" | "hour" | "until";
/** On battery: pause until plugged in, or go on until the low mark. */
export type OnBatteryChoice = "pause" | "low";

/** D222: keep awake as the kernel has it (`kernel/src/health/keep-awake.ts`): every place that shows it reads this. */
export interface KeepAwakeView {
  readonly choice: KeepAwakeChoice;
  readonly on_battery: OnBatteryChoice;
  /** `ready`: chosen, but no run works. `paused`: on battery. `low`: stopped at the low mark until plugged in. */
  readonly state: "off" | "ready" | "on" | "paused" | "low";
  /** macOS keeps the Mac awake for Studio now. False while `on`: it could not be asked, and is asked again. */
  readonly holding: boolean;
  /** When `hour` ends. */
  readonly ends_at: string | null;
  /** Offer `run` now: the choice is off, and a run the owner was not asked about works. */
  readonly offer: boolean;
}

/** `GET /power`: `power` is null until the kernel's first reading, `keep_awake` absent on a kernel without it. */
export interface PowerResponse {
  readonly power: PowerView | null;
  readonly alerts: PowerAlertsSetting;
  readonly keep_awake?: KeepAwakeView;
}

/** `PUT /power/keep-awake`: one change. Owner only; 409 `kill_switch` or `battery_low` when a timed choice can't start. */
export type KeepAwakeBody = { readonly choice: KeepAwakeChoice } | { readonly on_battery: OnBatteryChoice } | { readonly offer: "declined" };

export interface KeepAwakeResponse {
  readonly keep_awake: KeepAwakeView;
}

/** `PUT /power/alerts`: low at 5 to 50 percent and a choice, or `{alerts: null}` for the default. Owner only. */
export type PowerAlertsBody = { readonly low_percent: number; readonly alerts: PowerAlertChoice } | { readonly alerts: null };

export interface PowerAlertsResponse {
  readonly alerts: PowerAlertsSetting;
}

/**
 * D112: `POST /app/heartbeat`, the main process's beat (`app/electron/app-heartbeat.ts`). The kernel notifies the owner
 * when the beats stop while the app's pid is alive (`kernel/src/console/app-watch.ts`); `closing: true` on Quit
 * disarms it, only from the pid the watch is armed on. 400 `bad_request` on any other body, 403 `session_refused` from a
 * kernel session, 403 `cli_refused` from the `studio` CLI.
 */
export interface AppHeartbeatBody {
  readonly pid: number;
  readonly closing?: true;
}

export interface AppHeartbeatResponse {
  readonly ok: true;
  /** D230: a browser task is on, so the app should ask what to do (`GET /browser/asks`). */
  readonly browser?: true;
}

/** D230: one thing the kernel asks Studio's browser to do (`kernel/src/browser/link.ts`, mirrored). There is no "already checked": the browser checks the site itself. */
export type BrowserAction =
  | { readonly do: "open"; readonly address: string }
  | { readonly do: "follow"; readonly link: string }
  | { readonly do: "search"; readonly words: string }
  | { readonly do: "scroll"; readonly step: "down" | "up" | "top" | "bottom" }
  | { readonly do: "read" };

/**
 * D230: `GET /browser/asks`, asked by the main process alone and held for some seconds. `on: false`: no browser task is
 * on, or it was stopped, so the browser is ended. 403 `session_refused` and `cli_refused` to a session and the CLI.
 */
export interface BrowserAskResponse {
  readonly on: boolean;
  /** `sites`: the only ones the browser may open for this task (the owner's "Only these sites"); null for any public page. */
  readonly ask?: { readonly id: number; readonly action: BrowserAction; readonly sites: readonly string[] | null };
}

/** D230: `POST /browser/asks/:id`, what came of it: the browser's own result. The kernel treats all of it as untrusted. */
export interface BrowserAnswerBody {
  readonly result: unknown;
}

/** D230: one task in Studio's browser (`kernel/src/browser/task-routes.ts`, mirrored). */
export interface BrowserTask {
  readonly id: number;
  readonly agent: string;
  /** All the reading session was told. */
  readonly task: string;
  readonly model: string;
  /** Who chose that model; null on a task from before. */
  readonly model_by: "owner" | "session" | "setting" | "member" | null;
  /** The only sites it could open; null for any public page. */
  readonly sites: readonly string[] | null;
  readonly limits: { readonly pages: number; readonly tokens: number; readonly pause_seconds: number; readonly minutes: number | null };
  readonly status: "running" | "done" | "failed" | "stopped" | "lost";
  /** Why it ended: `reported`, `owner`, `token_limit` and so on; null while it runs. */
  readonly outcome: string | null;
  readonly pages: number;
  readonly tokens: number;
  readonly started_at: string;
  readonly ended_at: string | null;
  /** The chat message it was asked for in, where its report goes. */
  readonly asked_message: number | null;
}

/** One step of a task. The address is without its query. */
export interface BrowserStep {
  readonly at: string;
  readonly did: "opened" | "read" | "scrolled" | "refused";
  readonly site: string | null;
  readonly address: string | null;
  /** Why it was refused, as a code. */
  readonly refused: string | null;
}

/** D230: `GET /browser/tasks`: the running task's id, and the newest 50, newest first. The owner's only, as the two below. */
export interface BrowserTasksResponse {
  readonly running: number | null;
  readonly tasks: readonly BrowserTask[];
}

/**
 * D296: `POST /browser/ask-wright`, the owner's press beside a page of theirs. `address` as Chromium writes it, without what
 * follows `?` or `#`, else a 400. Refusals are 409 with a code: `browser_off`, `site_not_listed`, `ask_model`, `busy` and so on.
 */
export interface AskWrightBody {
  readonly question: string;
  readonly address: string;
  /** A part after `?` or `#` was left out, so Wright may see another page. */
  readonly cut: boolean;
}
/** D319: the payload of the card that asks which model reads the pages. Mirrors `kernel/src/browser/model-question.ts`. */
export interface BrowserModelQuestion {
  readonly source: "browser-model";
  readonly agent: string;
  /** The agent's own words: render escaped. */
  readonly task: string;
  /** `each_time`: the owner is asked for every task. `other`: they saved a model, and the agent wants the first one here. */
  readonly why: "each_time" | "other";
  readonly models: readonly { readonly model: string; readonly name: string; readonly haiku: boolean; readonly as: "suggested" | "saved" | "member" | "listed" }[];
}

/** D318: the payload of the card that asks before a process that looks stuck is stopped (`kernel/src/health/kill.ts`). */
export interface StuckCardPayload {
  readonly source: "health-kill";
  readonly stuck: true;
  readonly pid: number;
  readonly started_at: IsoTime;
  readonly cmd_hash: string;
  /** From its command: render escaped, as the folder. */
  readonly name: string;
  readonly test: string | null;
  readonly under_another: boolean;
  readonly busy_s: number;
  readonly cpu_s: number;
  readonly from_start: boolean;
  readonly folder: string | null;
  /** The name of the file it runs from: a process can call itself something else. */
  readonly file?: string | null;
  readonly age_s: number;
  readonly loses: string;
}

/** `POST /browser/model-questions/:id/answer`: a model of the card, by the owner's press. The task starts at once; a 409 leaves the card waiting. */
export interface BrowserModelAnswerBody {
  readonly model: string;
}

export interface BrowserModelAnswerResponse {
  readonly task: number;
}

/** D299: `POST /browser/read-page`, the other way: the text of that page, as the owner was shown it. The kernel keeps none of it. */
export interface ReadPageBody {
  readonly question: string;
  readonly site: string;
  readonly text: string;
  /** The page was longer, and only its beginning goes. */
  readonly cut: boolean;
}

/** What a part of a page is, in Studio's words. */
export const PAGE_PART_KINDS = ["button", "link", "heading", "picture", "text", "list", "table", "menu", "section"] as const;
export type PagePartKind = (typeof PAGE_PART_KINDS)[number];
/** A part of a page of the owner's: what it is, what it says and how it looks. `text` is the page's own words. */
export interface PagePart {
  readonly kind: PagePartKind;
  readonly text: string;
  /** In points. */
  readonly width: number;
  readonly height: number;
  /** As `#rrggbb`; null where there is none to name. */
  readonly ink: string | null;
  readonly ground: string | null;
  readonly letters: number | null;
}
export interface PagePicture {
  readonly type: "image/png" | "image/jpeg";
  /** As base64. */
  readonly data: string;
}
export interface PageGap {
  readonly points: number;
  readonly way: "across" | "down";
}
/** D302: `POST /browser/read-parts`: parts of that page that the owner picked, with a note and a picture each, and gaps they measured. The kernel keeps none of it. */
export interface ReadPartsBody {
  readonly question: string;
  /** Null when the owner took it out. */
  readonly address: string | null;
  readonly parts: readonly (PagePart & { readonly note: string; readonly picture: PagePicture | null })[];
  readonly gaps: readonly PageGap[];
  /** D306: the whole page with what the owner drew on it, and the words they wrote there. */
  readonly drawing: { readonly picture: PagePicture; readonly words: readonly string[] } | null;
}
export interface AskWrightResponse {
  readonly task: number;
  /** The question's message, in a chat of its own with Wright. */
  readonly message: number;
}

/** The owner's message a task came from. `continues` and `workspace` go with it when it is sent again. */
export interface BrowserTaskAsked {
  readonly text: string;
  /** Typed in this window. Only such a message may be sent again by a press: what the window sends counts as typed (D255). */
  readonly typed: boolean;
  readonly continues: number | null;
  readonly workspace: string | null;
}

/** D230: `GET /browser/tasks/:id`. The report and the addresses come from web pages: shown as plain text only. */
export interface BrowserTaskResponse {
  readonly task: BrowserTask & { readonly report: string | null };
  readonly steps: readonly BrowserStep[];
  /** The owner's message it came from; null when there is none to show. */
  readonly asked: BrowserTaskAsked | null;
}

/**
 * D240: `POST /app/failures`, one failure the owner was shown, kept as an `app_failure` event (`kernel/src/console/app-failures.ts`).
 * Closed shapes only: a body with anything else is a 400 `bad_request`. 403 to a kernel session and the CLI.
 */
export interface AppFailureBody {
  /** Studio's own words for the step ("Approve a card"): letters and spaces. */
  readonly action: string;
  /** `no`: nothing was done. `unknown`: the kernel may have done it. */
  readonly happened: "no" | "unknown";
  readonly code: string;
  /** When it failed: the record may be written later. */
  readonly at: IsoTime;
  /** The route's declared pattern, never a filled one. */
  readonly request?: string;
  readonly status?: number;
}

// ---- D120: the owner's standing answers, and the run's tier figure --------------------------------------------

/** One standing answer: "always answer <kind> with <answer>" in a project (or only one playbook's runs). */
export interface StandingAnswer {
  readonly id: number;
  readonly workspace_id: number;
  /** One playbook's runs only; `null`: every run of the project. */
  readonly playbook: number | null;
  readonly kind: string;
  readonly answer: string;
  readonly from_approval: number | null;
  readonly set_at: string;
  readonly revoked_at: string | null;
  /** `owner`: the owner's undo; `replaced`: a newer answer for the same kind took its place. */
  readonly revoked_by: "owner" | "replaced" | null;
  /** How many cards it has answered, and when it last did. */
  readonly applied: number;
  readonly last_applied_at: string | null;
}

export interface StandingAnswersQuery {
  readonly workspace_id: string;
}

export interface StandingAnswersResponse {
  readonly workspace_id: number;
  readonly standing_answers: readonly StandingAnswer[];
}

export interface StandingAnswerResponse {
  readonly standing_answer: StandingAnswer;
}

/** The owner's "always answer this kind this way", from a card: one of its question's own options. */
export interface StandingAnswerBody {
  readonly answer: string;
  /** The card question's 0-based index; default 0. */
  readonly question?: number;
  /** `project` (default) or `playbook`: only the card's playbook's runs. */
  readonly scope?: "project" | "playbook";
}

/** Per question of a card: its kind, the live standing answer for it, and per option whether it may be standing. */
export interface CardStandingResponse {
  readonly approval_id: number;
  readonly workspace_id: number | null;
  readonly playbook: number | null;
  readonly questions: readonly {
    readonly kind: string;
    readonly live: { readonly id: number; readonly answer: string; readonly playbook: number | null } | null;
    readonly options: readonly ({ readonly label: string; readonly allowed: true } | { readonly label: string; readonly allowed: false; readonly error: string; readonly message: string })[];
  }[];
}

/** The phases Loomwright's tier routing (18.25.0) skipped per item of a run, read from its run file. */
export interface RunTiersResponse {
  readonly workspace_id: number;
  readonly run_id: string;
  readonly tiering: "on" | "off" | "absent";
  readonly items: readonly {
    readonly item: string;
    readonly tier: "trivial" | "standard" | "risky" | null;
    readonly reasons: string | null;
    readonly rerouted: boolean;
    readonly phases_skipped: readonly ("launch_pad" | "plan_review")[];
  }[];
  readonly items_skipping: number;
  readonly phases_skipped: number;
  readonly line: string;
}

// ---- The Requirements tab (D135). Mirrors `kernel/src/loomwright/requirements.ts` and `requirement-threads.ts`. ----

/** Where a listed requirement file was read: the meta branch's commit, or the checkout's working tree. */
export type RequirementPlace = "meta" | "checkout";
/** The checkout's copy against the meta branch's: the same bytes, other bytes, only in the checkout, or none there. */
export type RequirementLocalCopy = "same" | "changed_here" | "only_here" | "none";

/** The `/backlog` board's word on one file, as its row says it (untrusted text). */
export interface RequirementBoardState {
  readonly state: string;
  readonly evidence: string;
  readonly pr: number | null;
  readonly pr_state: string | null;
  /** D193: the board's own guesses at a merged PR for an item with no merge evidence; absent from an older kernel. */
  readonly candidates?: readonly number[];
}

/** D193: what a requirement file is and what is known of it now. Mirrors `FileFacts`. */
export interface RequirementFacts {
  readonly run_check: "done" | "skipped" | "abandoned" | "open" | null;
  readonly run_checked_in: string | null;
  readonly status: LoomwrightItemStatus | null;
  readonly queued_in: string | null;
  /** Loomwright never runs it: an overview, a readme, a note for a step run by hand. */
  readonly note: boolean;
  /** Sections a live run's add asks for that the file lacks. */
  readonly lacks: readonly ("touches" | "depends_on")[];
  /** The merged PR whose text says it builds this item. */
  readonly built_by: { readonly number: number; readonly title: string } | null;
  /** A dismissed review finding's origin; null on any other file. */
  readonly draft: { readonly item: string | null; readonly item_title: string | null; readonly run: string | null; readonly pr: number | null; readonly decision: string | null; readonly findings: number } | null;
}

/** `GET` and `PUT …/item-refresh` (D193): whether the project's item list is read again by itself. */
export interface ItemRefreshResponse {
  readonly workspace_id: number;
  readonly on: boolean;
}
export interface ItemRefreshSetBody {
  readonly on: boolean;
}

export interface RequirementFile {
  readonly path: string;
  readonly title: string;
  readonly place: RequirementPlace;
  /** Null outside branch mode. */
  readonly local: RequirementLocalCopy | null;
  readonly size: number;
  readonly board: RequirementBoardState | null;
  /** A plan doc's checklist items (the board tracks items, never a plan doc); absent on other files and from an older kernel. */
  /** D186: each with the facts the Runs tab's plans carry (`run_check`, `status`, `queued_in`); absent from an older kernel. */
  readonly plan_items?: LoomwrightBacklogPlan["items"];
  /** D193: absent on a plan doc and from an older kernel. */
  readonly facts?: RequirementFacts;
}

export interface RequirementMetaFreshness {
  readonly source: "mirror" | "checkout";
  readonly fetched_at: string | null;
  readonly last_failure: { readonly at: string; readonly reason: string } | null;
}

export type RequirementTurnStatus = "running" | "done" | "failed" | "stopped" | "lost";

/** One conversation as the list shows it. */
export interface RequirementThreadSummary {
  readonly id: number;
  readonly title: string;
  readonly refines: string | null;
  readonly brainstorm: boolean;
  readonly status: "open" | "closed";
  readonly created_at: string;
  readonly updated_at: string;
  readonly turns: number;
  readonly last_turn: RequirementTurnStatus | null;
  /** Its sessions: a pending approval whose `requesting_session` is one of them is this conversation's card. */
  readonly session_ids: readonly number[];
  /** D195: the drafts it was started with. Absent from an older kernel. */
  readonly draft_paths?: readonly string[];
}

/** `GET /loomwright/workspaces/:id/requirements`. */
/**
 * D295: a run with the items an "also in another run" mark may name it for: every item of an unfinished run, and of a
 * finished run only what it built that is still open somewhere. Mirrors `HoldingRun`; every text is untrusted.
 */
export interface LoomwrightHoldingRun {
  readonly run_id: string;
  readonly title: string;
  readonly status: Extract<LoomwrightAutomateRun, { readonly kind: "run" }>["status"];
  readonly origin: LoomwrightRunOrigin;
  readonly total: number;
  readonly items: readonly (Pick<LoomwrightRunItem, "path" | "check" | "reason" | "current" | "current_status"> & { readonly place: number; readonly pr: LoomwrightRunItem["prs"][number] | null })[];
}

export interface RequirementsResponse {
  readonly workspace_id: number;
  /** Null when the project is not in branch mode. */
  readonly meta: { readonly branch: string; readonly commit: string | null; readonly freshness: RequirementMetaFreshness | null; readonly error: string | null } | null;
  readonly requirements: readonly RequirementFile[];
  readonly plans: readonly RequirementFile[];
  readonly proposed: readonly RequirementFile[];
  readonly drafts: readonly RequirementFile[];
  readonly checkout_error: string | null;
  readonly truncated: boolean;
  readonly board_read: boolean;
  /** D194: what starting an item would do now; null with no usable Loomwright here, absent from an older kernel. */
  readonly start?: StartOutlook | null;
  /** D194: the items waiting in this project's queued runs; absent from an older kernel. */
  readonly waiting?: readonly { readonly path: string; readonly queue_id: number; /** D295: the queued plan's title; absent from an older kernel. */ readonly title?: string }[];
  /** D295: the runs that hold the items, newest first; absent from an older kernel, and then no row has the mark. */
  readonly holding_runs?: readonly LoomwrightHoldingRun[];
  readonly threads: readonly RequirementThreadSummary[];
}

/**
 * What the owner's start would do now. `new`: a run of its own. `wait`: a run of its own behind the running one, which
 * can't take items (`why`). `join`: the items go to the running run; `room` is how many more its limit leaves (null: no limit).
 */
export type StartOutlook =
  | { readonly how: "new"; readonly run_id: null; readonly limit: null; readonly room: null; readonly why: null }
  | { readonly how: "wait"; readonly run_id: string | null; readonly limit: null; readonly room: null; readonly why: string }
  | { readonly how: "join"; readonly run_id: string; readonly limit: number | null; readonly room: number | null; readonly why: null };

/** `GET …/requirements/file`: one file's text (untrusted), for the preview. */
export interface RequirementFileResponse {
  readonly path: string;
  readonly place: RequirementPlace;
  readonly title: string;
  readonly text: string;
}

/** `POST …/requirements/threads`: the owner's first words; `brainstorm` defaults to true; `refines` names a file to discuss. */
export interface RequirementThreadStartBody {
  readonly text: string;
  readonly brainstorm?: boolean;
  readonly refines?: string;
  /** D195: drafts (`proposed/` paths) to turn into requirements; never with `refines`. */
  readonly drafts?: readonly string[];
}

export interface RequirementTurnBody {
  readonly text: string;
  /** D281: the owner said it aloud in a talk. */
  readonly spoken?: true;
}

/** `POST /loomwright/requirement-threads/:id/add` (D281): words the owner said while spoken turn `turn` runs. */
export interface RequirementAddBody {
  readonly turn: number;
  readonly text: string;
}
/** They joined it: its whole text, and how often it started again. */
export interface RequirementAddResponse extends RequirementAddBody {
  readonly thread: number;
  readonly restarts: number;
}

export interface RequirementTurn {
  readonly id: number;
  readonly thread_id: number;
  readonly text: string;
  readonly session_id: number | null;
  readonly status: RequirementTurnStatus;
  readonly outcome: string | null;
  /** The product-owner's final message for this turn (untrusted). */
  readonly reply: string | null;
  readonly started_at: string;
  readonly ended_at: string | null;
}

export interface RequirementTurnResponse {
  readonly thread: number;
  readonly turn: RequirementTurn;
}

export interface RequirementThreadFile {
  readonly path: string;
  readonly change: "created" | "changed";
  readonly published: boolean;
}

/** D195: one draft a conversation was started with, and what became of it (`kernel/src/loomwright/draft-requirements.ts`). */
export interface RequirementThreadDraft {
  readonly path: string;
  readonly title: string;
  /** `unpublished`: closed in this checkout only. `gone`: no copy is left. `unknown`: the meta branch can't be read. */
  readonly state: "open" | "closed" | "unpublished" | "gone" | "unknown";
  /** The published requirement of this conversation that names it, or null. */
  readonly became: string | null;
  /** Why the last press left it as it is, or null. */
  readonly problem: string | null;
}

/** `POST …/close-drafts`: exactly what the page listed, so a list that changed meanwhile closes nothing. */
export interface RequirementCloseDraftsBody {
  readonly drafts: readonly { readonly path: string; readonly became: string }[];
}

export interface RequirementCloseDraftsResponse {
  readonly thread: number;
  readonly drafts: readonly string[];
}

/** `GET /loomwright/requirement-threads/:id`. */
export interface RequirementThreadResponse {
  readonly thread: RequirementThreadSummary & {
    readonly workspace_id: number;
    readonly turns_list: readonly RequirementTurn[];
    readonly files: readonly RequirementThreadFile[];
    /** D195: absent from an older kernel. */
    readonly drafts?: readonly RequirementThreadDraft[];
    readonly closing_drafts?: boolean;
    readonly live_session: { readonly id: number; readonly status: string } | null;
  };
}

export interface RequirementThreadCloseResponse {
  readonly thread: number;
  readonly status: "open" | "closed";
}
