// The one way to start a browser task for a member (D230, step 5): by what the owner saved on that member's Edit form, read
// now, so turning it Off holds from the next task on. The caller gives the task and at most a wish for a model; it can give
// no limit, no site and no permission. `./looking.ts` runs what this lets through. `./task-tool.ts` is its caller.
import { readAgentSettings } from "../agents/settings.js";
import type { ModelRow } from "../detect/models.js";
import { chooseModel, typedMessageOf } from "./model-choice.js";
import type { ModelChoice } from "./model-choice.js";
import { startLooking } from "./looking.js";
import type { LookingAnswer, LookingDeps } from "./looking.js";

export interface BrowserTaskAsk {
  readonly agent: string;
  /** The member's session that asks: the message it answers, and the model it runs on, are read from it. */
  readonly session: number;
  readonly task: string;
  readonly wanted?: string | undefined;
  readonly models: readonly ModelRow[];
  /** The message it is asked for in: the report goes back there. */
  readonly askedIn?: number;
}
export type BrowserTaskAnswer = LookingAnswer | (Extract<ModelChoice, { error: "ask_model" }> & { readonly message: string });

export async function startBrowserTask(deps: LookingDeps, { agent, session, task, wanted, models, askedIn }: BrowserTaskAsk): Promise<BrowserTaskAnswer> {
  const { store } = deps;
  const refuse = (error: string, message: string): BrowserTaskAnswer => ({ ok: false, error, message });
  const read = readAgentSettings(store.dataDir, agent);
  if (!read.ok) return refuse(read.error, read.message);
  const { browser, model: own } = read.settings;
  if (browser === undefined || browser.access === "off" || browser.model === undefined || browser.limits === undefined) return refuse("browser_off", "The browser is off for this member. Only the owner can turn it on, on the member's Edit form on the Team page.");
  const caller = store.prepare<[number, string], string | null>("SELECT model FROM sessions WHERE id = ? AND agent = ?").pluck().get(session, agent);
  if (caller === undefined) return refuse("not_your_session", "Only a session of that member can start its browser task.");
  const choice = chooseModel({ setting: browser.model, running: caller ?? own, wanted, typed: typedMessageOf(store, session, agent), models });
  if (!choice.ok) {
    if (choice.error === "ask_model") return { ...choice, message: "The owner picks the model for this task first. Nothing has started." };
    if (choice.error === "haiku_not_by_session") return refuse(choice.error, "Only the owner can pick Haiku for web pages, by naming it or saving it. Pick another model, or leave it out.");
    return refuse(choice.error, "Studio doesn't have that model in its list, so nothing started.");
  }
  const { pages, tokens, pause_seconds, minutes } = browser.limits;
  return startLooking(deps, { agent, task, model: choice.model, modelBy: choice.by, sites: browser.access === "sites" ? (browser.sites ?? []) : null, limits: { pages, tokens, pauseMs: pause_seconds * 1_000, minutes }, ...(askedIn === undefined ? {} : { askedIn }) });
}
