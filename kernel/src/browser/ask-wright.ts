// "Ask Wright about this page" (D296): the owner sends the address of a page of theirs, with a question, by a press.
//
//   POST /browser/ask-wright  {question, address, cut}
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
//
//   POST /browser/read-page   {question, site, text, cut}
//
// The other way (D299): the text of that page goes, once, as the owner was shown it. It is for what only their page shows, so:
//
// - A session with the report tool alone reads it. A sentence on the page meant for Wright finds nothing there to use.
// - The text is in that session's prompt and nowhere else. The message keeps the site and the number of words, and no answer,
//   error or log of this route repeats any of it.
//
//   POST /browser/read-parts  {question, address, parts, gaps, drawing?}
//
// Parts of that page that the owner picked, each with a small picture, gaps they measured (D302), and a picture of the page with their drawing on it (D306): `./page-parts.ts`. They are
// read in the same way and kept as little: the message keeps the site and how many there were.
//
// - Which pages are never offered (a password field, a site that forbids it) is the window's to know: `own-page-text.ts` there.
import { ensureBrainMessage, pagePartsDetail, pageReadDetail, pageSentDetail, updateBrainMessage } from "../brain/messages.js";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { enqueueEvent } from "../loop/queue.js";
import { TASK_MAX, cleanText, pageGiven } from "./looking.js";
import { partsGiven, readParts } from "./page-parts.js";
import { startBrowserTask } from "./start.js";
import type { BrowserTaskAsk } from "./start.js";

const AGENT = "wright";
/** The step record keeps as much of an address (`note`, `./looking.ts`). */
export const ADDRESS_MAX = 1_000;

/** Whether `raw` may go: a web address as Chromium writes it, with no name, password, query or fragment. */
export function maySend(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length > ADDRESS_MAX || /[?#]/.test(raw)) return false;
  const url = URL.parse(raw);
  return url !== null && /^https?:$/.test(url.protocol) && url.username === "" && url.password === "" && url.href === raw;
}

/** The most of a page's text that goes. The window cuts it there and says so. */
export const PAGE_TEXT_MAX = 60_000;

const words = new Intl.Segmenter("en", { granularity: "word" });
/**
 * How much text it is, in words, also for a language that puts no spaces between them. Signs and endless "words" count by their length,
 * so that a page can't make much look like little.
 */
export const countWords = (text: string): number => Math.max([...words.segment(text)].filter((part) => part.isWordLike === true).length, Math.ceil(text.length / 12));

const refuse = (status: number, error: string, message: string): ContributedRouteResponse => ({ status, body: { error, message } });

/** The question, or the answer that refuses the request. */
function questionOf(req: ContributedRouteRequest, raw: unknown): string | ContributedRouteResponse {
  if (req.caller?.client !== "app") return refuse(403, "owner_only", "Only the owner sends a page to Wright, in Studio's window.");
  const question = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  return question === "" || question.length > TASK_MAX ? refuse(400, "bad_question", `question must be 1 to ${TASK_MAX} characters`) : question;
}

const bodyOf = (req: ContributedRouteRequest): Readonly<Record<string, unknown>> => (typeof req.body === "object" && req.body !== null ? req.body : {}) as Readonly<Record<string, unknown>>;

/** `detail` is what the question's message keeps of the page. */
async function start(req: ContributedRouteRequest, question: string, what: Pick<BrowserTaskAsk, "page" | "given">, detail: string): Promise<ContributedRouteResponse> {
  const { store, sessions, now } = req;
  if (sessions === undefined) return refuse(503, "not_available", "This kernel starts no sessions.");
  let message: number | undefined;
  const askedIn = (): number => {
    const at = now();
    const queued = enqueueEvent(store, { kind: "message", payload: { agent: AGENT, text: question } }, at);
    const row = ensureBrainMessage(store, { queueId: queued.id, agent: AGENT, source: "ask", text: question }, at);
    // Answered by the task's report, so the queue starts no session for it. Nothing of the page is in `text`: whatever reads a
    // message takes that for the owner's words.
    updateBrainMessage(store, row.id, ["queued"], { status: "replied", detail }, at);
    return (message = row.id);
  };
  const models = req.auth?.inUse == null ? [] : (req.detector?.modelsOf?.(req.auth.inUse) ?? []);
  const answer = await startBrowserTask({ store, sessions, now }, { agent: AGENT, session: "owner", task: question, ...what, models, askedIn });
  return answer.ok ? { status: 202, body: { task: answer.id, message } } : refuse(409, answer.error, answer.message);
}

async function askWright(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const { address, cut, question: asked } = bodyOf(req);
  const question = questionOf(req, asked);
  if (typeof question !== "string") return question;
  if (!maySend(address)) return refuse(400, "bad_address", `address must be a web address of at most ${ADDRESS_MAX} characters without a query, a fragment, a name or a password`);
  if (typeof cut !== "boolean") return refuse(400, "bad_cut", "cut must be true or false");
  const page = { address, cut };
  return start(req, question, { page }, pageSentDetail(page));
}

/** A site's name as Chromium writes it, and nothing beside it. */
const isSite = (raw: unknown): raw is string => typeof raw === "string" && raw.length <= 253 && URL.parse(`https://${raw}/`)?.hostname === raw;

async function readPage(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const { site, text, cut, question: asked } = bodyOf(req);
  const question = questionOf(req, asked);
  if (typeof question !== "string") return question;
  if (!isSite(site)) return refuse(400, "bad_site", "site must be the name of the page's site");
  // Refused, not cleaned: what goes must be what the owner was shown.
  if (typeof text !== "string" || text.trim() === "" || text.length > PAGE_TEXT_MAX || cleanText(text) !== text) return refuse(400, "bad_text", `text must be 1 to ${PAGE_TEXT_MAX} characters without hidden ones`);
  if (typeof cut !== "boolean") return refuse(400, "bad_cut", "cut must be true or false");
  return start(req, question, { given: pageGiven({ site, text, cut }) }, pageReadDetail({ site, words: countWords(text), cut }));
}

async function readPageParts(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const { address, parts, gaps, drawing, question: asked } = bodyOf(req);
  const question = questionOf(req, asked);
  if (typeof question !== "string") return question;
  if (address !== null && !maySend(address)) return refuse(400, "bad_address", "address must be null or a web address without a query, a fragment, a name or a password");
  const read = readParts(parts, gaps, drawing);
  if (read === undefined) return refuse(400, "bad_parts", "parts, gaps and drawing must be as Studio's window makes them");
  return start(req, question, { given: partsGiven({ address, ...read }) }, pagePartsDetail({ site: address === null ? null : new URL(address).hostname, parts: read.parts.length, gaps: read.gaps.length, drawn: read.drawing !== null }));
}

export const askWrightRoutes: readonly ContributedRoute[] = Object.freeze([
  { method: "POST", path: "/browser/ask-wright", handler: askWright },
  { method: "POST", path: "/browser/read-page", handler: readPage },
  { method: "POST", path: "/browser/read-parts", handler: readPageParts },
] satisfies ContributedRoute[]);
