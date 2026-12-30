// The console's setup review part (D225): what Loomwright says changed in the setup and instruction files, and (D304) the
// owner's three presses on the card about it (`../loomwright/setup-card.ts`).
//
//   GET  /loomwright/setup-review         this Mac and every saved project: the last review's state, counts, reasons and
//                                         fingerprint, or null when not read since the kernel started. Reads nothing.
//                                         A kernel-started session gets {waits} alone.
//   POST /loomwright/setup-review/read    read them all now, in the background: 202 {started, ...the view}
//   POST /loomwright/setup-review/lines   body {workspace_id: number | null} (null: this Mac): read one afresh and answer
//                                         its changes with their lines. Takes as long as the read. The app only.
//
//   POST /loomwright/setup-cards/:id/open     no body: read what card :id is about afresh; answers {review, lines, card}
//   POST /loomwright/setup-cards/:id/approve  body {review_id}: the owner's Approve of the lines last answered for that
//                                             card. {outcome, why?, card}. Takes as long as Loomwright takes to check it.
//   POST /loomwright/setup-cards/:id/later    no body: Not now. The card stays.
//
// The three on a card are the app's alone, as the lines are. Every POST is refused to a kernel-started session (`isSetupReviewAsk`, `403 session_refused`), before the body is read
// by the API server and again here. The `studio` CLI loads this part, so it imports only CLI-safe leaves.
import type { ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { setupChangeWaits, setupReviewsOf } from "../loomwright/setup-review.js";
import type { SetupReviews, SetupTarget } from "../loomwright/setup-review.js";
import { approvalView, getApproval } from "../approvals/store.js";
import { approveSetupCard, leaveSetupCard, openSetupCard } from "../loomwright/setup-card.js";
import type { SetupCardError } from "../loomwright/setup-card.js";
import type { ConsolePart } from "./types.js";
import { words } from "../host/words.js";

const UNAVAILABLE: ContributedRouteResponse = { status: 503, body: { error: "cockpit_unavailable", message: "The setup review needs the running kernel." } };

/** Whether `method path` asks for a read of the setup or its lines, or presses a setup card: refused to a marked session by the API server. */
export function isSetupReviewAsk(method: string | undefined, path: string): boolean {
  return method === "POST" && (path === "/loomwright/setup-review/read" || path === "/loomwright/setup-review/lines" || path.startsWith("/loomwright/setup-cards/"));
}

const refused = (message: string): ContributedRouteResponse => ({ status: 403, body: { error: "session_refused", message } });

function viewOf(reviews: SetupReviews): Record<string, unknown> {
  const row = (t: SetupTarget): Record<string, unknown> => {
    const review = reviews.kept(t);
    if (review === undefined) return { ...t, review: null };
    // The names can run to thousands, so the list gives counts; the names come with the lines.
    const { changes: _names, ...summary } = review;
    return { ...t, review: summary };
  };
  return { reading: reviews.reading, targets: reviews.targets().map(row) };
}

async function getReview(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const reviews = setupReviewsOf(req.store);
  if (reviews === undefined) return UNAVAILABLE;
  if (req.caller?.client === "session") return { status: 200, body: { waits: setupChangeWaits(reviews.targets().map((t) => reviews.kept(t))) } };
  return { status: 200, body: viewOf(reviews) };
}

async function readNow(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  if (req.caller?.client === "session") return refused("Reading the setup is the owner's: a session can only learn that a setup change waits.");
  const reviews = setupReviewsOf(req.store);
  if (reviews === undefined) return UNAVAILABLE;
  const { started } = reviews.readAll();
  return { status: 202, body: { started, ...viewOf(reviews) } };
}

async function readLines(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  // Only the app: the lines are the owner's to read on screen, and an unnamed caller is refused too.
  if (req.caller?.client !== "app") return refused("The changed lines are shown in the Studio app only: a session never gets them.");
  const reviews = setupReviewsOf(req.store);
  if (reviews === undefined) return UNAVAILABLE;
  const body = req.body as Record<string, unknown> | null | undefined;
  const id = typeof body === "object" && body !== null && Object.keys(body).length === 1 ? body.workspace_id : undefined;
  if (id !== null && !Number.isSafeInteger(id)) return { status: 400, body: { error: "invalid_body", message: `the body is {workspace_id}: a saved project's id, or null for this ${words().computer}` } };
  const target = reviews.targets().find((t) => t.workspace_id === id);
  if (target === undefined) return { status: 404, body: { error: "workspace_unknown", message: "That project isn't saved in Studio." } };
  const read = await reviews.readLines(target);
  return { status: 200, body: { ...target, review: read.review, lines: read.lines } };
}

const CARD_WORDS: Readonly<Record<SetupCardError, readonly [status: number, message: string]>> = Object.freeze({
  no_such_card: [404, "That card isn't here any more."],
  not_waiting: [409, "This card is already settled. Nothing was approved by this press."],
  no_folder: [409, "Studio can't find the project's folder, so nothing can be read or approved."],
  busy: [409, "Your approval is already being recorded."],
  not_shown: [409, "Something changed since this was read, so nothing was approved. Look at the changes again."],
});

type CardPress = (deps: { readonly store: ContributedRouteRequest["store"]; readonly now: () => Date }, id: number, body: Record<string, unknown>) => Promise<Record<string, unknown> & { readonly ok: boolean; readonly error?: SetupCardError }>;

/** One of the owner's presses on a setup card. `keys`: the body's exact keys. */
function cardRoute(keys: readonly string[], press: CardPress): (req: ContributedRouteRequest) => Promise<ContributedRouteResponse> {
  return async (req) => {
    if (req.caller?.client !== "app") return refused("Only the owner's press in the Studio app answers a setup change.");
    const id = /^[1-9]\d{0,15}$/.test(req.params.id ?? "") ? Number(req.params.id) : undefined;
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (id === undefined || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== keys.length || !keys.every((k) => typeof body[k] === "string")) {
      return { status: 400, body: { error: "invalid_body", message: keys.length === 0 ? "this takes no body" : `the body is {${keys.join(", ")}}` } };
    }
    const { ok, error, ...answer } = await press({ store: req.store, now: req.now }, id, body);
    if (!ok) {
      const [status, message] = CARD_WORDS[error as SetupCardError];
      return { status, body: { error, message } };
    }
    const row = req.store.isOpen ? getApproval(req.store, id) : undefined;
    return { status: 200, body: { ...answer, card: row === undefined ? null : approvalView(req.store, row) } };
  };
}

export const setupReviewPart: ConsolePart = Object.freeze({
  name: "setup-review",
  tools: Object.freeze([]),
  routes: Object.freeze([
    { method: "GET", path: "/loomwright/setup-review", handler: getReview },
    { method: "POST", path: "/loomwright/setup-review/read", handler: readNow },
    { method: "POST", path: "/loomwright/setup-review/lines", handler: readLines },
    { method: "POST", path: "/loomwright/setup-cards/:id/open", handler: cardRoute([], openSetupCard) },
    { method: "POST", path: "/loomwright/setup-cards/:id/approve", handler: cardRoute(["review_id"], (deps, id, body) => approveSetupCard(deps, id, body.review_id as string)) },
    { method: "POST", path: "/loomwright/setup-cards/:id/later", handler: cardRoute([], async (deps, id) => leaveSetupCard(deps, id)) },
  ] as const),
  handlers: Object.freeze({}),
});
