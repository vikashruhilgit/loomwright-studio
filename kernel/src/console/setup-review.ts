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
//   GET  /loomwright/approved-setup           D317: whether anything is approved, what waits for a first yes, each saved
//                                             project's standing, the press under way and the past approvals. Reads no setup.
//   POST /loomwright/approved-setup/open      body {workspace_id: number | null}: read one place, this Mac (null) first
//   POST /loomwright/approved-setup/approve   body {places: [{workspace_id, review_id}]}: the owner's one press. 202 with the
//                                             view: it goes on in the kernel, and the view says how each place ended
//
//   POST /loomwright/approved-setup/turn-off  D334, no body: the owner's Turn off, for every project. {outcome, why, file, view}.
//                                             Takes as long as Loomwright takes, after a read that is running
//
// The three on a card and all four of the approved setup are the app's alone, as the lines are. Every POST is refused to a kernel-started session (`isSetupReviewAsk`, `403 session_refused`), before the body is read
// by the API server and again here. The `studio` CLI loads this part, so it imports only CLI-safe leaves.
import type { ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { setupChangeWaits, setupReviewsOf } from "../loomwright/setup-review.js";
import type { SetupReviews, SetupTarget } from "../loomwright/setup-review.js";
import { approvalView, getApproval } from "../approvals/store.js";
import { approveSetupCard, leaveSetupCard, openSetupCard } from "../loomwright/setup-card.js";
import type { SetupCardError } from "../loomwright/setup-card.js";
import { approvePlaces, approvedSetupView, openPlace, turnOffSetup } from "../loomwright/setup-first.js";
import type { PlaceShown, SetupFirstError } from "../loomwright/setup-first.js";
import type { ConsolePart } from "./types.js";
import { words } from "../host/words.js";

const UNAVAILABLE: ContributedRouteResponse = { status: 503, body: { error: "cockpit_unavailable", message: "The setup review needs the running kernel." } };

/** Whether `method path` asks for a read of the setup or its lines, or presses a setup card: refused to a marked session by the API server. */
export function isSetupReviewAsk(method: string | undefined, path: string): boolean {
  return method === "POST" && (path === "/loomwright/setup-review/read" || path === "/loomwright/setup-review/lines" || path.startsWith("/loomwright/setup-cards/") || path.startsWith("/loomwright/approved-setup/"));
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

const FIRST_WORDS: Readonly<Record<SetupFirstError, readonly [status: number, message: string]>> = Object.freeze({
  unavailable: [503, "Studio can't approve a setup here."],
  no_such_project: [404, "That project isn't saved in Studio."],
  shared_first: [409, "Read what the projects share first."],
  not_shown: [409, "Something changed since this was read, so nothing was approved. Look at it again."],
  busy: [409, "An approval is already being recorded."],
  turning_off: [409, "The approved setup is being turned off."],
});

const isPlaceId = (v: unknown): v is number | null => v === null || (Number.isSafeInteger(v) && (v as number) > 0);
const onlyKeys = (v: unknown, keys: readonly string[]): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

/** One of the approved setup's routes, for the app only. `take` answers a refusal, or the status and body. */
function approvedRoute(take: (req: ContributedRouteRequest, reviews: SetupReviews) => SetupFirstError | "invalid" | ContributedRouteResponse | Promise<SetupFirstError | "invalid" | ContributedRouteResponse>): (req: ContributedRouteRequest) => Promise<ContributedRouteResponse> {
  return async (req) => {
    if (req.caller?.client !== "app") return refused("Only the owner in the Studio app sees and answers the approved setup.");
    const reviews = setupReviewsOf(req.store);
    if (reviews === undefined) return UNAVAILABLE;
    const answer = await take(req, reviews);
    if (typeof answer !== "string") return answer;
    if (answer === "invalid") return { status: 400, body: { error: "invalid_body", message: "That isn't what this takes." } };
    const [status, message] = FIRST_WORDS[answer];
    return { status, body: { error: answer, message } };
  };
}

const openFirst = approvedRoute(async (req) => {
  if (!onlyKeys(req.body, ["workspace_id"]) || !isPlaceId(req.body.workspace_id)) return "invalid";
  const opened = await openPlace({ store: req.store, now: req.now }, req.body.workspace_id);
  if (!opened.ok) return opened.error;
  const { ok: _ok, ...body } = opened;
  return { status: 200, body };
});

const approveFirst = approvedRoute((req, reviews) => {
  const places = onlyKeys(req.body, ["places"]) ? req.body.places : undefined;
  if (!Array.isArray(places) || places.length === 0 || !places.every((p) => onlyKeys(p, ["workspace_id", "review_id"]) && isPlaceId(p.workspace_id) && typeof p.review_id === "string")) return "invalid";
  const pressed = approvePlaces({ store: req.store, now: req.now }, places as PlaceShown[]);
  return pressed.ok ? { status: 202, body: { ...approvedSetupView(req.store, reviews) } } : pressed.error;
});

const turnOff = approvedRoute(async (req, reviews) => {
  if (!onlyKeys(req.body ?? {}, [])) return "invalid";
  const turned = await turnOffSetup({ store: req.store, now: req.now });
  if (!turned.ok) return turned.error;
  const { ok: _ok, ...body } = turned;
  return req.store.isOpen ? { status: 200, body: { ...body, view: approvedSetupView(req.store, reviews) } } : UNAVAILABLE;
});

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
    { method: "GET", path: "/loomwright/approved-setup", handler: approvedRoute((req, reviews) => ({ status: 200, body: { ...approvedSetupView(req.store, reviews) } })) },
    { method: "POST", path: "/loomwright/approved-setup/open", handler: openFirst },
    { method: "POST", path: "/loomwright/approved-setup/approve", handler: approveFirst },
    { method: "POST", path: "/loomwright/approved-setup/turn-off", handler: turnOff },
  ] as const),
  handlers: Object.freeze({}),
});
