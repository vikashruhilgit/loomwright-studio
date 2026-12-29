// Who a talk is with: Wright (D216), or the product owner in one requirement chat (D281). `talk.ts` has the microphone, the
// words and the voice; this says where the words go and where the answer comes from. No React.
import type { AddResponse, ApiResult, AskBody, AskResponse, BrainMessage, RequirementAddResponse, RequirementThreadResponse, RequirementTurn, RequirementTurnResponse, StudioBridge } from "../api/contract";
import { choicesOf, isDecisionLine } from "../components/SuggestedReply/choices";
import { WRIGHT, write } from "../screens/chat/model";
import type { WriteOutcome } from "../screens/chat/model";
import { liveStoreFor } from "../store/react";
import { cardWaits } from "./own-answers";
import { IN_CHAT, sentencesOf } from "./spoken";

/** The requirement chat a talk is in. */
export interface RequirementChat {
  readonly workspace: number;
  readonly thread: number;
}

/** Where a message stands. */
export interface TalkRow extends Pick<BrainMessage, "status" | "text" | "session_id" | "reply_text" | "detail"> {
  /** One of its cards waits for a press. */
  readonly card?: boolean;
}

export interface TalkReply {
  text(id: number): string | undefined;
  whole(id: number): boolean;
  subscribe(listener: () => void): () => void;
}

export interface TalkWith {
  /** Null for Wright. Only a talk with Wright can say yes to a change, hear cards and get Studio's own answers. */
  readonly chat: RequirementChat | null;
  /** How often an answer is looked for. */
  readonly pollMs: number;
  /** The answer as it is written. */
  readonly reply: TalkReply;
  /** `current`: the words are still wanted; the same function for each try of one request. Undefined: they no longer were, so nothing was sent. */
  send(body: AskBody, current: () => boolean): Promise<WriteOutcome<Pick<AskResponse, "message_id">> | undefined>;
  /** Adds words to message `id` (D280). */
  add(id: number, text: string): Promise<ApiResult<{ readonly text: string }> | undefined>;
  read(id: number): Promise<TalkRow | undefined>;
  /** What is said aloud of an answer. */
  aloud(text: string, whole: boolean): string[];
  /** Puts words that weren't sent in the chat's message box. */
  keep(words: string): void;
}

const ask = async <R>(asked: Promise<ApiResult<R>>): Promise<ApiResult<R> | undefined> => asked.catch(() => undefined);

export function withWright(api: StudioBridge, reply: TalkReply, keep: (words: string) => void): TalkWith {
  return {
    chat: null,
    pollMs: 250,
    reply,
    keep,
    aloud: sentencesOf,
    send: (body) => write<AskResponse>(api, "/ask", undefined, body, [`thread:${WRIGHT}`, "messages"]),
    add: async (id, text) => {
      // Not `write`: that keeps each no as a failure in the audit log, and a no here is ordinary.
      const sent = await ask(api.request<AddResponse>({ method: "POST", path: "/messages/:id/add", params: { id }, body: { text } }));
      if (sent?.ok === true) for (const name of [`thread:${WRIGHT}`, "messages"] as const) liveStoreFor(api).refetch(name);
      return sent;
    },
    read: async (id) => {
      const got = await ask(api.request<BrainMessage>({ method: "GET", path: "/messages/:id", params: { id } }));
      return got?.ok === true ? got.body : undefined;
    },
  };
}

// ---- the product owner --------------------------------------------------------------------------------

export const ON_SCREEN = "The rest is on the screen.";
/** More than this is read, not listened to. */
const MOST_SAID = 5;
const DETAILS = /^#{1,6}\s+Details\s*#*\s*$/m;
const NO_DECISION = /^(?:#{1,6}\s+)?(?:\*\*)?Your decision:?(?:\*\*)?\s*none\.?\s*$/im;
const FIRST_ITEM = /^(?:[-*+]|\d{1,2}[.)])\s/m;

/** Where the first line that `is` one begins in `text`, or -1. */
function startOf(text: string, is: (line: string) => boolean): number {
  const lines = text.split("\n");
  const at = lines.findIndex((line) => is(line.replace(/\r$/, "")));
  return at === -1 ? -1 : lines.slice(0, at).join("\n").length + (at === 0 ? 0 : 1);
}

/** What is said of the product owner's answer: its short part, and the choices it offers. By rule, without a model. */
export function aloudOf(reply: string): string[] {
  const at = reply.search(DETAILS);
  const short = (at === -1 ? reply : reply.slice(0, at)).replace(NO_DECISION, "");
  const choices = choicesOf(reply)?.all;
  const decision = choices === undefined ? -1 : startOf(short, isDecisionLine);
  const all = sentencesOf(decision === -1 ? short : short.slice(0, decision), true);
  const said = all.filter((s) => s !== IN_CHAT);
  const cut = said.length > MOST_SAID;
  const more = at !== -1 || cut || said.length < all.length;
  // Its question is what the owner must hear, and hear last.
  const asks = cut ? said.slice(2).findLast((s) => s.endsWith("?")) : more && said.at(-1)?.endsWith("?") === true ? said.pop() : undefined;
  return [
    ...(cut ? said.slice(0, 2) : said),
    ...(more ? [ON_SCREEN] : []),
    ...(asks === undefined ? [] : [asks]),
    ...(choices === undefined ? [] : [...sentencesOf(short.slice(decision).split(FIRST_ITEM)[0] ?? "", true), `${choices.slice(0, -1).join(", ")}, or ${choices.at(-1)}?`]),
  ];
}

const STATUS: Readonly<Record<RequirementTurn["status"], TalkRow["status"]>> = { running: "running", done: "replied", failed: "failed", stopped: "failed", lost: "failed" };
/** How often it is looked whether another turn, such as one a card's Allow began, is over. */
const BUSY_MS = 1_000;

export function withProductOwner(api: StudioBridge, chat: RequirementChat, keep: (words: string) => void): TalkWith {
  const params = { id: chat.thread };
  const turns = async (): Promise<readonly RequirementTurn[] | undefined> => {
    const got = await ask(api.request<RequirementThreadResponse>({ method: "GET", path: "/loomwright/requirement-threads/:id", params }));
    return got?.ok === true ? got.body.thread.turns_list : undefined;
  };
  /** A request on its way whose fate isn't known, and the newest turn there was before it: a second try must not send it twice. */
  let sending: { readonly by: () => boolean; readonly after: number } | undefined;
  return {
    chat,
    pollMs: 1_000,
    // Its answer is there once it is whole.
    reply: { text: () => undefined, whole: () => false, subscribe: () => () => undefined },
    keep,
    aloud: aloudOf,
    send: async ({ text }, current) => {
      const arrived = (all: readonly RequirementTurn[] | undefined): number | undefined => (sending?.by === current ? all?.find((t) => t.id > (sending?.after ?? 0) && t.text === text)?.id : undefined);
      for (;;) {
        const before = await turns();
        const there = arrived(before);
        if (there !== undefined) {
          sending = undefined;
          return { ok: true, status: 200, body: { message_id: there } };
        }
        if (!current()) return undefined;
        // One turn at a time: the words wait for it.
        if (before?.at(-1)?.status !== "running") {
          // The kernel can't be reached: what an earlier try left behind still counts.
          if (before !== undefined) sending = { by: current, after: before.at(-1)?.id ?? 0 };
          const sent = await write<RequirementTurnResponse>(api, "/loomwright/requirement-threads/:id/turns", params, { text, spoken: true }, []);
          if (sent.ok) {
            sending = undefined;
            return { ...sent, body: { message_id: sent.body.turn.id } };
          }
          const why = (sent.body as { readonly error?: unknown } | undefined)?.error;
          if (why !== undefined) sending = undefined;
          // Another turn came first. Without an answer the next try looks whether the words are there.
          if (why !== "turn_running") return sent;
        }
        await new Promise((done) => setTimeout(done, BUSY_MS));
      }
    },
    add: (id, text) => ask(api.request<RequirementAddResponse>({ method: "POST", path: "/loomwright/requirement-threads/:id/add", params, body: { turn: id, text } })),
    read: async (id) => {
      const turn = (await turns())?.find((t) => t.id === id);
      if (turn === undefined) return undefined;
      const { session_id, text, outcome, reply } = turn;
      const card = session_id !== null && (await cardWaits(api, (c) => c.requesting_session === session_id)) === true;
      return { status: STATUS[turn.status], text, session_id, reply_text: reply, detail: outcome, card };
    },
  };
}
