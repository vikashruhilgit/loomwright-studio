// The console's setup review part (D225, the first step): what Loomwright says changed in the setup and instruction files.
// It shows and reads; nothing here approves.
//
//   GET  /loomwright/setup-review         this Mac and every saved project: the last review's state, counts, reasons and
//                                         fingerprint, or null when not read since the kernel started. Reads nothing.
//                                         A kernel-started session gets {waits} alone.
//   POST /loomwright/setup-review/read    read them all now, in the background: 202 {started, ...the view}
//   POST /loomwright/setup-review/lines   body {workspace_id: number | null} (null: this Mac): read one afresh and answer
//                                         its changes with their lines. Takes as long as the read. The app only.
//
// Both POSTs are refused to a kernel-started session (`isSetupReviewAsk`, `403 session_refused`), before the body is read
// by the API server and again here. The `studio` CLI loads this part, so it imports only CLI-safe leaves.
import type { ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { setupChangeWaits, setupReviewsOf } from "../loomwright/setup-review.js";
import type { SetupReviews, SetupTarget } from "../loomwright/setup-review.js";
import type { ConsolePart } from "./types.js";
import { words } from "../host/words.js";

const UNAVAILABLE: ContributedRouteResponse = { status: 503, body: { error: "cockpit_unavailable", message: "The setup review needs the running kernel." } };

/** Whether `method path` asks for a read of the setup or its lines: refused to a marked session by the API server. */
export function isSetupReviewAsk(method: string | undefined, path: string): boolean {
  return method === "POST" && (path === "/loomwright/setup-review/read" || path === "/loomwright/setup-review/lines");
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

export const setupReviewPart: ConsolePart = Object.freeze({
  name: "setup-review",
  tools: Object.freeze([]),
  routes: Object.freeze([
    { method: "GET", path: "/loomwright/setup-review", handler: getReview },
    { method: "POST", path: "/loomwright/setup-review/read", handler: readNow },
    { method: "POST", path: "/loomwright/setup-review/lines", handler: readLines },
  ] as const),
  handlers: Object.freeze({}),
});
