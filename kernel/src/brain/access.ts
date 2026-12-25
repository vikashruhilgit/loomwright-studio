// What the owner lets Wright do beyond its tool list, asked for once (D217, carrying D216's "new access is asked for
// once"):
//
//   tool  kernel_access_request(access, idempotency_key)   (always held; kernel-applied)
//   GET   /wright/access                                   each access: given or not, and whether a card waits
//   PUT   /wright/access  {access, given}                  the owner's switch in Settings (refused to a session)
//
// `live_work` opens `kernel_live_work` (`../loomwright/live-work.ts`), a read of what is running now. `open_screens`
// opens `kernel_open_screen` (`./open-screen.ts`, D219), which moves the owner's window and does nothing else. Each is
// asked for, given and taken back by itself. A tool an access opens is never in the proposed tool list, so no silent
// upgrade can ever add it: a grant is a row of `wright_access` that only the owner's own decision writes, and both places
// that honour it read that row.
//
// - Every call of the request is held for the owner by the kernel's rail (the full name is in `ALWAYS_HELD_TOOLS` and
//   `KERNEL_APPLIED_ACTIONS`), so no "always" covers one and Wright can never give itself anything (invariant 3).
// - Asked once: `beforeHold` refuses when the access is given, when a card for it already waits, when the owner said
//   "Not now" and when they took it back. From then on only the owner turns it on, in Settings.
// - `applyOnApproval` writes the row and one `wright_access_given` event inside the decision's transaction.
// - `wrightAccessTools` names the tools the given accesses open. The message handler adds them to Wright's own chat
//   sessions, in memory only. The tool's own handler reads the row again on each call, so taking it back stops a
//   session that is already open.
//
// The `studio` CLI loads this module through `./index.ts`, so it imports only zod, the feature seam, the approvals
// modules that import types alone, and `../loop/internal.js`.
import { z } from "zod";
import { withdrawSubject } from "../approvals/replace.js";
import type { AppliedApproval, ApprovalApplyOutcome } from "../approvals/store.js";
import { IDEMPOTENCY_KEY_USED, IDEMPOTENCY_KEY_USED_BY_AGENT_MESSAGE, idempotencyKeyUsedByAgent } from "../approvals/used-key.js";
import { defineTool } from "../features/contribution.js";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse, ContributedToolContext } from "../features/contribution.js";
import { appendEvent } from "../loop/internal.js";
import type { HeldToolVerdict } from "../sessions/types.js";
import type { Store } from "../store/store.js";

/** The lead agent: the only one an access is for. */
const WRIGHT_ID = "wright";

export const ACCESS_REQUEST_TOOL_NAME = "kernel_access_request";
/** The request's full SDK name: what the gate holds, and what a rail payload's `tool` holds. */
export const ACCESS_REQUEST_FULL_NAME = `mcp__kernel__${ACCESS_REQUEST_TOOL_NAME}`;

/** `live_work`'s tool, by its full SDK name. */
export const LIVE_WORK_FULL_NAME = "mcp__kernel__kernel_live_work";

/** `open_screens`'s tool, by its full SDK name. */
export const OPEN_SCREEN_FULL_NAME = "mcp__kernel__kernel_open_screen";

/** Every access the owner can give, closed in code (the column has no SQL CHECK). */
export const WRIGHT_ACCESS = Object.freeze(["live_work", "open_screens"] as const);
export type WrightAccess = (typeof WRIGHT_ACCESS)[number];

/** What one access opens, and the words the owner decides it by. */
interface AccessWords {
  readonly tools: readonly string[];
  readonly title: string;
  readonly could: string;
  readonly couldNot: string;
  /** What it does, for Wright, once given. */
  readonly limit: string;
}

const WORDS: Readonly<Record<WrightAccess, AccessWords>> = Object.freeze({
  live_work: Object.freeze({
    tools: Object.freeze([LIVE_WORK_FULL_NAME]),
    title: "Let Wright see live work",
    could: "look at what is running in your projects now: the runs, their lanes, the cards waiting on you and the pull requests Studio follows.",
    couldNot: "start or stop work, answer a card, approve, send, merge, delete or spend.",
    limit: "It only reads.",
  }),
  open_screens: Object.freeze({
    tools: Object.freeze([OPEN_SCREEN_FULL_NAME]),
    title: "Let Wright open screens",
    could: "open any screen in this window when you ask.",
    couldNot: "press a button, approve, send, delete or spend.",
    limit: "It only moves the window. If the owner's last message asked to see something, open it now.",
  }),
});

/** The last line of every access card. */
const TAKE_BACK = "You can take this back in Settings, under Kernel. It works the same for typing and talking.";

/** What the owner is shown. Kernel words only: nothing Wright wrote is in it. */
export function accessDisplay(access: WrightAccess): string {
  const w = WORDS[access];
  return [w.title, `Wright could: ${w.could}`, `Wright still couldn't: ${w.couldNot}`, TAKE_BACK].join("\n");
}

/** Whether `value` is an access of the closed set. */
export function isWrightAccess(value: unknown): value is WrightAccess {
  return (WRIGHT_ACCESS as readonly unknown[]).includes(value);
}

/** One access as it stands. */
export interface WrightAccessState {
  readonly access: WrightAccess;
  readonly given: boolean;
  /** When the owner last gave it or took it back; null when they never did. */
  readonly changed_at: string | null;
  /** The card that asks for it now, or null. */
  readonly waiting_approval: number | null;
  /** The owner said "Not now" or took it back: Wright does not ask again. */
  readonly refused: boolean;
}

/** Access `access` now. Read only. */
export function accessState(store: Store, access: WrightAccess): WrightAccessState {
  const row = store.prepare<[string], { given: number; changed_at: string }>("SELECT given, changed_at FROM wright_access WHERE access = ?").get(access);
  const card = (where: string): number | undefined =>
    store
      .prepare<[string, string], number>(
        `SELECT id FROM approvals WHERE requesting_agent = '${WRIGHT_ID}' AND json_extract(payload_json, '$.tool') = ? AND json_extract(payload_json, '$.input.access') = ? AND ${where} ORDER BY id DESC LIMIT 1`,
      )
      .pluck()
      .get(ACCESS_REQUEST_FULL_NAME, access);
  const given = row?.given === 1;
  return {
    access,
    given,
    changed_at: row?.changed_at ?? null,
    waiting_approval: card("status = 'pending'") ?? null,
    // A card the kernel withdrew was never the owner's no.
    refused: !given && (row !== undefined || card("status = 'denied' AND decided_by <> 'kernel'") !== undefined),
  };
}

/** Whether the owner has given Wright `access`. */
export function hasWrightAccess(store: Store, access: WrightAccess): boolean {
  return store.prepare<[string], number>("SELECT given FROM wright_access WHERE access = ?").pluck().get(access) === 1;
}

/** Why `access` is not Wright's to use now, and what to do about it, for a tool's own refusal. */
export function accessNotGiven(store: Store, access: WrightAccess): string {
  const now = accessState(store, access);
  const next =
    now.waiting_approval !== null
      ? `approval ${now.waiting_approval} already asks the owner for it`
      : now.refused
        ? "they said not now or took it back: they can turn it on in Settings, under Kernel, and you don't ask again"
        : "ask them once with kernel_access_request";
  return `the owner has not given you ${access} (${next})`;
}

/** The full names of the tools the given accesses open: what joins Wright's own chat sessions. */
export function wrightAccessTools(store: Store): readonly string[] {
  return WRIGHT_ACCESS.filter((a) => hasWrightAccess(store, a)).flatMap((a) => WORDS[a].tools);
}

/**
 * The owner's decision on `access`: the row and one event, in one transaction. Nothing is written when it already
 * stands that way. A card that still asks for an access the owner gives in Settings is withdrawn: it asks nothing now.
 */
export function setWrightAccess(store: Store, access: WrightAccess, given: boolean, at: string, from: { readonly approvalId: number | null; readonly sessionId: number | null }): boolean {
  return store.transaction(() => {
    if (from.approvalId === null && given) withdrawSubject(store, subjectOf(access), at);
    if (hasWrightAccess(store, access) === given) return false;
    store
      .prepare(
        "INSERT INTO wright_access (access, given, changed_at, approval_id) VALUES (?, ?, ?, ?) ON CONFLICT (access) DO UPDATE SET given = excluded.given, changed_at = excluded.changed_at, approval_id = excluded.approval_id",
      )
      .run(access, given ? 1 : 0, at, from.approvalId);
    const ref = { sessionId: from.sessionId, taskId: null };
    const payload = { access, by: "owner", approval_id: from.approvalId };
    if (given) appendEvent(store, "wright_access_given", ref, payload, at);
    else appendEvent(store, "wright_access_taken_back", ref, payload, at);
    return true;
  });
}

const subjectOf = (access: WrightAccess): string => `access:${access}`;

// ---- The request ---------------------------------------------------------------------------

type RequestArgs = { readonly access: WrightAccess; readonly idempotency_key: string };

/** Why a request held nothing: the only list of them. */
export const ACCESS_REQUEST_REFUSALS = Object.freeze(["not_lead", "already_given", "already_waiting", "owner_said_no", IDEMPOTENCY_KEY_USED] as const);

function requestBeforeHold(a: RequestArgs, ctx: ContributedToolContext): HeldToolVerdict {
  const no = (token: (typeof ACCESS_REQUEST_REFUSALS)[number], message: string): HeldToolVerdict => ({ refuse: `${ACCESS_REQUEST_TOOL_NAME}: ${token}: ${message} (nothing was held for the owner)` });
  if ((ctx.sessions.getSession(ctx.sessionId)?.agent ?? null) !== WRIGHT_ID) return no("not_lead", "only Wright, the lead, asks for this");
  const now = accessState(ctx.store, a.access);
  if (now.given) return no("already_given", "the owner already gave it; if this session does not list the tool yet, your next message's session will");
  if (now.waiting_approval !== null) return no("already_waiting", `approval ${now.waiting_approval} already asks the owner for it`);
  if (now.refused) return no("owner_said_no", "the owner said not now or took it back, so it is not asked again; they can turn it on in Settings, under Kernel");
  if (idempotencyKeyUsedByAgent(ctx.store, WRIGHT_ID, ACCESS_REQUEST_FULL_NAME, a.idempotency_key)) return no(IDEMPOTENCY_KEY_USED, IDEMPOTENCY_KEY_USED_BY_AGENT_MESSAGE);
  return { display: accessDisplay(a.access), subject: subjectOf(a.access) };
}

function requestOnApproval(a: RequestArgs, ctx: { readonly store: Store; readonly now: () => Date; readonly approval: AppliedApproval }): ApprovalApplyOutcome {
  if (ctx.approval.agent !== WRIGHT_ID) return { refused: "not_lead", text: "The kernel gave nothing: only Wright, the lead, can hold this access." };
  setWrightAccess(ctx.store, a.access, true, ctx.now().toISOString(), { approvalId: ctx.approval.id, sessionId: ctx.approval.sessionId });
  return { applied: `The owner gave you ${a.access} on approval ${ctx.approval.id}: ${WORDS[a.access].tools.map((t) => t.replace(/^mcp__kernel__/, "")).join(", ")} is in your tools from now on. ${WORDS[a.access].limit} The owner can take it back in Settings.` };
}

export const accessRequestTool = defineTool({
  name: ACCESS_REQUEST_TOOL_NAME,
  // `general`, as the memory and skill proposals: never displayed by a charter that grants `ask_for_approval`.
  job: "general",
  description:
    // The first sentence is the catalogue's purpose line (`purposeOf`): keep it short.
    "Ask the owner once to see live work or open screens. " +
    "Wright only. access live_work opens kernel_live_work: what is running in the owner's projects now (runs, lanes, waiting cards, pull requests), read only. " +
    "access open_screens opens kernel_open_screen: it moves the owner's window to a screen they ask to see, and presses nothing. " +
    "Call it when the owner asks for one of these and its tool is not in your tools. Each is its own card. The kernel shows the owner fixed words saying what you could and couldn't do; end your turn. " +
    `If they say not now, you are not asked to repeat it and it is refused: they can turn it on in Settings. Refused (nothing held) with one of: ${ACCESS_REQUEST_REFUSALS.join(", ")}.`,
  shape: {
    access: z.enum(WRIGHT_ACCESS),
    idempotency_key: z.string().min(1).max(200),
  },
  beforeHold: requestBeforeHold,
  applyOnApproval: requestOnApproval,
  // Reached only when a composition with no applier let an approved retry through: nothing is given (fail closed).
  handler: () => {
    throw new Error(`${ACCESS_REQUEST_TOOL_NAME} is applied by the kernel when the owner approves it; this call did nothing`);
  },
});

// ---- The owner's switch ----------------------------------------------------------------------

/** Whether `method path` writes the switch: refused to a kernel-started session by the API server, so Wright never gives itself an access. */
export function isWrightAccessWrite(method: string | undefined, path: string): boolean {
  return method !== undefined && method !== "GET" && method !== "HEAD" && path === "/wright/access";
}

const listed = (store: Store): ContributedRouteResponse => ({ status: 200, body: { access: WRIGHT_ACCESS.map((a) => accessState(store, a)) } });

function putAccess(req: ContributedRouteRequest): ContributedRouteResponse {
  const body = req.body as { access?: unknown; given?: unknown } | null | undefined;
  if (typeof body !== "object" || body === null || !isWrightAccess(body.access) || typeof body.given !== "boolean" || Object.keys(body).length !== 2) {
    return { status: 400, body: { error: "invalid_body", message: `the body is exactly {access: ${WRIGHT_ACCESS.map((a) => JSON.stringify(a)).join(" | ")}, given: true | false}` } };
  }
  setWrightAccess(req.store, body.access, body.given, req.now().toISOString(), { approvalId: null, sessionId: null });
  return listed(req.store);
}

export const wrightAccessRoutes: readonly ContributedRoute[] = Object.freeze([
  { method: "GET", path: "/wright/access", handler: async (req) => listed(req.store) },
  { method: "PUT", path: "/wright/access", handler: async (req) => putAccess(req) },
] satisfies ContributedRoute[]);
