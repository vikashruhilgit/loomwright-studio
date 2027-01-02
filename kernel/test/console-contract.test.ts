// The app's API contract, pinned from the kernel side (phase 5 item 01).
// `app/src/api/contract.ts` is read as TEXT, never imported: the kernel's
// tsconfig includes only `src` and `test`, and its build stays `rootDir src`,
// so no kernel file may depend on the app package. Five pins:
//
//   1. `CONTRACT_ROUTES`' methods, paths and origins equal the list written
//      literally below, each route once, so a route can't be added, dropped or
//      renamed in the contract without this test saying so.
//   2. Every route the contract marks existing (an origin that is not a phase 5
//      `item-NN`, a phase 6 `p6-item-NN`, a phase 7 `p7-item-NN` or a phase 8
//      `p8-item-NN`) is one the
//      kernel serves today: a phase 1 route or a shipped contribution's route,
//      same method and same declared path. The routes phase 5, phase 6, phase 7
//      and phase 8 items add are not checked here; each item's own test pins its
//      route against the contract. Phase 7's twelve and phase 8's seventeen are listed
//      below and never counted as existing (phase 8's are served by items 03, 06, 08, 17, 18, 23 and 27; pinned in "phase 8's served routes").
//      lc-1's seven Loomwright cockpit routes and lc-2's two count as existing: the console's loomwright part
//      serves each, built by lc-2 (pinned in "lc-1's seven routes" and "lc-2's two routes").
//   3. The contract's `SessionOutputKind` union carries exactly the values of
//      `SESSION_OUTPUT_KINDS` (`kernel/src/console/output.ts`).
//   4. The shared playbook policy editor's `POLICY_FIELDS` and `READ_ONLY_POLICY_FIELDS`
//      (`app/src/components/PlaybookPolicy/PlaybookPolicy.tsx`, also read as text) are together exactly
//      `PLAYBOOK_POLICY_FIELDS` (`kernel/src/playbooks/store.ts`), in order. `READ_ONLY_POLICY_FIELDS`
//      are the rows Chat's card shows but does not edit; the Playbooks screen edits `mode` too, through
//      `modePolicyRow` (so the list is the fields' split between "edited by the shared editor" and
//      "shown read-only by Chat's card", not a list of what the Playbooks screen can edit).
//   5. The Approvals screen's mirrored `MERGE_APPROVAL_ACTION`
//      (`app/src/screens/approvals/subject.ts`, read as text) equals the kernel's
//      (`kernel/src/integrations/github/repo-policy.ts`), so a rename on either side fails here.
//   6. The PR tracker's mirrored closed sets and the `TaskTicketPr` shape `GET /tasks`
//      serves: the contract's `PrTrackState` / `PrOwnerKind` unions equal `PR_TRACK_STATES` /
//      `PR_OWNER_KINDS` (`kernel/src/automate/tracker.ts`), `PrCiState` is the four CI words,
//      and `TaskTicketPr`'s fields are the card's `ticket_pr` keys, in order.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EVENT_FEED_PATH } from "../src/api/feed.js";
import { PR_OWNER_KINDS, PR_TRACK_STATES } from "../src/automate/tracker.js";
import { LOOMWRIGHT_COCKPIT_ROUTES, loomwrightPart } from "../src/console/loomwright.js";
import { SESSION_OUTPUT_KINDS } from "../src/console/output.js";
import { PHASE1_RESERVED, PHASE1_ROUTES, SHIPPED_CONTRIBUTIONS, mergeContributions } from "../src/features/index.js";
import { MERGE_APPROVAL_ACTION } from "../src/integrations/github/repo-policy.js";
import { PLAYBOOK_POLICY_FIELDS } from "../src/playbooks/store.js";

const CONTRACT = new URL("../../app/src/api/contract.ts", import.meta.url);
const PLAYBOOK_CARDS = new URL("../../app/src/components/PlaybookPolicy/PlaybookPolicy.tsx", import.meta.url);
const APPROVAL_SUBJECT = new URL("../../app/src/screens/approvals/subject.ts", import.meta.url);

interface ContractEntry {
  readonly method: string;
  readonly path: string;
  readonly origin: string;
}

/** One `CONTRACT_ROUTES` entry, on one line, as contract.ts's header asks. */
const ENTRY_LINE = /^\{ method: "([A-Z]+)", path: "([^"]+)", origin: "([a-z0-9-]+)" \},$/;

/**
 * The `CONTRACT_ROUTES` entries in `text`, in order. Every non-blank line
 * between the declaration and its closing `]` must be one entry: a line in
 * any other shape (an entry split over lines, a comment, a spread) throws,
 * so a reformatted contract fails loudly instead of losing entries silently.
 */
function contractRoutes(text: string): ContractEntry[] {
  const open = text.indexOf("export const CONTRACT_ROUTES");
  if (open === -1) throw new Error("contract.ts has no `export const CONTRACT_ROUTES`");
  const start = text.indexOf("Object.freeze([", open);
  const end = text.indexOf("\n]", start);
  if (start === -1 || end === -1) throw new Error("CONTRACT_ROUTES is not an `Object.freeze([ … ])` list");
  const body = text.slice(start + "Object.freeze([".length, end);
  const entries: ContractEntry[] = [];
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    const match = ENTRY_LINE.exec(line);
    if (match === null) throw new Error(`CONTRACT_ROUTES line is not one entry: ${line}`);
    entries.push({ method: match[1] ?? "", path: match[2] ?? "", origin: match[3] ?? "" });
  }
  return entries;
}

/** The string literals of `export type SessionOutputKind = "…" | "…";`, refusing anything else in the union. */
function sessionOutputKindUnion(text: string): string[] {
  const match = /export type SessionOutputKind =([^;]*);/.exec(text);
  if (match === null) throw new Error("contract.ts has no `export type SessionOutputKind = …;`");
  const members = (match[1] ?? "").split("|").map((m) => m.trim());
  return members.map((member) => {
    const literal = /^"([a-z_]+)"$/.exec(member);
    if (literal === null) throw new Error(`SessionOutputKind member is not a string literal: ${member}`);
    return literal[1] ?? "";
  });
}

/**
 * Every route the app calls, written out here so a change to the contract's
 * list is a change to this test too. The existing routes are the kernel's at
 * the phase 5 base; `item-NN` routes are the ones phase 5 items 02-06 add
 * (item 07 adds none: it widens `POST /agents/:id/set`), and `p6-item-NN`
 * routes the ones phase 6 items 03 and 07 add (item 08 adds none: it widens
 * `POST /agents/:id/set` to take `connectors`); `github-app` routes are the
 * GitHub App connect's two owner routes (D36), served by the setup flow: they
 * open and close the setup window; `p7-item-NN` routes are the twelve phase 7
 * items 03-08 add (the app's one `PUT`, the memory write, among them); `p8-item-NN`
 * routes are the seven phase 8 item 01 declares for items 03, 06 and 08, plus item 17's four
 * thread routes (summarize, summary, start-fresh, rename) and item 18's three
 * saved-workspaces routes (list or look up, add, remove), all GET or POST; `d51` routes are
 * the away setting's four (read, set (a `PUT`), off, Keep running), served by the console's away part; the `d52`
 * route is the owner's skill file delete (the app's one `DELETE`), served by the gui feature's memory part;
 * the seven `lc-1` routes are the Loomwright cockpit's (overview, workspace, refresh, modes read and set (a
 * `PUT`), action start, action run) and the two `lc-2` routes its engine adds (the refresh schedule write, a
 * `PUT`, and a readiness re-run), all served by the console's loomwright part.
 */
const EXPECTED_ROUTES: readonly ContractEntry[] = [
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
];

/** A route the contract says the kernel already serves: any origin but a phase 5 item's (`item-NN`), a phase 6 item's (`p6-item-NN`), a phase 7 item's (`p7-item-NN`) or a phase 8 item's (`p8-item-NN`). */
const isExisting = (entry: ContractEntry): boolean => !/^(p[678]-)?item-\d{2}$/.test(entry.origin);

const key = (r: { readonly method: string; readonly path: string }): string => `${r.method} ${r.path}`;

const contractText = readFileSync(CONTRACT, "utf8");

describe("the app contract's routes (app/src/api/contract.ts, read as text)", () => {
  const routes = contractRoutes(contractText);

  it("are exactly the routes listed here, in order: methods, paths and origins", () => {
    expect(routes).toEqual(EXPECTED_ROUTES);
  });

  it("list each route once", () => {
    const keys = EXPECTED_ROUTES.map(key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(routes.map(key)).size).toBe(routes.length);
  });

  it("every route marked existing is one the kernel serves: a phase 1 route or a shipped contribution's, same method and declared path", () => {
    const merged = mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED);
    const served = new Set([...PHASE1_ROUTES.map(key), ...merged.routes.map(key)]);
    const existing = routes.filter(isExisting);
    // 255 existing routes (D345 adds one, D342 adds one, D341 adds seven, D340 adds four, D339 adds seven, D338 adds two, D334 adds one, D326 adds four, D320 adds three, D327 adds five, D317 adds three, D319 adds one, D322 adds five, and names the two of the usage window, D304 adds three, D302 adds one, D313 adds one, D303 adds two, D299 adds one, D296 adds one, D294 adds one, D289 adds one, D287 adds three, D286 adds two, D281 adds one, D280 adds one, D267 adds three, D262 adds one, D230 adds five, D240 adds one, D235 adds two, D225 adds three, D206 adds four, D217 two, D222 three, D227 one): 4 phase 1, then brain, notifications, approvals, triggers, playbooks, agents, the GitHub App's two owner routes (served by the setup flow), D42's two Settings auth writes, the reply to a run's last message, D51's four away routes, D52's skill file delete, lc-1's seven Loomwright cockpit routes, lc-2's four, the Catch up route, lc-6's run list, lc-9's run details, hk-1's four archive and restore routes and lq1's four run queue routes and lq2's Manager slot read and write, and lq3's question settings read and write and the Manager's answers list, and lq8's lanes read and lane answer and the run-provider write, the Lanes page's run read, one-lane stop and Tell this lane, and the Sessions page's lane sessions and lane log reads, and D61's Ready check read and Check again, and D62's Update Loomwright read and start, and D66's unattended-update switch, and D70's machine-watch switch read and write, its System health reads, its guarded kill, its storage read and its Hold/Release, and D80's merge-overlap reads for the Lanes page and the merge card and the project's policy read and owner Save, D87's lane watchdog read and owner write, and D77's gateway read, Remote mode switch and Telegram's six setup routes (build 3), and D93's update hold start, cancel and stop, and D112's app heartbeat, and D115's charter workspace add, and D116's Tell this lane outcome read, and D120's standing-answer list, undo, card read and set, and the run's tier figure, and D121's run metrics read, and D123's Continue on a stalled lane, and D119's lane limit read and owner write and a project's merge setting read and owner write, and D133's disk page read, Measure and Clean, and D135's Requirements tab: its list and file reads, a conversation's start, read, reply and close, and D143's machine reading and its Check again, and D147's AI routing read, and D148's AI routing Save and its Allow or Remove, and D151's project cleanup setting read and owner write, and D156's guard-off relaunch of one stalled lane, and D161's alerts read, usage-checks write, Dismiss and Mute, and D162's repeat-wake limit read and owner write, and D163's network Retry of one lane, and D165's Dismiss all of the unusual-use alerts, and D166's Read now of the usage limits, and D172's project risk path list and append-only file list reads and owner writes, and D174's Re-check of one lane's moved PR, and D175's lanes-at-once default read and owner write, the Start page's Parallel prefill and the Change of a live run's lanes at once, and D176's GitHub App reconnect, and D193's item list refresh switch read and owner write, and D201's sign-in check read and Check again, and D198's Edit form read and save, and D195's close of the drafts a requirement covers.
    expect(existing).toHaveLength(255);
    expect(existing.filter((r) => r.origin === "d326").map(key)).toEqual(["GET /automations/starts", "POST /automations/drafts", "GET /automations/history", "GET /automations/history/:id"]);
    expect(existing.filter((r) => r.origin === "d338").map(key)).toEqual(["GET /frame", "POST /frame/install"]);
    expect(existing.filter((r) => r.origin === "d339").map(key)).toEqual(["GET /frame/library", "POST /frame/library/folders", "PUT /frame/library/folders/:id", "DELETE /frame/library/folders/:id", "PUT /frame/library/place", "POST /frame/projects", "PUT /frame/projects/:id"]);
    expect(existing.filter((r) => r.origin === "d340").map(key)).toEqual(["GET /frame/projects/:id", "GET /frame/thing", "GET /frame/picture/:key", "POST /frame/approve"]);
    expect(existing.filter((r) => r.origin === "d341").map(key)).toEqual(["POST /frame/finish", "GET /frame/makers", "POST /frame/making", "GET /frame/making/:id", "POST /frame/making/:id/make", "POST /frame/making/:id/stop", "POST /frame/making/:id/look"]);
    expect(existing.filter((r) => r.origin === "d342").map(key)).toEqual(["POST /frame/library/delete"]);
    expect(existing.filter((r) => r.origin === "d345").map(key)).toEqual(["GET /frame/clip/:key"]);
    expect(existing.filter((r) => r.origin === "d286").map(key)).toEqual(["GET /loomwright/doing"]);
    expect(existing.filter((r) => r.origin === "d292").map(key)).toEqual(["GET /loomwright/doing/step"]);
    expect(existing.filter((r) => r.origin === "d294").map(key)).toEqual(["GET /loomwright/workspaces/:id/pr-reviewers"]);
    expect(existing.filter((r) => r.origin === "d287").map(key)).toEqual(["GET /loomwright/doing/ask", "POST /loomwright/doing/ask", "POST /loomwright/doing/ask/stop"]);
    expect(existing.filter((r) => r.origin === "d262").map(key)).toEqual(["GET /voice-approval/names"]);
    expect(existing.filter((r) => r.origin === "d227").map(key)).toEqual(["GET /health/groups"]);
    expect(existing.filter((r) => r.origin === "d303").map(key)).toEqual(["GET /health/stuck", "PUT /health/stuck"]);
    expect(existing.filter((r) => r.origin === "d222").map(key)).toEqual(["GET /power", "PUT /power/alerts", "PUT /power/keep-awake"]);
    expect(existing.filter((r) => r.origin === "d225").map(key)).toEqual(["GET /loomwright/setup-review", "POST /loomwright/setup-review/read", "POST /loomwright/setup-review/lines"]);
    expect(existing.filter((r) => r.origin === "d304").map(key)).toEqual(["POST /loomwright/setup-cards/:id/open", "POST /loomwright/setup-cards/:id/approve", "POST /loomwright/setup-cards/:id/later"]);
    expect(existing.filter((r) => r.origin === "d317").map(key)).toEqual(["GET /loomwright/approved-setup", "POST /loomwright/approved-setup/open", "POST /loomwright/approved-setup/approve"]);
    expect(existing.filter((r) => r.origin === "d334").map(key)).toEqual(["POST /loomwright/approved-setup/turn-off"]);
    expect(existing.filter((r) => r.origin === "d217").map(key)).toEqual(["GET /wright/access", "PUT /wright/access"]);
    expect(existing.filter((r) => r.origin === "d193").map(key)).toEqual(["GET /loomwright/workspaces/:id/item-refresh", "PUT /loomwright/workspaces/:id/item-refresh"]);
    expect(existing.filter((r) => r.origin === "d198").map(key)).toEqual(["GET /agents/:id/edit", "POST /agents/:id/edit"]);
    expect(existing.filter((r) => r.origin === "d176").map(key)).toEqual(["POST /connectors/github/app/reconnect"]);
    expect(existing.filter((r) => r.origin === "d175").map(key)).toEqual([
      "POST /loomwright/workspaces/:id/lanes/parallel",
      "GET /loomwright/workspaces/:id/lane-default",
      "PUT /loomwright/workspaces/:id/lane-default",
      "GET /loomwright/workspaces/:id/parallel-resolve",
    ]);
    expect(existing.filter((r) => r.origin === "d172").map(key)).toEqual([
      "GET /loomwright/workspaces/:id/risk-paths",
      "PUT /loomwright/workspaces/:id/risk-paths",
      "GET /loomwright/workspaces/:id/append-files",
      "PUT /loomwright/workspaces/:id/append-files",
    ]);
    expect(existing.filter((r) => r.origin === "d166").map(key)).toEqual(["POST /budget/usage/read-now"]);
    expect(existing.filter((r) => r.origin === "d165").map(key)).toEqual(["POST /budget/alerts/dismiss-all"]);
    expect(existing.filter((r) => r.origin === "d174").map(key)).toEqual(["POST /loomwright/workspaces/:id/lanes/recheck"]);
    expect(existing.filter((r) => r.origin === "d163").map(key)).toEqual(["POST /loomwright/workspaces/:id/lanes/network-retry"]);
    expect(existing.filter((r) => r.origin === "d162").map(key)).toEqual(["GET /automate/wake-stop", "PUT /automate/wake-stop"]);
    expect(existing.filter((r) => r.origin === "d327").map(key)).toEqual(["GET /budget/limits", "PUT /budget/limits/choice", "POST /budget/limits/notices/:id/ok", "POST /budget/limits/notices/:id/start", "POST /budget/limits/suggestion"]);
    expect(existing.filter((r) => r.origin === "d161").map(key)).toEqual(["GET /budget/alerts", "PUT /budget/usage-checks", "POST /budget/alerts/:id/dismiss", "POST /budget/alerts/:id/mute"]);
    expect(existing.filter((r) => r.origin === "d156").map(key)).toEqual(["POST /loomwright/workspaces/:id/lanes/guard-off-relaunch"]);
    expect(existing.filter((r) => r.origin === "d151").map(key)).toEqual(["GET /loomwright/workspaces/:id/cleanup-mode", "PUT /loomwright/workspaces/:id/cleanup-mode"]);
    expect(existing.filter((r) => r.origin === "d135")).toHaveLength(8);
    expect(existing.filter((r) => r.origin === "d133").map(key)).toEqual(["GET /health/disk", "POST /health/disk/measure", "POST /health/disk/clean"]);
    expect(existing.filter((r) => r.origin === "d123").map(key)).toEqual(["POST /loomwright/workspaces/:id/lanes/continue"]);
    expect(existing.filter((r) => r.origin === "d240").map(key)).toEqual(["POST /app/failures"]);
    expect(existing.filter((r) => r.origin === "d230").map(key)).toEqual(["GET /browser/asks", "POST /browser/asks/:id", "GET /browser/tasks", "GET /browser/tasks/:id", "POST /browser/tasks/:id/stop", "POST /browser/ask-wright", "POST /browser/read-page", "POST /browser/read-parts"]);
    expect(existing.filter((r) => r.origin === "d319").map(key)).toEqual(["POST /browser/model-questions/:id/answer"]);
    expect(existing.filter((r) => r.origin === "d112").map(key)).toEqual(["POST /app/heartbeat"]);
    expect(existing.filter((r) => r.origin === "d115").map(key)).toEqual(["POST /agents/:id/workspaces/add"]);
    expect(existing.filter((r) => r.origin === "d116").map(key)).toEqual(["GET /loomwright/workspaces/:id/lanes/tell/:note"]);
    expect(existing.filter((r) => r.origin === "d119").map(key)).toEqual(["GET /automate/lane-limit", "PUT /automate/lane-limit", "GET /loomwright/workspaces/:id/merge-mode", "PUT /loomwright/workspaces/:id/merge-mode"]);
    expect(existing.filter((r) => r.origin === "d120").map(key)).toEqual([
      "GET /standing-answers",
      "POST /standing-answers/:id/revoke",
      "GET /approvals/:id/standing-answer",
      "POST /approvals/:id/standing-answer",
      "GET /automate/tiers/:run_id",
    ]);
    expect(existing.filter((r) => r.origin === "d121").map(key)).toEqual(["GET /loomwright/workspaces/:id/automate-runs/:run_id/metrics"]);
    expect(existing.filter((r) => r.origin === "d143").map(key)).toEqual(["GET /detect", "POST /detect/refresh"]);
    expect(existing.filter((r) => r.origin === "d201").map(key)).toEqual(["GET /detect/sign-ins", "POST /detect/sign-ins/refresh"]);
    expect(existing.filter((r) => r.origin === "d147").map(key)).toEqual(["GET /loomwright/workspaces/:id/ai-routing"]);
    expect(existing.filter((r) => r.origin === "d148").map(key)).toEqual(["PUT /loomwright/workspaces/:id/ai-routing", "POST /loomwright/workspaces/:id/ai-routing/grants"]);
    expect(existing.filter((r) => r.origin === "d93").map(key)).toEqual(["POST /loomwright/plugin-update/hold", "POST /loomwright/plugin-update/hold/cancel", "POST /loomwright/plugin-update/hold/stop"]);
    expect(existing.filter((r) => r.origin === "d87").map(key)).toEqual(["GET /automate/lane-watchdog", "PUT /automate/lane-watchdog"]);
    expect(existing.filter((r) => r.origin === "d77").map(key)).toEqual([
      "GET /gateway",
      "POST /gateway/remote",
      "GET /gateway/telegram",
      "POST /gateway/telegram/token",
      "POST /gateway/telegram/pair",
      "POST /gateway/telegram/unpair",
      "POST /gateway/telegram/disconnect",
      "PUT /gateway/telegram/text-mode",
    ]);
    expect(existing.filter((r) => r.origin === "d80").map(key)).toEqual(["GET /loomwright/workspaces/:id/merge-overlap", "GET /loomwright/workspaces/:id/merge-overlap/policy", "PUT /loomwright/workspaces/:id/merge-overlap/policy", "GET /loomwright/merge-overlap/pr"]);
    expect(existing.filter((r) => r.origin === "d70").map(key)).toEqual(["GET /loomwright/machine-watch", "PUT /loomwright/machine-watch", "GET /health", "GET /health/summary", "POST /health/kill", "GET /health/storage", "POST /health/hold"]);
    expect(existing.filter((r) => r.origin === "lq1").map(key)).toEqual(["GET /automate/run-queue", "PUT /automate/run-queue/limit", "POST /automate/run-queue/:queue_id/move", "POST /automate/run-queue/:queue_id/remove"]);
    expect(existing.filter((r) => r.origin === "hk-1").map(key)).toEqual(["POST /playbooks/:id/archive", "POST /playbooks/:id/restore", "POST /agents/:id/archive", "POST /agents/:id/restore"]);
    expect(existing.filter((r) => r.origin === "d51").map(key)).toEqual(["GET /away", "PUT /away", "POST /away/off", "POST /away/keep"]);
    expect(existing.filter((r) => r.origin === "d52").map(key)).toEqual(["DELETE /memory/file"]);
    expect(existing.filter((r) => r.origin === "d322").map(key)).toEqual(["POST /messages/:id/take-back", "POST /triggers/:id/remove", "POST /wakeups/:id/cancel", "POST /memory/file/restore", "POST /loomwright/workspaces/:id/requirements/mark-done", "GET /usage-window", "PUT /usage-window"]);
    const unserved = existing.filter((r) => !served.has(key(r))).map(key);
    expect(unserved).toEqual([]);
  });

  it("lists phase 6's six routes as not yet served: items 03 and 07 add them", () => {
    const phase6 = routes.filter((r) => r.origin.startsWith("p6-"));
    expect(phase6.map((r) => [r.origin, key(r)])).toEqual([
      ["p6-item-03", "GET /connectors"],
      ["p6-item-03", "POST /connectors/github/token"],
      ["p6-item-03", "POST /connectors/github/disconnect"],
      ["p6-item-03", "GET /connectors/github/repos"],
      ["p6-item-07", "GET /drafts"],
      ["p6-item-07", "GET /drafts/:id"],
    ]);
    expect(phase6.filter(isExisting)).toEqual([]);
  });

  it("lists phase 7's twelve routes as not yet served: items 03 to 08 add them", () => {
    const phase7 = routes.filter((r) => r.origin.startsWith("p7-"));
    expect(phase7.map((r) => [r.origin, key(r)])).toEqual([
      ["p7-item-03", "GET /tasks"],
      ["p7-item-03", "GET /tasks/:kind/:id"],
      ["p7-item-04", "GET /playbooks/:id/runs"],
      ["p7-item-04", "GET /playbooks/:id/versions"],
      ["p7-item-05", "GET /schedule"],
      ["p7-item-05", "GET /triggers/:id/fires"],
      ["p7-item-06", "GET /memory"],
      ["p7-item-06", "GET /memory/file"],
      ["p7-item-06", "PUT /memory/file"],
      ["p7-item-07", "GET /budget/usage"],
      ["p7-item-07", "GET /audit"],
      ["p7-item-08", "GET /settings"],
    ]);
    expect(phase7.filter(isExisting)).toEqual([]);
  });

  it("lists phase 8's twenty routes, each GET or POST: items 03, 06, 08, 17, 18, 23 and 27 serve theirs", () => {
    const phase8 = routes.filter((r) => r.origin.startsWith("p8-"));
    expect(phase8.map((r) => [r.origin, key(r)])).toEqual([
      ["p8-item-03", "GET /connectors/github/app/upgrade"],
      ["p8-item-06", "POST /connectors/mcp/:kind/connect"],
      ["p8-item-06", "POST /connectors/mcp/:kind/connect/cancel"],
      ["p8-item-06", "POST /connectors/mcp/:kind/disconnect"],
      ["p8-item-06", "GET /connectors/mcp/:kind/setup"],
      ["p8-item-06", "POST /connectors/mcp/:kind/setup/remove"],
      ["p8-item-08", "GET /repos/policy"],
      ["p8-item-08", "POST /repos/policy/:owner/:repo/detect"],
      ["p8-item-08", "POST /repos/policy/:owner/:repo"],
      ["p8-item-17", "POST /threads/:agent/:thread/summarize"],
      ["p8-item-17", "GET /threads/:agent/:thread/summary"],
      ["p8-item-17", "POST /threads/:agent/:thread/start-fresh"],
      ["p8-item-17", "POST /threads/:agent/:thread/rename"],
      ["p8-item-18", "GET /workspaces"],
      ["p8-item-18", "POST /workspaces"],
      ["p8-item-18", "POST /workspaces/:id/remove"],
      ["p8-item-18", "POST /workspaces/:id/restore"],
      ["p8-item-23", "GET /automate/paused-runs"],
      ["p8-item-23", "POST /automate/paused-runs/:run_id/resume"],
      ["p8-item-27", "POST /automate/paused-runs/:run_id/retire"],
      ["p8-item-27", "POST /automate/paused-runs/:run_id/close"],
      ["p8-item-23", "GET /automate/paused-runs/:run_id/discard-plan"],
      ["p8-item-23", "POST /automate/paused-runs/:run_id/discard"],
    ]);
    expect(phase8.filter(isExisting)).toEqual([]);
    expect(phase8.every((r) => r.method === "GET" || r.method === "POST")).toBe(true);
  });

  it("phase 8's served routes: item 06's three, item 03's upgrade route, item 08's three, item 17's four, item 18's three, item 23's four (the paused-runs list, Resume, Discard plan and Discard) and item 27's two (the paused-runs Retire and its close again) are in the shipped composition", () => {
    const merged = mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED);
    const served = new Set(merged.routes.map(key));
    const phase8 = routes.filter((r) => r.origin.startsWith("p8-"));
    const servedBy = (origin: string): string[] => phase8.filter((r) => r.origin === origin && served.has(key(r))).map(key);
    expect(servedBy("p8-item-06")).toEqual(["POST /connectors/mcp/:kind/connect", "POST /connectors/mcp/:kind/connect/cancel", "POST /connectors/mcp/:kind/disconnect", "GET /connectors/mcp/:kind/setup", "POST /connectors/mcp/:kind/setup/remove"]);
    expect(servedBy("p8-item-03")).toEqual(["GET /connectors/github/app/upgrade"]);
    expect(servedBy("p8-item-08")).toEqual(["GET /repos/policy", "POST /repos/policy/:owner/:repo/detect", "POST /repos/policy/:owner/:repo"]);
    expect(servedBy("p8-item-17")).toEqual(["POST /threads/:agent/:thread/summarize", "GET /threads/:agent/:thread/summary", "POST /threads/:agent/:thread/start-fresh", "POST /threads/:agent/:thread/rename"]);
    expect(servedBy("p8-item-18")).toEqual(["GET /workspaces", "POST /workspaces", "POST /workspaces/:id/remove", "POST /workspaces/:id/restore"]);
    expect(servedBy("p8-item-23")).toEqual(["GET /automate/paused-runs", "POST /automate/paused-runs/:run_id/resume", "GET /automate/paused-runs/:run_id/discard-plan", "POST /automate/paused-runs/:run_id/discard"]);
    expect(servedBy("p8-item-27")).toEqual(["POST /automate/paused-runs/:run_id/retire", "POST /automate/paused-runs/:run_id/close"]);
  });

  it("lc-1's seven routes are the Loomwright cockpit's, each served by the console's loomwright part, and its one PUT is the mode write", () => {
    const lc1 = routes.filter((r) => r.origin === "lc-1").map(key);
    expect(lc1).toEqual([
      "GET /loomwright/overview",
      "GET /loomwright/workspaces/:id",
      "POST /loomwright/workspaces/:id/refresh",
      "GET /loomwright/workspaces/:id/modes",
      "PUT /loomwright/workspaces/:id/modes",
      "POST /loomwright/workspaces/:id/actions/:action/start",
      "GET /loomwright/action-runs/:id",
    ]);
    const merged = mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED);
    const servedByLoomwright = new Set(loomwrightPart.routes.map(key));
    expect(lc1.filter((k) => servedByLoomwright.has(k))).toEqual(lc1);
    expect(merged.routes.filter((r) => r.owner === "console" && servedByLoomwright.has(key(r))).map(key).slice(0, 7)).toEqual(lc1);
  });

  it("lc-2's four routes are the cockpit engine's schedule write (its one PUT), readiness re-run and per-run Stop and Kill, each served by the console's loomwright part; with lc-6's run list, lc-9's details and lq2's Manager slot the part serves exactly the sixteen (now with D70's machine-watch switch)", () => {
    const lc2 = routes.filter((r) => r.origin === "lc-2").map(key);
    expect(lc2).toEqual(["PUT /loomwright/workspaces/:id/schedule", "POST /loomwright/workspaces/:id/readiness", "POST /loomwright/action-runs/:id/stop", "POST /loomwright/action-runs/:id/kill"]);
    const merged = mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED);
    const servedByLoomwright = new Set(loomwrightPart.routes.map(key));
    expect(lc2.filter((k) => servedByLoomwright.has(k))).toEqual(lc2);
    expect(routes.filter((r) => r.origin === "lc-6").map(key)).toEqual(["GET /loomwright/workspaces/:id/automate-runs"]);
    expect(routes.filter((r) => r.origin === "lc-9").map(key)).toEqual(["GET /loomwright/workspaces/:id/automate-runs/:run_id"]);
    const cockpit = routes.filter((r) => r.origin === "lc-1" || r.origin === "lc-2" || r.origin === "lw-catchup" || r.origin === "lc-6" || r.origin === "lc-9" || r.origin === "lq2" || r.origin === "lq3" || (r.origin === "lq8" && r.path.startsWith("/loomwright/")) || r.origin === "d61" || r.origin === "d72" || r.origin === "d62" || r.origin === "d66" || r.origin === "d93" || (r.origin === "d70" && r.path.startsWith("/loomwright/")) || r.origin === "d80" || r.origin === "d99" || r.origin === "d116" || r.origin === "d121" || r.origin === "d123" || (r.origin === "d119" && r.path.startsWith("/loomwright/")) || r.origin === "d147" || r.origin === "d148" || r.origin === "d151" || r.origin === "d156" || r.origin === "d163" || r.origin === "d172" || r.origin === "d174" || r.origin === "d175" || r.origin === "d193" || r.origin === "d286" || r.origin === "d292" || r.origin === "d294" || r.origin === "d287").map(key);
    expect(cockpit).toHaveLength(74);
    expect(LOOMWRIGHT_COCKPIT_ROUTES.map(key)).toEqual(cockpit);
    expect(merged.routes.filter((r) => r.owner === "console" && servedByLoomwright.has(key(r))).map(key)).toEqual(cockpit);
  });

  it("the feed route is the path the API server upgrades", () => {
    const feed = routes.filter((r) => r.origin === "item-02" && r.method === "GET" && r.path.endsWith("/stream"));
    expect(feed.map((r) => r.path)).toEqual([EVENT_FEED_PATH]);
  });
});

describe("the contract's session output kinds", () => {
  it("are the same six values as SESSION_OUTPUT_KINDS, each once", () => {
    const union = sessionOutputKindUnion(contractText);
    expect(new Set(union).size).toBe(union.length);
    expect([...union].sort()).toEqual([...SESSION_OUTPUT_KINDS].sort());
    expect([...union].sort()).toEqual(["assistant_text", "result", "system", "tool_call", "tool_decision", "tool_result"]);
  });
});

/** The string literals of `export const <name> = ["…", …] as const;` in `text`, refusing anything else in the list. */
function constStringList(text: string, name: string): string[] {
  const match = new RegExp(`export const ${name} = \\[([^\\]]*)\\] as const;`).exec(text);
  if (match === null) throw new Error(`no \`export const ${name} = [ … ] as const;\``);
  return (match[1] ?? "")
    .split(",")
    .map((m) => m.trim())
    .filter((m) => m !== "")
    .map((member) => {
      const literal = /^"([a-z_]+)"$/.exec(member);
      if (literal === null) throw new Error(`${name} member is not a string literal: ${member}`);
      return literal[1] ?? "";
    });
}

describe("the shared policy editor's fields (app/src/components/PlaybookPolicy/PlaybookPolicy.tsx, read as text)", () => {
  it("POLICY_FIELDS then READ_ONLY_POLICY_FIELDS are exactly the kernel's PLAYBOOK_POLICY_FIELDS, in order", () => {
    const cards = readFileSync(PLAYBOOK_CARDS, "utf8");
    const edited = constStringList(cards, "POLICY_FIELDS");
    const shown = constStringList(cards, "READ_ONLY_POLICY_FIELDS");
    expect([...edited, ...shown]).toEqual([...PLAYBOOK_POLICY_FIELDS]);
    expect(shown).toEqual(["mode", "merge_requirement", "pr_claim"]);
  });
});

/** The string literal of `export const MERGE_APPROVAL_ACTION = "…";` in `text`; throws when it is missing or not a plain literal. */
function mirroredMergeAction(text: string): string {
  const match = /^export const MERGE_APPROVAL_ACTION = "([a-z_]+)";$/m.exec(text);
  if (match === null) throw new Error('no `export const MERGE_APPROVAL_ACTION = "…";` line');
  return match[1] ?? "";
}

describe("the Approvals screen's merge action (app/src/screens/approvals/subject.ts, read as text)", () => {
  it("MERGE_APPROVAL_ACTION is the kernel's, so the merge card is drawn for exactly the approval item 09 files", () => {
    expect(mirroredMergeAction(readFileSync(APPROVAL_SUBJECT, "utf8"))).toBe(MERGE_APPROVAL_ACTION);
    expect(MERGE_APPROVAL_ACTION).toBe("kernel_merge_approval_request");
  });
});

/** The string literals of `export type <name> = "…" | "…";` in `text`, refusing anything else in the union. */
function stringUnion(text: string, name: string): string[] {
  const match = new RegExp(`export type ${name} =([^;]*);`).exec(text);
  if (match === null) throw new Error(`contract.ts has no \`export type ${name} = …;\``);
  return (match[1] ?? "").split("|").map((member) => {
    const literal = /^"([a-z_]+)"$/.exec(member.trim());
    if (literal === null) throw new Error(`${name} member is not a string literal: ${member.trim()}`);
    return literal[1] ?? "";
  });
}

/** The field names of `export interface <name> { … }` in `text`, in order (one `readonly <field>: …;` per line). */
function interfaceFields(text: string, name: string): string[] {
  const start = text.indexOf(`export interface ${name} {`);
  if (start === -1) throw new Error(`contract.ts has no \`export interface ${name} {\``);
  const end = text.indexOf("\n}", start);
  return [...text.slice(start, end).matchAll(/^ {2}readonly ([a-z_]+): /gm)].map((m) => m[1] ?? "");
}

describe("the PR tracker's mirrored sets and the card's ticket_pr (contract.ts, read as text)", () => {
  it("PrTrackState is exactly PR_TRACK_STATES, in order", () => {
    expect(stringUnion(contractText, "PrTrackState")).toEqual([...PR_TRACK_STATES]);
    expect(stringUnion(contractText, "PrTrackState")).toEqual(["open", "draft", "ready", "parked", "merged", "closed"]);
  });

  it("PrOwnerKind is exactly PR_OWNER_KINDS, in order, and PrCiState is the four CI words", () => {
    expect(stringUnion(contractText, "PrOwnerKind")).toEqual([...PR_OWNER_KINDS]);
    expect(stringUnion(contractText, "PrCiState")).toEqual(["green", "pending", "failing", "none"]);
  });

  it("TaskTicketPr declares the card's ticket_pr keys in order, and TaskBoardItem ends with ticket_pr", () => {
    expect(interfaceFields(contractText, "TaskTicketPr")).toEqual(["ticket", "repo", "number", "url", "state", "head_sha", "approvals", "ci", "owner_kind", "merged_by_gate", "updated"]);
    expect(interfaceFields(contractText, "TaskBoardItem").slice(-5)).toEqual(["creator_agent", "creator_session", "ticket_pr", "auth_recovered_by", "settled"]);
    expect(contractText).toContain("readonly ticket_pr: TaskTicketPr | null;");
    expect(contractText).toMatch(/export interface PrTrack \{[^}]*readonly state: PrTrackState;[^}]*readonly ci_state: PrCiState \| null;/);
  });

  it("the readers refuse a union member that is not a string literal and a missing interface", () => {
    expect(() => stringUnion('export type PrTrackState = "open" | Other;\n', "PrTrackState")).toThrow(/not a string literal/);
    expect(() => stringUnion("export type X = \"a\";\n", "PrTrackState")).toThrow(/no `export type PrTrackState/);
    expect(() => interfaceFields("export interface X {\n}\n", "TaskTicketPr")).toThrow(/no `export interface TaskTicketPr/);
  });
});

describe("the text readers fail loudly on a contract they can't read", () => {
  it("refuses a CONTRACT_ROUTES line that is not one entry (an entry split over two lines)", () => {
    const split = 'export const CONTRACT_ROUTES: readonly ContractRoute[] = Object.freeze([\n  { method: "GET",\n    path: "/status", origin: "phase-1" },\n]);\n';
    expect(() => contractRoutes(split)).toThrow(/not one entry/);
  });

  it("refuses a contract with no CONTRACT_ROUTES", () => {
    expect(() => contractRoutes("export const ROUTES = [];\n")).toThrow(/no `export const CONTRACT_ROUTES`/);
  });

  it("refuses a const list member that is not a string literal, and a missing list", () => {
    expect(() => constStringList('export const POLICY_FIELDS = ["model", OTHER] as const;\n', "POLICY_FIELDS")).toThrow(/not a string literal/);
    expect(() => constStringList("export const OTHER = [] as const;\n", "POLICY_FIELDS")).toThrow(/no `export const POLICY_FIELDS/);
    expect(constStringList('export const POLICY_FIELDS = ["model", "mode"] as const;\n', "POLICY_FIELDS")).toEqual(["model", "mode"]);
  });

  it("refuses a merge action line that is missing or not a plain string literal", () => {
    expect(() => mirroredMergeAction("export const OTHER = 1;\n")).toThrow(/no `export const MERGE_APPROVAL_ACTION/);
    expect(() => mirroredMergeAction("export const MERGE_APPROVAL_ACTION = ACTION;\n")).toThrow(/no `export const MERGE_APPROVAL_ACTION/);
    expect(mirroredMergeAction('x\nexport const MERGE_APPROVAL_ACTION = "a_b";\n')).toBe("a_b");
  });

  it("refuses a SessionOutputKind member that is not a string literal", () => {
    expect(() => sessionOutputKindUnion('export type SessionOutputKind = "result" | Other;\n')).toThrow(/not a string literal/);
  });

  it("reads a well-formed list and union", () => {
    const text =
      'export const CONTRACT_ROUTES: readonly ContractRoute[] = Object.freeze([\n  { method: "GET", path: "/status", origin: "phase-1" },\n\n  { method: "POST", path: "/pause", origin: "item-05" },\n]);\nexport type SessionOutputKind = "result" | "system";\n';
    expect(contractRoutes(text)).toEqual([
      { method: "GET", path: "/status", origin: "phase-1" },
      { method: "POST", path: "/pause", origin: "item-05" },
    ]);
    expect(sessionOutputKindUnion(text)).toEqual(["result", "system"]);
  });
});
