// The `gui` feature's `automations` part (D326): what the Automations page needs beside the playbook and trigger routes.
//
//   GET  /automations/starts   {sources}: what this kernel can start a playbook on, beside a time. The page says plainly
//                              which of its ideas can't work yet, and stops saying it once a kernel can.
//   POST /automations/drafts   {name, intent, cron, tz, model, token_limit} -> {playbook, created}: an idea the owner
//                              read on its card becomes an ordinary draft of Wright's, exactly as the card showed it.
//   GET  /automations/history[/:id]   what fired and what came of it (`./automation-history.ts`).
//
// The kernel holds no idea: the texts are the app's, and nothing exists here until the owner presses (invariant 1).
// A draft never runs. It is turned on as every playbook is: a dry run first, then the owner's approval of the enable
// (`../playbooks/enable.ts`), which this part neither does nor shortens. The values are the owner's (`by: "owner"`): they
// saw each one and pressed. A session can't use the write: agents draft with `kernel_playbook_create`.
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { syncMirror } from "../playbooks/drafts.js";
import { PlaybookError, WRIGHT, createPlaybook, linkedTriggerOf, listPlaybooks } from "../playbooks/store.js";
import type { PlaybookRow } from "../playbooks/store.js";
import { POLL_SOURCES } from "../triggers/index.js";
import type { Store } from "../store/store.js";
import { automationHistoryRoutes } from "./automation-history.js";
import type { GuiPart } from "./types.js";

const FIELDS = ["name", "intent", "cron", "tz", "model", "token_limit"] as const;

interface DraftBody {
  readonly name: string;
  readonly intent: string;
  readonly cron: string;
  readonly tz: string;
  readonly model: string;
  readonly token_limit: number;
}

const refused = (message: string): ContributedRouteResponse => ({ status: 400, body: { error: "invalid_body", message } });

/** The body as a draft, or why it is not one. What each value may be is the store's to check. */
function draftOf(raw: unknown): DraftBody | string {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return "send {name, intent, cron, tz, model, token_limit}";
  const body = raw as Readonly<Record<string, unknown>>;
  const unknown = Object.keys(body).find((k) => !(FIELDS as readonly string[]).includes(k));
  if (unknown !== undefined) return "the body has a field this route does not know";
  for (const field of FIELDS) {
    if (typeof body[field] !== (field === "token_limit" ? "number" : "string")) return `${field} must be a ${field === "token_limit" ? "number" : "string"}`;
  }
  return body as unknown as DraftBody;
}

/** A draft of Wright's that already says exactly this: a press whose answer was lost, sent again, makes no second one. */
function sameDraft(store: Store, body: DraftBody): PlaybookRow | undefined {
  return listPlaybooks(store, { all: true }).find((p) => {
    if (p.status !== "draft" || p.owning_agent !== WRIGHT || p.name !== body.name || p.intent !== body.intent || p.model !== body.model || p.token_limit_per_day !== body.token_limit) return false;
    const spec = linkedTriggerOf(store, p)?.spec as { readonly cron?: unknown; readonly tz?: unknown } | undefined;
    return spec?.cron === body.cron && spec.tz === body.tz;
  });
}

function starts(): Promise<ContributedRouteResponse> {
  return Promise.resolve({ status: 200, body: { sources: [...POLL_SOURCES] } });
}

function draft(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  if (req.caller?.client === "session") {
    return Promise.resolve({ status: 403, body: { error: "session_refused", message: "switching on an idea is the owner's: a session drafts a playbook with its own tool" } });
  }
  const body = draftOf(req.body);
  if (typeof body === "string") return Promise.resolve(refused(body));
  const { store } = req;
  try {
    const answer = store.transaction(() => {
      const there = sameDraft(store, body);
      if (there !== undefined) return { playbook: there, created: false };
      const made = createPlaybook(
        store,
        {
          agent: WRIGHT,
          name: body.name,
          intent: body.intent,
          trigger: { kind: "cron", spec: body.cron, tz: body.tz },
          // One run for each of its times, also when the kernel comes back late.
          dedupe_key: ["playbook.id", "trigger.scheduled_at"],
          model: body.model,
          token_limit: body.token_limit,
          mode: "draft",
          by: "owner",
        },
        req.now(),
      );
      return { playbook: made.playbook, created: true };
    });
    // The mirror is a copy of the row: a failed write leaves the draft as stored, and the next change or start writes it.
    syncMirror(store, answer.playbook.id);
    return Promise.resolve({ status: answer.created ? 201 : 200, body: answer });
  } catch (err) {
    if (err instanceof PlaybookError) return Promise.resolve({ status: 400, body: { error: err.code, message: err.message } });
    throw err;
  }
}

export const automationRoutes: readonly ContributedRoute[] = Object.freeze([
  { method: "GET", path: "/automations/starts", handler: starts },
  { method: "POST", path: "/automations/drafts", handler: draft },
  ...automationHistoryRoutes,
]);

export const automationsPart: GuiPart = Object.freeze({
  name: "automations",
  tools: Object.freeze([]),
  routes: automationRoutes,
  subcommands: Object.freeze([]),
  handlers: Object.freeze({}),
});
