// "Ask Wright about this page" (D296): the owner sends the address of a page of theirs, with a question, by a press.
//
//   POST /browser/ask-wright  {question, address, cut?}
//
// - The question is the owner's, the address is the site's. They stay apart to the end: the address reaches no session as the
//   owner's words. Never a `POST /ask`, whose text counts as typed by the owner for a session that may hold their mail.
// - The session that looks holds the six looking tools and nothing else (`./looking.ts`), under all that the owner saved for
//   Wright. It opens the address in Wright's own page, signed out.
// - The address comes without what follows `?` or `#`, because that can hold secrets. One that has either is refused, not cut:
//   what goes must be what the owner was shown. `cut` says that the window left such a part out. On many sites that part is
//   the page, so the owner and both sessions are told that it may be another one.
// - Only the window may ask. A session or the command line has no page of the owner's to press beside. That rests on the
//   caller's label, as everywhere in Studio, which is not a credential (`ContributedRouteRequest.caller`).
// - The question stands in a new chat with Wright, written in the moment the session has started. The report comes back there
//   as every browser task's does. A refusal writes nothing and says why.
import { pageSentDetail, ensureBrainMessage, updateBrainMessage } from "../brain/messages.js";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { enqueueEvent } from "../loop/queue.js";
import { TASK_MAX } from "./looking.js";
import { startBrowserTask } from "./start.js";

const AGENT = "wright";
/** The step record keeps as much of an address (`note`, `./looking.ts`). */
export const ADDRESS_MAX = 1_000;

/** Whether `raw` may go: a web address as Chromium writes it, with no name, password, query or fragment. */
export function maySend(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length > ADDRESS_MAX || /[?#]/.test(raw)) return false;
  const url = URL.parse(raw);
  return url !== null && /^https?:$/.test(url.protocol) && url.username === "" && url.password === "" && url.href === raw;
}

async function askWright(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  if (req.caller?.client !== "app") return { status: 403, body: { error: "owner_only", message: "Only the owner sends a page to Wright, in Studio's window." } };
  const body = (typeof req.body === "object" && req.body !== null ? req.body : {}) as { readonly question?: unknown; readonly address?: unknown; readonly cut?: unknown };
  const { address } = body;
  const question = typeof body.question === "string" ? body.question.replace(/\s+/g, " ").trim() : "";
  if (question === "" || question.length > TASK_MAX) return { status: 400, body: { error: "bad_question", message: `question must be 1 to ${TASK_MAX} characters` } };
  if (!maySend(address)) return { status: 400, body: { error: "bad_address", message: `address must be a web address of at most ${ADDRESS_MAX} characters without a query, a fragment, a name or a password` } };
  if (body.cut !== undefined && typeof body.cut !== "boolean") return { status: 400, body: { error: "bad_address", message: "cut must be true or false" } };
  const page = { address, cut: body.cut === true };
  const { store, sessions, now } = req;
  if (sessions === undefined) return { status: 503, body: { error: "not_available", message: "This kernel starts no sessions." } };

  let message: number | undefined;
  const askedIn = (): number => {
    const at = now();
    const queued = enqueueEvent(store, { kind: "message", payload: { agent: AGENT, text: question } }, at);
    const row = ensureBrainMessage(store, { queueId: queued.id, agent: AGENT, source: "ask", text: question }, at);
    // Answered by the task's report, so the queue starts no session for it. The address isn't in `text`: whatever reads a
    // message takes that for the owner's words.
    updateBrainMessage(store, row.id, ["queued"], { status: "replied", detail: pageSentDetail(page) }, at);
    return (message = row.id);
  };
  const models = req.auth?.inUse == null ? [] : (req.detector?.modelsOf?.(req.auth.inUse) ?? []);
  const answer = await startBrowserTask({ store, sessions, now }, { agent: AGENT, session: "owner", task: question, page, models, askedIn });
  if (!answer.ok) return { status: 409, body: { error: answer.error, message: answer.message } };
  return { status: 202, body: { task: answer.id, message } };
}

export const askWrightRoutes: readonly ContributedRoute[] = Object.freeze([{ method: "POST", path: "/browser/ask-wright", handler: askWright }]);
