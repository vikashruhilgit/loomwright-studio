// The Edit form's view model (D198): the opened values as form text, what changed since, and the save's body. Plain
// TypeScript: no React, no DOM. What a change gives a member is decided by the kernel (`POST /agents/:id/edit` answers
// `confirm_required` with it); `more` here only marks the row and the button before that.
import type { AgentEditResponse, AgentEditValues, DetectedModel, TokenLimitChoice } from "../../api/contract";
import { choiceTitle } from "../../components/AtLimit/AtLimit";
import { countText } from "../../components/format";
import { type CharterForm, STUDIOS_STOP, isWright, limitOf, linesOf, toolsOf } from "./model";
import { BROWSER_ACCESS, BROWSER_LIMITS, type BrowserForm, browserBody, browserFormOf, browserLimitProblem, chosenModel, namedModel } from "./browser";
import { type OtherChatsForm, otherChatsBody, otherChatsFormOf, otherChatsReach, otherChatsWords, reachesMore } from "./other-chats";
import { EFFORT_LEVELS } from "./pickers";

/** The New crew member form's fields, and the browser (D230) and the other chats (D273), which only an edit can turn on. */
export interface EditForm extends CharterForm, BrowserForm, OtherChatsForm {
  /** What happens at each token number (D327); blank where there was no number. Read it with `choiceOf`. */
  readonly atLimit: string;
  readonly browserAtLimit: string;
}
export type EditKey = Exclude<keyof EditForm, "id">;

/** Every field of the form in the order it shows them, in words. */
export const EDIT_LABELS: Readonly<Record<EditKey, string>> = {
  displayName: "Name",
  shape: "Shape",
  hue: "Hue",
  persona: "Persona",
  duties: "Duties",
  boundaries: "Boundaries",
  model: "Model",
  effort: "Effort",
  permissionMode: "Permission mode",
  allowedTools: "Tools",
  allowedBashPrefixes: "Bash commands",
  never: "Never list",
  tokensPerDay: "Tokens per day",
  atLimit: "At its tokens per day",
  sessionsAtOnce: "Sessions at once",
  delegationDepth: "Requests in a row",
  otherChats: "Writing in other chats",
  browserAccess: "Browser",
  browserSites: "Sites",
  browserModel: "Model for web pages",
  browserPages: "Pages for one task",
  browserTokens: "Tokens for one task",
  browserAtLimit: "At the tokens for one task",
  browserPause: "Seconds between pages",
  browserMinutes: "Minutes for one task",
  workspaces: "Workspaces",
};
const KEYS = Object.keys(EDIT_LABELS) as EditKey[];

/** The kernel's names for the fields a refusal can name. */
const WIRE_FIELDS: readonly (readonly [prefix: string, key: EditKey])[] = [
  ["display_name", "displayName"],
  ["avatar", "shape"],
  ["persona", "persona"],
  ["duties", "duties"],
  ["boundaries", "boundaries"],
  ["model", "model"],
  ["effort", "effort"],
  ["permission_mode", "permissionMode"],
  ["tool_policy.allowedBashPrefixes", "allowedBashPrefixes"],
  ["tool_policy.never", "never"],
  ["tool_policy", "allowedTools"],
  ["never", "never"],
  ["limits.tokens_per_day", "tokensPerDay"],
  ["limits.sessions_at_once", "sessionsAtOnce"],
  ["limits.delegation_depth", "delegationDepth"],
  ["at_limit.tokens_per_day", "atLimit"],
  ["at_limit.browser_tokens", "browserAtLimit"],
  ["workspaces", "workspaces"],
  ["browser.sites", "browserSites"],
  ["browser.model", "browserModel"],
  ...BROWSER_LIMITS.map((l) => [`browser.limits.${l.wire}`, l.key] as const),
  ["browser", "browserAccess"],
  ["other_chats", "otherChats"],
];

/** The form's field for a refusal's; undefined when it names none of them. */
export function fieldKey(field: string | undefined): EditKey | undefined {
  return WIRE_FIELDS.find(([prefix]) => field === prefix || field?.startsWith(`${prefix}.`) === true)?.[1];
}

const limitText = (n: number | null): string => (n === null ? "" : String(n));

/** The opened values as the form holds them. */
export function formOf(id: string, v: AgentEditValues, at?: AgentEditResponse["at_limit"]): EditForm {
  // A number saved before D327 has no choice, and waits.
  const saved = (number: number | null | undefined, choice: TokenLimitChoice | null | undefined): string => ((number ?? null) === null ? "" : (choice ?? "wait"));
  return {
    atLimit: saved(v.limits.tokens_per_day, at?.tokens_per_day),
    browserAtLimit: saved(v.browser?.limits?.tokens, at?.browser_tokens),
    id,
    displayName: v.display_name ?? "",
    shape: v.avatar?.shape ?? "",
    hue: v.avatar?.hue ?? "",
    persona: v.persona ?? "",
    duties: (v.duties ?? []).join("\n"),
    boundaries: (v.boundaries ?? []).join("\n"),
    model: v.model ?? "",
    effort: v.effort ?? "",
    permissionMode: v.permission_mode ?? "",
    allowedTools: (v.tool_policy?.allowedTools ?? []).join(", "),
    allowedBashPrefixes: (v.tool_policy?.allowedBashPrefixes ?? []).join("\n"),
    never: v.never ?? [],
    tokensPerDay: limitText(v.limits.tokens_per_day),
    sessionsAtOnce: limitText(v.limits.sessions_at_once),
    delegationDepth: limitText(v.limits.delegation_depth),
    workspaces: (v.workspaces ?? []).join("\n"),
    ...browserFormOf(v.browser),
    ...otherChatsFormOf(v.other_chats, isWright({ id })),
  };
}

/** The choice at a token number as it will be saved: blank with no number, and a first number starts at telling the owner. */
export function choiceOf(form: EditForm, key: "atLimit" | "browserAtLimit"): TokenLimitChoice | "" {
  if (form[key === "atLimit" ? "tokensPerDay" : "browserTokens"].trim() === "") return "";
  return form[key] === "wait" ? "wait" : "tell";
}

/** The form to start from: as opened, but a saved effort word no session can use (D197) starts cleared, listed as a change. */
export function startOf(opened: EditForm): EditForm {
  return opened.effort === "" || EFFORT_LEVELS.includes(opened.effort) ? opened : { ...opened, effort: "" };
}

/** A field held as a list whose order means nothing. */
function setOf(form: EditForm, key: EditKey): readonly string[] | undefined {
  if (key === "allowedTools") return toolsOf(form.allowedTools);
  if (key === "allowedBashPrefixes") return linesOf(form.allowedBashPrefixes);
  if (key === "never") return form.never;
  if (key === "workspaces") return linesOf(form.workspaces);
  if (key === "browserSites") return linesOf(form.browserSites);
  return undefined;
}

const PROSE: readonly EditKey[] = ["persona", "duties", "boundaries"];

function textOf(form: EditForm, key: Exclude<EditKey, "never">): string {
  if (key === "otherChats") return otherChatsReach(form);
  if (key === "atLimit" || key === "browserAtLimit") return choiceOf(form, key);
  return PROSE.includes(key) ? linesOf(form[key]).join("\n") : form[key].trim();
}

const minus = (a: readonly string[], b: readonly string[]): string[] => [...new Set(a)].filter((x) => !b.includes(x));

/** Permission modes from asking most to asking least, as the kernel ranks them (`kernel/src/agents/edit.ts`). */
export const MODES_NARROW_TO_WIDE: readonly string[] = Object.freeze(["plan", "dontAsk", "default", "acceptEdits", "auto"]);

export interface EditChange {
  readonly key: EditKey;
  readonly label: string;
  /** One value's old and new words; absent for a list or for wording. */
  readonly from?: string;
  readonly to?: string;
  readonly added?: readonly string[];
  readonly removed?: readonly string[];
  /** It gives the member more than it has: the kernel asks for a confirm. */
  readonly more: boolean;
}

/** A single value in the owner's words. */
export function valueText(key: EditKey, value: string): string {
  if (key === "atLimit" || key === "browserAtLimit") return value === "" ? "nothing" : choiceTitle(value as TokenLimitChoice, key === "browserAtLimit");
  if (key === "hue") return value.replace(/^crew-/, "");
  if (key === "effort") return value === "" ? "the model's default" : value;
  if (key === "tokensPerDay" || key === "sessionsAtOnce" || key === "delegationDepth") {
    const n = limitOf(value);
    return n === undefined ? (key === "delegationDepth" ? STUDIOS_STOP : "no limit") : typeof n === "number" ? countText(n) : n;
  }
  return value === "" ? "none" : value;
}

const BROWSER_KEYS = KEYS.filter((k) => k.startsWith("browser"));

/** What of the browser part is on the form: with the browser off nothing below it, and the sites only when they are the rule. */
const hidden = (key: EditKey, now: EditForm): boolean => (now.browserAccess === "off" ? BROWSER_KEYS.includes(key) && key !== "browserAccess" : key === "browserSites" && now.browserAccess !== "sites");

/** One of the browser's values in words; undefined for any other field. */
function browserText(key: EditKey, value: string, form: EditForm, models: readonly DetectedModel[]): string | undefined {
  if (key === "browserAccess") return BROWSER_ACCESS.find((a) => a.value === value)?.label;
  if (key === "browserModel") return value === "" ? "not set" : value === "same" ? `Same as ${form.displayName.trim() || "Wright"}` : value === "ask" ? "Ask me each time" : namedModel(models, chosenModel(value) ?? "").name || "none picked";
  const limit = BROWSER_LIMITS.find((l) => l.key === key);
  if (limit === undefined) return undefined;
  return value === "" ? "not set" : browserLimitProblem(value, limit.max) === undefined ? countText(Number(value)) : "needs a number";
}

/** What differs between the opened form and the form now, in the form's order. `nameOf`: an agent's name. `models` names the model for web pages as the form does. */
export function changesBetween(was: EditForm, now: EditForm, models: readonly DetectedModel[] = [], nameOf: (id: string) => string = (id) => id): EditChange[] {
  return KEYS.flatMap((key): EditChange[] => {
    if (hidden(key, now)) return [];
    const label = EDIT_LABELS[key];
    const [oldSet, newSet] = [setOf(was, key), setOf(now, key)];
    if (oldSet !== undefined && newSet !== undefined) {
      const added = minus(newSet, oldSet);
      const removed = minus(oldSet, newSet);
      return added.length + removed.length === 0 ? [] : [{ key, label, added, removed, more: key === "never" ? removed.length > 0 : added.length > 0 && (key !== "browserSites" || was.browserAccess === "sites") }];
    }
    const k = key as Exclude<EditKey, "never">;
    const [from, to] = [textOf(was, k), textOf(now, k)];
    if (from === to) return [];
    // The choice comes and goes with its number, which has its own row.
    if ((key === "atLimit" || key === "browserAtLimit") && (to === "" || (from === "" && to === "tell"))) return [];
    if (PROSE.includes(key)) return [{ key, label, more: false }];
    if (key === "otherChats") return [{ key, label, from: otherChatsWords(was, nameOf), to: otherChatsWords(now, nameOf), more: reachesMore(was, now) }];
    const more = key === "browserAccess" ? to !== "off" && from !== "public" : key === "permissionMode" && MODES_NARROW_TO_WIDE.indexOf(to) > MODES_NARROW_TO_WIDE.indexOf(from);
    return [{ key, label, from: browserText(key, from, was, models) ?? valueText(key, from), to: browserText(key, to, now, models) ?? valueText(key, to), more }];
  });
}

/** `now` with one field as it was opened. */
export function undo(was: EditForm, now: EditForm, key: EditKey): EditForm {
  return { ...now, [key]: was[key] };
}

/** What wording changed elsewhere says there now, for each text the owner had changed too. */
export type Elsewhere = Readonly<Partial<Record<EditKey, string>>>;

/**
 * The owner's changes laid over newer values. A field they didn't touch takes the new value. A list takes both sides:
 * what they added and what they took off, over the new list. Any other field both changed keeps the
 * owner's. A value's row shows the one it replaces; wording's row shows no text, so `elsewhere` holds what it replaces.
 */
export function rebase(was: EditForm, now: EditForm, fresh: EditForm): { readonly form: EditForm; readonly elsewhere: Elsewhere } {
  const start = startOf(fresh);
  const elsewhere: Partial<Record<EditKey, string>> = {};
  const form = changesBetween(was, now).reduce((f, c): EditForm => {
    const theirs = setOf(fresh, c.key);
    if (theirs !== undefined) {
      const { added = [], removed = [] } = c;
      const merged = [...minus(theirs, removed), ...minus(added, theirs)];
      return { ...f, [c.key]: c.key === "never" ? merged : merged.join(c.key === "allowedTools" ? ", " : "\n") };
    }
    const k = c.key as Exclude<EditKey, "never">;
    const text = textOf(fresh, k);
    if (PROSE.includes(k) && text !== textOf(was, k) && text !== textOf(now, k)) elsewhere[k] = text;
    return { ...f, [k]: now[k] };
  }, start);
  return { form, elsewhere };
}

/** `now` as it would be saved: without a picked level the picked model doesn't take. A pair as it was opened stays. */
export function withFittingEffort(was: EditForm, now: EditForm, takes: (model: string, effort: string) => boolean): EditForm {
  if (now.effort === "" || (now.model === was.model && now.effort === was.effort) || takes(now.model, now.effort)) return now;
  return { ...now, effort: "" };
}

/** The save's `changes`: only the fields that differ, as the kernel names them. */
export function changesBody(was: EditForm, now: EditForm): Record<string, unknown> {
  const keys = new Set(changesBetween(was, now).map((c) => c.key));
  const body: Record<string, unknown> = {};
  if (keys.has("displayName")) body.display_name = now.displayName.trim();
  if (keys.has("shape") || keys.has("hue")) body.avatar = { shape: now.shape, hue: now.hue };
  if (keys.has("persona")) body.persona = linesOf(now.persona).join("\n");
  if (keys.has("duties")) body.duties = linesOf(now.duties);
  if (keys.has("boundaries")) body.boundaries = linesOf(now.boundaries);
  if (keys.has("model")) body.model = now.model.trim();
  if (keys.has("effort")) body.effort = now.effort === "" ? null : now.effort;
  if (keys.has("permissionMode")) body.permission_mode = now.permissionMode;
  if (keys.has("allowedTools") || keys.has("allowedBashPrefixes")) body.tool_policy = { allowedTools: toolsOf(now.allowedTools), allowedBashPrefixes: linesOf(now.allowedBashPrefixes) };
  if (keys.has("never")) body.never = [...now.never];
  const limits: Record<string, unknown> = {};
  if (keys.has("tokensPerDay")) limits.tokens_per_day = limitOf(now.tokensPerDay) ?? null;
  if (keys.has("sessionsAtOnce")) limits.sessions_at_once = limitOf(now.sessionsAtOnce) ?? null;
  if (keys.has("delegationDepth")) limits.delegation_depth = limitOf(now.delegationDepth) ?? null;
  if (Object.keys(limits).length > 0) body.limits = limits;
  if (keys.has("workspaces")) body.workspaces = linesOf(now.workspaces);
  if (BROWSER_KEYS.some((k) => k !== "browserAtLimit" && keys.has(k))) body.browser = browserBody(was, now);
  if (keys.has("otherChats")) body.other_chats = otherChatsBody(now);
  return body;
}

/** Why a typed limit can't be saved, or undefined when it can. */
export function limitProblem(text: string): string | undefined {
  const n = limitOf(text);
  return n === undefined || (typeof n === "number" && n > 0) ? undefined : "A whole number, 1 or more";
}

const SHOWN_AT_ONCE: readonly EditKey[] = ["displayName", "shape", "hue"];

/** When saved changes take effect, in one or two sentences (the same words before and after Save). */
export function whenText(name: string, changes: readonly EditChange[], running: number): string {
  if (changes.every((c) => SHOWN_AT_ONCE.includes(c.key))) return "Shown everywhere as soon as you save.";
  if (changes.every((c) => c.key === "atLimit")) return "Counts as soon as you save.";
  // The browser's settings are read when a browser task starts, also by a session that already runs (D255).
  if (changes.every((c) => BROWSER_KEYS.includes(c.key))) return `Used from ${name}'s next browser task.`;
  const when = running === 0 ? `Used from ${name}'s next session.` : `${name}'s running ${running === 1 ? "session keeps what it" : "sessions keep what they"} started with. The next one uses these.`;
  return changes.some((c) => c.key === "model" || c.key === "effort") ? `${when} A playbook's run keeps the playbook's own model.` : when;
}

/** The never items a project's Manager can't have: its runs push and open the pull request (the kernel's `PAGE_RUN_NEEDS`). */
export const MANAGER_NEEDS: readonly string[] = Object.freeze(["git_push", "gh_pr_create", "gh_pr_edit", "gh_pr_comment"]);

/** The choices at the token numbers that changed, sent beside the changes: the kernel keeps them, not the settings file (D327). */
export function atLimitBody(was: EditForm, now: EditForm): { readonly at_limit?: { readonly tokens_per_day?: string; readonly browser_tokens?: string } } {
  const keys = new Set(changesBetween(was, now).map((c) => c.key));
  if (!keys.has("atLimit") && !keys.has("browserAtLimit")) return {};
  return { at_limit: { ...(keys.has("atLimit") ? { tokens_per_day: choiceOf(now, "atLimit") } : {}), ...(keys.has("browserAtLimit") ? { browser_tokens: choiceOf(now, "browserAtLimit") } : {}) } };
}
