// The one way to start a browser task for a member (D230, step 5): by what the owner saved on that member's Edit form, read
// now, so turning it Off holds from the next task on. The caller gives the task and at most a wish for a model; it can give
// no limit, no site and no permission. `./looking.ts` runs what this lets through. A session asks through `./task-tool.ts`,
// the owner's own press beside a page of theirs through `./ask-wright.ts` (D296, D299, D302).
import { readAgentSettings } from "../agents/settings.js";
import { goesOn } from "../budget/token-limits.js";
import type { PageSent } from "../brain/messages.js";
import type { ModelRow } from "../detect/models.js";
import { chooseModel, typedMessageOf } from "./model-choice.js";
import type { ModelChoice } from "./model-choice.js";
import { startLooking } from "./looking.js";
import type { Given, LookingAnswer, LookingDeps, LookingParams } from "./looking.js";

export interface BrowserTaskAsk {
  readonly agent: string;
  /**
   * The member's session that asks: the message it answers, and the model it runs on, are read from it. Or the owner, by a
   * press in Studio's window: then their words are the task, and there is no session yet.
   */
  readonly session: number | "owner";
  readonly task: string;
  readonly page?: PageSent;
  readonly given?: Given;
  readonly wanted?: string | undefined;
  /** The model the owner picked on the card (`./model-question.ts`). Never a session's word. */
  readonly picked?: string;
  readonly models: readonly ModelRow[];
  /** The message it is asked for in: the report goes back there. */
  readonly askedIn?: LookingParams["askedIn"];
}
export type BrowserTaskAnswer = LookingAnswer | (Extract<ModelChoice, { error: "ask_model" }> & { readonly message: string });

/** `www.nodejs.org` and `nodejs.org` are one site to the owner, as in the app's browser. */
const plain = (host: string): string => host.replace(/^www\./, "");

export async function startBrowserTask(deps: LookingDeps, { agent, session, task, page, given, wanted, picked, models, askedIn }: BrowserTaskAsk): Promise<BrowserTaskAnswer> {
  const { store } = deps;
  const refuse = (error: string, message: string): BrowserTaskAnswer => ({ ok: false, error, message });
  const read = readAgentSettings(store.dataDir, agent);
  if (!read.ok) return refuse(read.error, read.message);
  const { browser, model: own } = read.settings;
  if (browser === undefined || browser.access === "off" || browser.model === undefined || browser.limits === undefined) return refuse("browser_off", "The browser is off for this member. Only the owner can turn it on, on the member's Edit form on the Team page.");
  const caller = session === "owner" ? null : store.prepare<[number, string], string | null>("SELECT model FROM sessions WHERE id = ? AND agent = ?").pluck().get(session, agent);
  if (caller === undefined) return refuse("not_your_session", "Only a session of that member can start its browser task.");
  const choice: ModelChoice = picked !== undefined ? { ok: true, model: picked, by: "owner" } : chooseModel({ setting: browser.model, running: caller ?? own, wanted, typed: session === "owner" ? task : typedMessageOf(store, session, agent), models });
  if (!choice.ok) {
    if (choice.error === "ask_model") return { ...choice, message: "The owner picks the model for this task first. Nothing has started." };
    if (choice.error === "haiku_not_by_session") return refuse(choice.error, "Only the owner can pick Haiku for web pages, by naming it or saving it. Pick another model, or leave it out.");
    return refuse(choice.error, "Studio doesn't have that model in its list, so nothing started.");
  }
  // What the app's browser would refuse as well, but only after a session was paid for.
  if (page !== undefined && browser.access === "sites" && !(browser.sites ?? []).some((site) => plain(site) === plain(new URL(page.address).hostname))) return refuse("site_not_listed", "This site isn't on the list of sites this member may open. Nothing has started.");
  const { pages, tokens, pause_seconds, minutes } = browser.limits;
  const at = goesOn(store, { scope: "browser", key: agent }) ? { goesOn: true } : {};
  // The owner hands over one page. It opens nothing, so the list of sites, which says where the member may go by itself, doesn't bind it (D299).
  if (given !== undefined) return startLooking(deps, { agent, task, model: choice.model, modelBy: choice.by, sites: null, limits: { pages: 0, tokens, pauseMs: 0, minutes, ...at }, given, ...(askedIn === undefined ? {} : { askedIn }) });
  return startLooking(deps, { agent, task, model: choice.model, modelBy: choice.by, sites: browser.access === "sites" ? (browser.sites ?? []) : null, limits: { pages, tokens, pauseMs: pause_seconds * 1_000, minutes, ...at }, ...(page === undefined ? {} : { page }), ...(askedIn === undefined ? {} : { askedIn }) });
}
