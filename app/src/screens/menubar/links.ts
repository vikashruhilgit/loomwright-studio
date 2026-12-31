// Where a notification link lands (item 17). The main process sends only
// `notification/<id>` or `invalid-link` (`./state.ts`); for a notification the
// host reads `GET /notifications/:id` and this module maps the answer to an
// app route through a closed list. The answer is untrusted: every field is
// shape-checked, and anything the list does not name opens nothing.
//
// - `kernel:approval` whose title is the kernel's `Approval <id>: <action>`
//   (`kernel/src/approvals/store.ts`) -> `#/approvals/<id>`. The contract
//   carries no approval reference on a notification, so the id comes from the
//   kernel-authored title, and only for this source: agents can only post
//   `agent:<name>` sources (`kernel/src/notifications/tool.ts`), so an agent
//   cannot forge an approval link. Pinned by `./kernel-mirror.test.ts`.
// - `agent:<name>` -> that agent's thread (`#/chat` for Wright).
// - `trigger:<id>` -> `#/chat`, Wright's thread, where playbook cards appear
//   (the detail's `trigger` names no owning agent).
// - a `kernel:` one whose answer has `about` (D312) -> its card while that waits, else its lane, its run or its project.
// - `kernel:away` (the away setting's one ask, D51) -> `#/settings/away`, where
//   its pause time and Keep running are. Agents can post only `agent:<name>`
//   sources, so an agent cannot forge it.
// - `kernel:power` (D222): the run it is about, on its Lanes or Runs page, when the source names one
//   (`kernel:power:lanes:<workspace>:<run id>`); else System health.
// - `kernel:mcp_connector_expired_gmail:<n>` (D226) -> that account in Integrations.
// - `kernel:mcp_connector_expired_google_calendar:<n>` (D265) -> Google Calendar in Integrations.
// - any other `kernel:<reason>` (and one from before `about`) -> the page its reason belongs to (`PAGES`), or its session.
//   One this list doesn't know opens the app where it is, no toast.
// - a 404, a failed read, or any other shape -> one toast, nothing else.
//
// Plain functions: no component, no DOM access.
import type { ApiResult } from "../../api/contract";
import { automateRunLink, laneLink, lanesLink, workspaceLink } from "../loomwright/route";
import { threadHash } from "../chat/model";
import { CALENDAR_HASH, gmailAccountHash } from "../integrations/gmail-link";

/** The kernel's source for an approval's notification (`recordNotification` in `kernel/src/approvals/store.ts`). */
export const APPROVAL_SOURCE = "kernel:approval";

/** The kernel's approval-notification title, `Approval ${id}: ${action}`, anchored. */
export const APPROVAL_TITLE = /^Approval ([1-9][0-9]{0,15}): /;

/** The kernel's source for the away setting's ask (`AWAY_NOTIFICATION_SOURCE` in `kernel/src/console/away.ts`). */
export const AWAY_SOURCE = "kernel:away";

/** Where the away ask opens: Settings, which holds the away control (its pause time and Keep running). */
export const AWAY_HASH = "#/settings/away";

/** The kernel's source for a power alert (`POWER_SOURCE` in `kernel/src/health/power-watch.ts`), and the run it names. */
const POWER_ALERT = /^kernel:power(?::(lanes|runs):([1-9][0-9]{0,15}):([A-Za-z0-9][A-Za-z0-9._-]{0,119}))?$/;

/** The kernel's source for an email account whose sign-in ended (`mcpExpiredSource` in `kernel/src/integrations/mcp/connector.ts`; for Yahoo, D320, `kernel/src/integrations/email/yahoo/connector.ts`), with its row's number. */
const GMAIL_ENDED = /^kernel:mcp_connector_expired_(?:gmail|yahoo):([1-9][0-9]{0,15})$/;

/** The same for Google Calendar's sign-in. */
const CALENDAR_ENDED = /^kernel:mcp_connector_expired_google_calendar:[1-9][0-9]{0,15}$/;

const APPROVALS_HASH = "#/approvals";
const LOOMWRIGHT_HASH = "#/loomwright";
const TEAM_HASH = "#/team";
const INTEGRATIONS_HASH = "#/integrations";

/** The page of each `kernel:<reason>`, for a notification that names nothing closer. `./kernel-mirror.test.ts` holds it to the kernel's own reasons. */
export const PAGES: Readonly<Record<string, string>> = Object.freeze({
  "help-hold": APPROVALS_HASH,
  "lane-card": APPROVALS_HASH,
  "lane-question": APPROVALS_HASH,
  "lane-watchdog": APPROVALS_HASH,
  "lw-manager": APPROVALS_HASH,
  "limit-stop": APPROVALS_HASH,
  "run-login": APPROVALS_HASH,
  "run-stall": APPROVALS_HASH,
  "run-step-loop": APPROVALS_HASH,
  "setup-approval": APPROVALS_HASH,
  "lane-stop": LOOMWRIGHT_HASH,
  loomwright_update: LOOMWRIGHT_HASH,
  loomwright_update_hold: LOOMWRIGHT_HASH,
  loomwright_version: LOOMWRIGHT_HASH,
  "page-start": LOOMWRIGHT_HASH,
  "run-answer": LOOMWRIGHT_HASH,
  "run-items": LOOMWRIGHT_HASH,
  "run-join": LOOMWRIGHT_HASH,
  "run-step": LOOMWRIGHT_HASH,
  "wake-stop": LOOMWRIGHT_HASH,
  agent_off: TEAM_HASH,
  delegation_depth: TEAM_HASH,
  needs_github: TEAM_HASH,
  needs_tracker: TEAM_HASH,
  github_app_rejected: INTEGRATIONS_HASH,
  app_unresponsive: "#/health",
  machine_watch: "#/health",
  "watch-problem": "#/playbooks",
  away: AWAY_HASH,
  fence: "#/settings/kernel",
  "voice-approval": "#/settings/talk",
  "usage-alert": "#/budget/unusual",
});

/** Reasons with a number in them: the GitHub token's days left, and a connector whose sign-in ended. */
const INTEGRATIONS_REASON = /^(?:github_token_expiring_[0-9]+d|mcp_connector_expired_[a-z_]+)$/;

/** Reasons that are about one session, and nothing closer. */
const SESSION_REASONS: ReadonlySet<string> = new Set(["session-background-cut", "fence"]);

const TRIGGER_SOURCE = /^trigger:[1-9][0-9]{0,15}$/;
const AGENT_PREFIX = "agent:";
const KERNEL_PREFIX = "kernel:";

/** The one toast a link that opens nothing shows. */
export const LINK_NOTHING_TITLE = "That notification link points to nothing Studio can open";

/** The route that opens approval `id` selected (`ApprovalsScreen`'s `#/approvals/<id>`). */
export function approvalHash(id: number): string {
  return `#/approvals/${id}`;
}

export type LinkTarget =
  /** Navigate the window to `hash`. */
  | { readonly kind: "open"; readonly hash: string }
  /** The window opens where it is; no toast. */
  | { readonly kind: "stay" }
  /** One toast, nothing else. */
  | { readonly kind: "nothing" };

const NOTHING: LinkTarget = Object.freeze({ kind: "nothing" });
const STAY: LinkTarget = Object.freeze({ kind: "stay" });

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const wholeId = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

/** Where the kernel's own `about` leads, or `undefined` when nothing of it still stands. */
function aboutHash(about: unknown): string | undefined {
  if (!isRecord(about)) return undefined;
  const { card, project, run, lane } = about;
  const cardId = isRecord(card) && wholeId(card.id) ? card.id : undefined;
  if (cardId !== undefined && (card as Record<string, unknown>).pending === true) return approvalHash(cardId);
  if (wholeId(project)) {
    if (!isRecord(run) || typeof run.id !== "string" || run.id === "") return workspaceLink(project, "runs");
    if (typeof lane === "string" && lane !== "") return laneLink(project, run.id, lane);
    return (run.parallel === true ? lanesLink : automateRunLink)(project, run.id);
  }
  return cardId === undefined ? undefined : approvalHash(cardId);
}

/** The approval id in a `kernel:approval` notification's title, or `undefined`. */
export function approvalIdFromTitle(title: string): number | undefined {
  const match = APPROVAL_TITLE.exec(title);
  const id = match === null ? Number.NaN : Number(match[1]);
  return Number.isSafeInteger(id) ? id : undefined;
}

/** Where `GET /notifications/:id`'s answer lands. `undefined` is a read that never reached the kernel. */
export function linkTarget(result: ApiResult<unknown> | undefined): LinkTarget {
  if (result === undefined || !result.ok) return NOTHING;
  if (!isRecord(result.body)) return NOTHING;
  const { notification, about, session } = result.body;
  if (!isRecord(notification)) return NOTHING;
  const { source, title } = notification;
  if (typeof source !== "string") return NOTHING;

  if (source === APPROVAL_SOURCE) {
    const id = typeof title === "string" ? approvalIdFromTitle(title) : undefined;
    return id === undefined ? NOTHING : { kind: "open", hash: approvalHash(id) };
  }
  if (source.startsWith(AGENT_PREFIX)) {
    const agent = source.slice(AGENT_PREFIX.length);
    return agent === "" ? NOTHING : { kind: "open", hash: threadHash(agent) };
  }
  if (TRIGGER_SOURCE.test(source)) return { kind: "open", hash: "#/chat" };
  const ended = GMAIL_ENDED.exec(source)?.[1];
  if (ended !== undefined) return { kind: "open", hash: gmailAccountHash(Number(ended)) };
  if (CALENDAR_ENDED.test(source)) return { kind: "open", hash: CALENDAR_HASH };
  const power = POWER_ALERT.exec(source);
  if (power !== null) {
    const [, page, workspace, run] = power;
    if (run === undefined) return { kind: "open", hash: "#/health" };
    return { kind: "open", hash: (page === "lanes" ? lanesLink : automateRunLink)(Number(workspace), run) };
  }
  if (source.startsWith(KERNEL_PREFIX) && source.length > KERNEL_PREFIX.length) {
    const reason = source.slice(KERNEL_PREFIX.length);
    const near = aboutHash(about) ?? (SESSION_REASONS.has(reason) && isRecord(session) && wholeId(session.id) ? `#/sessions/${session.id}` : undefined);
    const page = near ?? (Object.hasOwn(PAGES, reason) ? PAGES[reason] : INTEGRATIONS_REASON.test(reason) ? INTEGRATIONS_HASH : undefined);
    return page === undefined ? STAY : { kind: "open", hash: page };
  }
  return NOTHING;
}
