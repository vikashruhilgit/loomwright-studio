// "Which model should read the pages?" (D230, D319): the card for a browser task whose model the owner picks first.
//
//   askModel       files the card. Nothing starts, and waiting costs nothing
//   POST /browser/model-questions/:id/answer  {model}   the owner's pick, in Studio's window: the task starts with it
//   closeModelQuestions   at a kernel start: a question from before is closed, nothing starts, and the agent is told
//
// - It is a question about the model and nothing else. The sites, the limits and the permission are read again from the
//   owner's Edit form when the task starts (`./start.ts`), as for every task.
// - The card is answered in the same transaction in which the task's session is recorded. So a task that can't start now
//   (another one runs, everything is stopped) leaves the card waiting, and no answer is ever left without its task.
// - Only a model the card offered counts. "Don't start" is the card's ordinary no; that message to the agent is
//   `decisionText`'s (`../approvals/store.ts`).
import { BROWSER_MODEL_CARD_SOURCE, OWNER, decideApproval, getApproval, requestApproval } from "../approvals/store.js";
import type { ApprovalRow } from "../approvals/store.js";
import type { ModelRow } from "../detect/models.js";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import { enqueueEvent } from "../loop/queue.js";
import type { Store } from "../store/store.js";
import { stopLooking } from "./looking.js";
import { modelNameOf } from "./model-choice.js";
import { startBrowserTask } from "./start.js";

/** One model the owner can pick. */
export interface OfferedModel {
  readonly model: string;
  readonly name: string;
  /** The weakest against a page that hides instructions: the card says so. */
  readonly haiku: boolean;
  /** Why it is on the card: the agent's wish, the owner's saved choice, the one the agent itself runs on, or in the list. */
  readonly as: "suggested" | "saved" | "member" | "listed";
}

/** The card's payload. */
export interface ModelQuestionCard {
  readonly source: typeof BROWSER_MODEL_CARD_SOURCE;
  readonly agent: string;
  readonly task: string;
  readonly asked_session: number;
  readonly asked_message: number;
  /** `each_time`: the owner is asked for every task. `other`: they saved a model, and the agent wants another one. */
  readonly why: "each_time" | "other";
  readonly models: readonly OfferedModel[];
}

const MOST = 12;

/** What the owner can pick, best guess first, one line for each model. */
export function offeredModels(rows: readonly ModelRow[], { suggested, saved, running }: { readonly suggested: string | null; readonly saved: string | null; readonly running: string }): OfferedModel[] {
  const all: readonly (readonly [string | null, OfferedModel["as"]])[] =
    saved === null ? [[suggested, "suggested"], [running, "member"], ...rows.map((r) => [r.value, "listed"] as const)] : [[suggested, "suggested"], [saved, "saved"]];
  const out = new Map<string, OfferedModel>();
  for (const [model, as] of all) {
    // `default` is whatever the service makes of it, so the card couldn't say what it is.
    if (model === null || (as === "listed" && modelNameOf(rows, model) === undefined)) continue;
    const name = modelNameOf(rows, model) ?? model;
    if (!out.has(name)) out.set(name, { model, name, haiku: /^haiku\b/i.test(name), as });
  }
  return [...out.values()].slice(0, MOST);
}

const cardOf = (row: Pick<ApprovalRow, "payload_json">): ModelQuestionCard => JSON.parse(row.payload_json) as ModelQuestionCard;

const FIND = `SELECT id FROM approvals WHERE requesting_session IS NULL AND json_valid(payload_json) AND json_extract(payload_json, '$.source') = '${BROWSER_MODEL_CARD_SOURCE}'`;

/** The card the owner's message `message` already led to, answered or not. */
export const askedFor = (store: Store, message: number): number | undefined => store.prepare<[number], number>(`${FIND} AND json_extract(payload_json, '$.asked_message') = ? LIMIT 1`).pluck().get(message);

export interface ModelAsk {
  readonly agent: string;
  readonly task: string;
  readonly session: number;
  readonly message: number;
  readonly suggested: string | null;
  readonly saved: string | null;
  readonly running: string;
  readonly rows: readonly ModelRow[];
}

/** Files the card and answers its number. */
export function askModel(store: Store, ask: ModelAsk, now: Date): number {
  const models = offeredModels(ask.rows, ask);
  const card: ModelQuestionCard = { source: BROWSER_MODEL_CARD_SOURCE, agent: ask.agent, task: ask.task, asked_session: ask.session, asked_message: ask.message, why: ask.saved === null ? "each_time" : "other", models };
  const action = card.why === "each_time" ? "Which model should read the pages?" : `Use ${models[0]?.name ?? "another model"} for this browser task?`;
  return requestApproval(store, { agent: ask.agent, sessionId: null, action: action.slice(0, 200), payload: card, source: "tool", display: `The browser task: ${ask.task}\nNothing has been opened yet, and waiting costs nothing.` }, now).id;
}

/** Closes every question a stopped kernel left open. Nothing starts by itself, and each agent is told why. */
export function closeModelQuestions(store: Store, now: Date): void {
  const at = now.toISOString();
  store.transaction(() => {
    for (const id of store.prepare<[], number>(`${FIND} AND status = 'pending' ORDER BY id`).pluck().all()) {
      const row = getApproval(store, id) as ApprovalRow;
      store.prepare("UPDATE approvals SET status = 'denied', decision = 'deny', decided_by = 'kernel', decided_at = ? WHERE id = ? AND status = 'pending'").run(at, id);
      appendEvent(store, "approval_decided", NO_REF, { id, decision: "deny", by: "kernel", action: row.action, withdrawn_question: "studio_restarted" }, at);
      const { agent, task } = cardOf(row);
      enqueueEvent(store, { kind: "message", payload: { agent, approval_id: id, text: `Studio restarted before the owner picked a model, so the browser task did not start and nothing was opened. The task was: ${task}\nIt won't start by itself. If the owner still wants it, they can ask again.` }, sourceRef: `approval:${id}` }, now);
    }
  });
}

/** Cards being answered now: a second press waits for the first. */
const answering = new WeakMap<Store, Set<number>>();

const refuse = (status: number, error: string, message: string): ContributedRouteResponse => ({ status, body: { error, message } });

async function answer(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const { store, sessions, now } = req;
  if (req.caller?.client !== "app") return refuse(403, "owner_only", "Only the owner picks the model, in Studio's window.");
  const raw = req.params.id ?? "";
  const row = /^[1-9]\d{0,14}$/.test(raw) ? getApproval(store, Number(raw)) : undefined;
  const card = row === undefined || row.requesting_session !== null ? undefined : (cardOf(row) as Partial<ModelQuestionCard> | null);
  if (row === undefined || card?.source !== BROWSER_MODEL_CARD_SOURCE) return refuse(404, "no_such_question", "There is no such question.");
  const body = req.body as { model?: unknown } | null | undefined;
  const { agent, task, models, asked_message: asked } = card as ModelQuestionCard;
  const picked = typeof body === "object" && body !== null && Object.keys(body).length === 1 ? models.find((m) => m.model === body.model) : undefined;
  if (picked === undefined) return refuse(400, "bad_model", "model must be one of the models on the card");
  if (row.status !== "pending") return refuse(409, "not_waiting", "This question was already answered.");
  if (sessions === undefined) return refuse(503, "not_available", "This kernel starts no sessions.");
  const busy = answering.get(store) ?? new Set<number>();
  answering.set(store, busy);
  if (busy.has(row.id)) return refuse(409, "starting", "It is starting already.");
  busy.add(row.id);
  try {
    let closed = false;
    const askedIn = (): number | null => {
      // Answered elsewhere while the session started: the no holds, and that answer has told the agent.
      closed = getApproval(store, row.id)?.status !== "pending";
      if (closed) return null;
      decideApproval(store, { id: row.id, decision: "once", by: OWNER, client: "app", modelPicked: picked.name }, now());
      return asked;
    };
    const started = await startBrowserTask({ store, sessions, now }, { agent, session: "owner", task, picked: picked.model, models: [], askedIn });
    if (!started.ok) return refuse(409, started.error, `${started.message} The question is still open.`);
    if (closed) {
      await stopLooking(store);
      return refuse(409, "not_waiting", "This question was already answered, so the task was stopped before it opened anything.");
    }
    return { status: 202, body: { task: started.id } };
  } finally {
    busy.delete(row.id);
  }
}

export const modelQuestionRoutes: readonly ContributedRoute[] = Object.freeze([{ method: "POST", path: "/browser/model-questions/:id/answer", handler: answer }] satisfies ContributedRoute[]);
