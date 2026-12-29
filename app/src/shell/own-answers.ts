// What Studio answers in a talk by itself, from its own records and in fixed sentences, so it costs no session (D262): what
// waits for the owner, what is running, and a plain yes or no that answers nothing. Only a whole sentence that is plainly one of
// these counts; everything else goes to Wright, and so do these when the records can't be read. Nothing here approves, denies,
// sends or changes anything: it only reads.
import type { StudioBridge, TalkTold, TalkTone } from "../api/contract";
import { wordsOf } from "./said";

export const CARD_STAYS = "OK. The card stays in Approvals.";
export const YES_ISNT = "A yes doesn't approve a card. It stays in Approvals.";
export const NOTHING_ASKED = "Nothing is waiting for a yes or a no.";
/** What "Thanks, that's all." gets, for each choice of humour. */
export const ANY_TIME: Readonly<Record<TalkTone, string>> = {
  off: "You're welcome.",
  light: "Any time. I'll be here.",
  playful: "Any time. I'll be here, mostly because I can't leave.",
};
/** How long after a card a no is about it. */
export const CARD_MS = 60_000;
/** Longest wait for the records. Then Wright answers. */
const READ_MS = 2_500;

const BESIDE: ReadonlySet<string> = new Set(["ok", "okay", "please", "wright", "hey", "so"]);
const WAITING = /^(?:whats|what is|is anything|is there anything) waiting(?: for me| on me)?(?: in approvals)?(?: right now| now)?$/;
const RUNNING = /^(?:whats|what is|is anything) running(?: right now| now| at the moment)?$/;

const THANKS = "(?:many thanks|thanks(?: a lot| so much)?|thank you(?: very much| so much)?)";
const ALL = "thats (?:all|it|everything)(?: for now| for today| i need| i needed)?";
const CLOSES = new RegExp(`^(?:no )?(?:${THANKS} (?:wright )?${ALL}|${ALL} (?:wright )?${THANKS})$`);

/** "Thanks, that's all.", whole: the owner needs nothing more. */
export function isClosing(text: string): boolean {
  const words = wordsOf(text.replace(/\bthat is\b/gi, "thats"));
  while (BESIDE.has(words[0] ?? "")) words.shift();
  while (BESIDE.has(words.at(-1) ?? "")) words.pop();
  return !text.includes("?") && CLOSES.test(words.join(" "));
}

/** Which question about Studio's own records `text` is, whole. */
export function asksRecords(text: string): "waiting" | "running" | null {
  const words = wordsOf(text);
  while (BESIDE.has(words[0] ?? "")) words.shift();
  while (BESIDE.has(words.at(-1) ?? "")) words.pop();
  const said = words.join(" ");
  return WAITING.test(said) ? "waiting" : RUNNING.test(said) ? "running" : null;
}

const count = (n: number, one: string, many: string): string => `${n === 1 ? "One" : n} ${n === 1 ? one : many}`;

async function waiting(api: StudioBridge): Promise<string | undefined> {
  const got = await api.request<{ readonly count: number; readonly names: readonly string[] }>({ method: "GET", path: "/voice-approval/names" });
  if (!got.ok) return undefined;
  const { count: n, names } = got.body;
  if (n === 0) return "Nothing waits for you in Approvals.";
  return `${count(n, "card waits", "cards wait")} for you in Approvals. ${n > names.length ? "The oldest are these. " : ""}${names.map((name) => `${name}.`).join(" ")}`;
}

async function running(api: StudioBridge): Promise<string | undefined> {
  const sessions = (status: string) => api.request<{ readonly sessions: readonly unknown[] }>({ method: "GET", path: "/sessions", query: { status, limit: "200" } });
  const [on, starting, projects] = await Promise.all([
    sessions("running"),
    sessions("starting"),
    api.request<{ readonly workspaces: readonly { readonly running: { readonly loomwright: { readonly state?: string; readonly run_ids?: readonly string[] } } }[] }>({ method: "GET", path: "/loomwright/overview" }),
  ]);
  if (!on.ok || !starting.ok || !projects.ok) return undefined;
  const runs = projects.body.workspaces.map((w) => w.running.loomwright);
  // One it can't read may be running.
  if (runs.some((r) => r.state === undefined)) return undefined;
  const of = (state: string): number => new Set(runs.flatMap((r) => (r.state === state ? (r.run_ids ?? []) : []))).size;
  const [n, live, parked] = [on.body.sessions.length + starting.body.sessions.length, of("live"), of("parked")];
  if (n >= 200) return undefined;
  const now = [...(n === 0 ? [] : [count(n, "session is running", "sessions are running")]), ...(live === 0 ? [] : [count(live, "Loomwright run is going", "Loomwright runs are going")])];
  return [...(now.length === 0 ? ["Nothing is running now"] : now), ...(parked === 0 ? [] : [count(parked, "run is paused", "runs are paused")])].map((s) => `${s}.`).join(" ");
}

/** The answer from the records, or `undefined` when they don't give one in time. */
export async function fromRecords(api: StudioBridge, what: "waiting" | "running"): Promise<{ readonly told: TalkTold; readonly text: string } | undefined> {
  const late = new Promise<undefined>((done) => setTimeout(() => done(undefined), READ_MS));
  const text = await Promise.race([(what === "waiting" ? waiting(api) : running(api)).catch(() => undefined), late]);
  return text === undefined ? undefined : { told: what, text };
}

/** Whether one of the cards `is` still waits for the owner. */
export async function cardWaits(api: StudioBridge, is: (card: { readonly id: number; readonly payload: unknown; readonly requesting_session: number | null }) => boolean): Promise<boolean | undefined> {
  const got = await api.request<{ readonly approvals: readonly { readonly id: number; readonly status: string; readonly payload: unknown; readonly requesting_session: number | null }[] }>({ method: "GET", path: "/approvals" }).catch(() => undefined);
  return got?.ok === true ? got.body.approvals.some((a) => a.status === "pending" && is(a)) : undefined;
}
