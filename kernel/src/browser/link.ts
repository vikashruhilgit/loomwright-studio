// The kernel asks and the app does (D230). Studio's browser lives in the app, and every other call goes from the app to
// the kernel, so the app fetches its asks:
//
//   POST /app/heartbeat     answers `browser: true` while a browser task is on (`../console/app-watch.ts`)
//   GET  /browser/asks      held up to `HOLD_MS`: the next ask, or `on: false` when no task is on
//   POST /browser/asks/:id  what came of it
//
// `closeBrowser` answers the held request at once, so a Stop doesn't wait for the page or for Claude. The app ends the
// browser on `on: false`. In memory only: a kernel that restarts has no browser task (`./looking.ts` closes the row).
//
// Honest limit, as for the heartbeat: the API token is shared, and a caller labels itself. A session and the CLI are
// refused, but any holder of the token that sends neither label can answer an ask. An answer is untrusted anyway.
//
// The `studio` CLI loads this file through the feature registry: CLI-safe imports only.
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import type { Store } from "../store/store.js";

export type BrowserAction =
  | { readonly do: "open"; readonly address: string }
  | { readonly do: "follow"; readonly link: string }
  | { readonly do: "search"; readonly words: string }
  | { readonly do: "scroll"; readonly step: "down" | "up" | "top" | "bottom" }
  | { readonly do: "read" };

/** Under the app's own 10 s for a request. */
export const HOLD_MS = 8_000;
/** How long an ask waits for the app to fetch it: longer than a heartbeat and its failed retry. */
export const FETCH_MS = 10_000;
/** How long the app then has. A page may take 30 s to load, 5 s of them for the site's rules. */
export const ANSWER_MS = 45_000;

export const BROWSER_LINK_PATHS: readonly string[] = Object.freeze(["/browser/asks", "/browser/asks/:id"]);

/** Why an ask has no answer. */
export type NoAnswer = "app-closed" | "not-answering" | "stopped";
export type AskAnswer = { readonly answered: true; readonly result: unknown } | { readonly answered: false; readonly why: NoAnswer };

interface Ask {
  readonly id: number;
  readonly action: BrowserAction;
  fetched: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  readonly settle: (answer: AskAnswer) => void;
}

interface Link {
  /** The only sites this task may open, sent with every ask. */
  readonly sites: readonly string[] | null;
  ask: Ask | undefined;
  /** Answers the request that is being held. */
  held: ((body: unknown) => void) | undefined;
}

const links = new WeakMap<Store, Link>();
let nextId = 1;

/** Whether a browser task is on: what the heartbeat tells the app. */
export const browserIsOn = (store: Store): boolean => links.has(store);

/** `sites`: the only ones the browser may open for this task, or null for any public page. */
export function openBrowser(store: Store, sites: readonly string[] | null): void {
  if (!links.has(store)) links.set(store, { sites, ask: undefined, held: undefined });
}

/** The task is over or stopped: the app is told at once, and a waiting ask is answered `stopped`. Safe to call at any time. */
export function closeBrowser(store: Store): void {
  const link = links.get(store);
  if (link === undefined) return;
  links.delete(store);
  link.held?.({ on: false });
  link.ask?.settle({ answered: false, why: "stopped" });
}

function handOver(link: Link): void {
  const { ask, held } = link;
  if (ask === undefined || ask.fetched || held === undefined) return;
  ask.fetched = true;
  clearTimeout(ask.timer);
  ask.timer = setTimeout(() => ask.settle({ answered: false, why: "not-answering" }), ANSWER_MS);
  held({ on: true, ask: { id: ask.id, action: ask.action, sites: link.sites } });
}

/** Asks the app for one look and waits for it. One at a time. Never throws. */
export function askBrowser(store: Store, action: BrowserAction): Promise<AskAnswer> {
  const link = links.get(store);
  if (link === undefined) return Promise.resolve({ answered: false, why: "stopped" });
  if (link.ask !== undefined) return Promise.resolve({ answered: false, why: "not-answering" });
  return new Promise((resolve) => {
    const ask: Ask = {
      id: nextId++,
      action,
      fetched: false,
      timer: undefined,
      settle: (answer) => {
        clearTimeout(ask.timer);
        if (link.ask === ask) link.ask = undefined;
        resolve(answer);
      },
    };
    ask.timer = setTimeout(() => ask.settle({ answered: false, why: "app-closed" }), FETCH_MS);
    link.ask = ask;
    handOver(link);
  });
}

function refusedCaller(req: ContributedRouteRequest): ContributedRouteResponse | undefined {
  if (req.caller?.client === "session") return { status: 403, body: { error: "session_refused" } };
  if (req.caller?.client === "cli") return { status: 403, body: { error: "cli_refused", message: "Studio's browser takes its asks from the app, not from the CLI." } };
  return undefined;
}

async function fetchAsk(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const refused = refusedCaller(req);
  if (refused !== undefined) return refused;
  const link = links.get(req.store);
  if (link === undefined) return { status: 200, body: { on: false } };
  // One request is held: a newer one takes over from one whose app is gone.
  link.held?.({ on: true });
  const body = await new Promise<unknown>((resolve) => {
    const held = (answer: unknown): void => {
      clearTimeout(timer);
      if (link.held === held) link.held = undefined;
      resolve(answer);
    };
    const timer = setTimeout(() => held({ on: true }), HOLD_MS);
    link.held = held;
    handOver(link);
  });
  return { status: 200, body };
}

async function answerAsk(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const refused = refusedCaller(req);
  if (refused !== undefined) return refused;
  if (typeof req.body !== "object" || req.body === null || !("result" in req.body)) return { status: 400, body: { error: "bad_request", message: "the body must be {result}" } };
  const ask = links.get(req.store)?.ask;
  // Late, or for an ask that was stopped: nobody is waiting for it.
  if (ask === undefined || !ask.fetched || String(ask.id) !== req.params.id) return { status: 200, body: { ok: false } };
  ask.settle({ answered: true, result: (req.body as { readonly result: unknown }).result });
  return { status: 200, body: { ok: true } };
}

export const browserLinkRoutes: readonly ContributedRoute[] = Object.freeze([
  { method: "GET", path: "/browser/asks", handler: fetchAsk },
  { method: "POST", path: "/browser/asks/:id", handler: answerAsk },
]);
