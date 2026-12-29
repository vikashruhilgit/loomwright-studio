// Approving a card by voice, over the API (D243, `../approvals/voice.ts`). The app's alone: a session the kernel started is
// refused every route (`isVoiceApprovalPath`), the `studio` command here.
//
//   GET  /voice-approval                    {on}
//   PUT  /voice-approval {on}               the owner's switch
//   GET  /voice-approval/cards[?message=N]  {cards}: the waiting cards that the owner's spoken message N asked for, or all of
//                                           them, oldest first, each with whether it can be approved by voice, or why not
//   GET  /voice-approval/names              {count, names}: how many cards wait, and the first three by name, also while this is off
//   POST /voice-approval/:id/read {talk}    {pass, read, ask}
//   POST /voice-approval/:id/listen {pass}  {listen_ms}
//   POST /voice-approval/:id/heard {pass, heard: "matched" | "not_matched" | "none"}   {next}
//   POST /voice-approval/:id/toned {pass}   {stop_ms}: after a match, once the tone has sounded
//   POST /voice-approval/:id/finish {pass}  {approval}
//   POST /voice-approval/:id/stop {pass}    {stopped}
//   GET  /voice-approval/:id/result         {email, outcome, next}: what became of a card approved by voice. `outcome` is
//                                           `null` while an email is being sent, `next` the card that carries on from it
//
// A refusal is a 409 with `error` and, for `needs_press`, the sentence the owner hears.
import { VoiceError, cardNames, finish, heard, listen, readCard, setVoiceApproval, stop, toned, voiceApprovalOn, voiceCheck } from "../approvals/voice.js";
import type { Heard } from "../approvals/voice.js";
import { approvalView, getApproval, isEmailSendPayload } from "../approvals/store.js";
import { getBrainMessage } from "../brain/messages.js";
import { messageSpokenOf } from "../brain/spoken.js";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import type { Store } from "../store/store.js";
import { emptyConsolePart } from "./types.js";
import type { ConsolePart } from "./types.js";

/** Whether `path` is one of these: refused to a session the kernel started, whatever the method. */
export function isVoiceApprovalPath(path: string): boolean {
  return /^\/voice-approval(?:\/|$)/.test(path);
}

const invalid = (message: string): ContributedRouteResponse => ({ status: 400, body: { error: "invalid_body", message } });

const HEARD: readonly string[] = ["matched", "not_matched", "none"] satisfies Heard[];

/** The body's fields when they are exactly `names`: `heard` one of its three words, any other an id. */
function fieldsOf(body: unknown, names: readonly string[]): Record<string, string> | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
  const entries = Object.entries(body);
  const fits = ([k, v]: [string, unknown]): boolean => names.includes(k) && typeof v === "string" && (k === "heard" ? HEARD.includes(v) : /^[A-Za-z0-9-]{8,64}$/.test(v));
  return entries.length === names.length && entries.every(fits) ? (body as Record<string, string>) : undefined;
}

type Handler = (req: ContributedRouteRequest) => ContributedRouteResponse;

const appOnly = (run: Handler): ContributedRoute["handler"] => async (req) => {
  if (req.caller !== undefined && req.caller.client !== "app") return { status: 403, body: { error: "app_only", message: "approval by voice is in the Studio app only" } };
  try {
    return run(req);
  } catch (err) {
    if (!(err instanceof VoiceError)) throw err;
    return { status: err.code === "no_such_card" ? 404 : 409, body: { error: err.code, message: err.message } };
  }
};

/** More than this many cards are counted, not named: it is said out loud. */
const NAMED = 3;

/** Whether the kill switch is on. A kernel that can't say reads as stopped. */
const killed = (req: ContributedRouteRequest): boolean => req.killSwitch?.state().engaged ?? true;

/** One step on card `:id`, with the body's `names`. */
const step = (name: string, names: readonly string[], run: (req: ContributedRouteRequest, id: number, body: Readonly<Record<string, string>>) => unknown): ContributedRoute => ({
  method: "POST",
  path: `/voice-approval/:id/${name}`,
  handler: appOnly((req) => {
    const id = Number(req.params.id);
    if (!/^[1-9]\d{0,15}$/.test(req.params.id ?? "") || !Number.isSafeInteger(id)) return { status: 400, body: { error: "invalid_id" } };
    const body = fieldsOf(req.body, names);
    return body === undefined ? invalid(`the body is {${names.join(", ")}}`) : { status: 200, body: run(req, id, body) };
  }),
});

/** The waiting cards, or only those the session that answered the owner's spoken message `message` asked for. */
function waitingCards(store: Store, message: number | undefined): readonly number[] {
  if (message === undefined) return store.prepare<[], number>("SELECT id FROM approvals WHERE status = 'pending' ORDER BY id").pluck().all();
  const row = getBrainMessage(store, message);
  if (row === undefined || row.session_id === null || !messageSpokenOf(store, row)) return [];
  return store
    .prepare<[number], number>("SELECT id FROM approvals WHERE status = 'pending' AND requesting_session IS NULL AND json_valid(payload_json) AND json_extract(payload_json, '$.asked_session') = ? ORDER BY id")
    .pluck()
    .all(row.session_id);
}

export const voiceApprovalPart: ConsolePart = Object.freeze({
  ...emptyConsolePart("voice-approval"),
  routes: Object.freeze([
    { method: "GET", path: "/voice-approval", handler: appOnly((req) => ({ status: 200, body: { on: voiceApprovalOn(req.store.dataDir) } })) },
    {
      method: "PUT",
      path: "/voice-approval",
      handler: appOnly((req) => {
        const body = req.body as { on?: unknown } | null | undefined;
        if (typeof body !== "object" || body === null || Object.keys(body).length !== 1 || typeof body.on !== "boolean") return invalid("the body is {on}: true or false");
        return { status: 200, body: { on: setVoiceApproval(req.store, body.on, req.now()) } };
      }),
    },
    {
      method: "GET",
      path: "/voice-approval/cards",
      handler: appOnly((req) => {
        const raw = req.query.message;
        if (raw !== undefined && !/^[1-9]\d{0,14}$/.test(raw)) return invalid("message is a message's number");
        return { status: 200, body: { cards: waitingCards(req.store, raw === undefined ? undefined : Number(raw)).map((id) => voiceCheck(req.store, id, killed(req), req.now())) } };
      }),
    },
    {
      method: "GET",
      path: "/voice-approval/names",
      handler: appOnly((req) => {
        const ids = waitingCards(req.store, undefined);
        return { status: 200, body: { count: ids.length, names: cardNames(req.store, ids.slice(0, NAMED)) } };
      }),
    },
    {
      method: "GET",
      path: "/voice-approval/:id/result",
      handler: appOnly((req) => {
        const row = /^[1-9]\d{0,14}$/.test(req.params.id ?? "") ? getApproval(req.store, Number(req.params.id)) : undefined;
        const view = row === undefined ? undefined : approvalView(req.store, row);
        if (view?.by_voice !== true) return { status: 404, body: { error: "no_such_card", message: "no card approved by voice has this number" } };
        return { status: 200, body: { email: isEmailSendPayload(view.payload), outcome: view.email_send?.outcome ?? null, next: view.email_send?.next ?? null } };
      }),
    },
    step("read", ["talk"], (req, id, b) => readCard(req.store, id, b["talk"] as string, killed(req), req.now())),
    step("listen", ["pass"], (req, id, b) => listen(req.store, id, b["pass"] as string, killed(req), req.now())),
    step("heard", ["pass", "heard"], (req, id, b) => heard(req.store, id, b["pass"] as string, b["heard"] as Heard, killed(req), req.now())),
    step("toned", ["pass"], (req, id, b) => toned(req.store, id, b["pass"] as string, killed(req), req.now())),
    step("finish", ["pass"], (req, id, b) => ({ approval: approvalView(req.store, finish(req.store, id, b["pass"] as string, killed(req), req.now())) })),
    step("stop", ["pass"], (req, id, b) => ({ stopped: stop(req.store, id, b["pass"] as string) })),
  ] satisfies ContributedRoute[]),
});
