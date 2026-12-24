// The Edit form's view model (D198): the opened values as form text, what changed since, and the save's body. Plain
// TypeScript: no React, no DOM. What a change gives a member is decided by the kernel (`POST /agents/:id/edit` answers
// `confirm_required` with it); `more` here only marks the row and the button before that.
import type { AgentEditValues } from "../../api/contract";
import { countText } from "../../components/format";
import { type CharterForm, limitOf, linesOf, toolsOf } from "./model";
import { EFFORT_LEVELS } from "./pickers";

export type EditKey = Exclude<keyof CharterForm, "id">;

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
  sessionsAtOnce: "Sessions at once",
  delegationDepth: "Delegation depth",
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
  ["workspaces", "workspaces"],
];

/** The form's field for a refusal's; undefined when it names none of them. */
export function fieldKey(field: string | undefined): EditKey | undefined {
  return WIRE_FIELDS.find(([prefix]) => field === prefix || field?.startsWith(`${prefix}.`) === true)?.[1];
}

const limitText = (n: number | null): string => (n === null ? "" : String(n));

/** The opened values as the form holds them. */
export function formOf(id: string, v: AgentEditValues): CharterForm {
  return {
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
  };
}

/** The form to start from: as opened, but a saved effort word no session can use (D197) starts cleared, listed as a change. */
export function startOf(opened: CharterForm): CharterForm {
  return opened.effort === "" || EFFORT_LEVELS.includes(opened.effort) ? opened : { ...opened, effort: "" };
}

/** A field held as a list whose order means nothing. */
function setOf(form: CharterForm, key: EditKey): readonly string[] | undefined {
  if (key === "allowedTools") return toolsOf(form.allowedTools);
  if (key === "allowedBashPrefixes") return linesOf(form.allowedBashPrefixes);
  if (key === "never") return form.never;
  if (key === "workspaces") return linesOf(form.workspaces);
  return undefined;
}

const PROSE: readonly EditKey[] = ["persona", "duties", "boundaries"];

function textOf(form: CharterForm, key: Exclude<EditKey, "never">): string {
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
  if (key === "hue") return value.replace(/^crew-/, "");
  if (key === "effort") return value === "" ? "the model's default" : value;
  if (key === "tokensPerDay" || key === "sessionsAtOnce" || key === "delegationDepth") {
    const n = limitOf(value);
    return n === undefined ? "no limit" : typeof n === "number" ? countText(n) : n;
  }
  return value === "" ? "none" : value;
}

/** What differs between the opened form and the form now, in the form's order. */
export function changesBetween(was: CharterForm, now: CharterForm): EditChange[] {
  return KEYS.flatMap((key): EditChange[] => {
    const label = EDIT_LABELS[key];
    const [oldSet, newSet] = [setOf(was, key), setOf(now, key)];
    if (oldSet !== undefined && newSet !== undefined) {
      const added = minus(newSet, oldSet);
      const removed = minus(oldSet, newSet);
      return added.length + removed.length === 0 ? [] : [{ key, label, added, removed, more: key === "never" ? removed.length > 0 : added.length > 0 }];
    }
    const k = key as Exclude<EditKey, "never">;
    const [from, to] = [textOf(was, k), textOf(now, k)];
    if (from === to) return [];
    if (PROSE.includes(key)) return [{ key, label, more: false }];
    const more = key === "permissionMode" && MODES_NARROW_TO_WIDE.indexOf(to) > MODES_NARROW_TO_WIDE.indexOf(from);
    return [{ key, label, from: valueText(key, from), to: valueText(key, to), more }];
  });
}

/** `now` with one field as it was opened. */
export function undo(was: CharterForm, now: CharterForm, key: EditKey): CharterForm {
  return { ...now, [key]: was[key] };
}

/** What wording changed elsewhere says there now, for each text the owner had changed too. */
export type Elsewhere = Readonly<Partial<Record<EditKey, string>>>;

/**
 * The owner's changes laid over newer values. A field they didn't touch takes the new value. A list takes both sides:
 * what they added and what they took off, over the new list. Any other field both changed keeps the
 * owner's. A value's row shows the one it replaces; wording's row shows no text, so `elsewhere` holds what it replaces.
 */
export function rebase(was: CharterForm, now: CharterForm, fresh: CharterForm): { readonly form: CharterForm; readonly elsewhere: Elsewhere } {
  const start = startOf(fresh);
  const elsewhere: Partial<Record<EditKey, string>> = {};
  const form = changesBetween(was, now).reduce((f, c): CharterForm => {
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
export function withFittingEffort(was: CharterForm, now: CharterForm, takes: (model: string, effort: string) => boolean): CharterForm {
  if (now.effort === "" || (now.model === was.model && now.effort === was.effort) || takes(now.model, now.effort)) return now;
  return { ...now, effort: "" };
}

/** The save's `changes`: only the fields that differ, as the kernel names them. */
export function changesBody(was: CharterForm, now: CharterForm): Record<string, unknown> {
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
  const when = running === 0 ? `Used from ${name}'s next session.` : `${name}'s running ${running === 1 ? "session keeps what it" : "sessions keep what they"} started with. The next one uses these.`;
  return changes.some((c) => c.key === "model" || c.key === "effort") ? `${when} A playbook's run keeps the playbook's own model.` : when;
}

/** The never items a project's Manager can't have: its runs push and open the pull request (the kernel's `PAGE_RUN_NEEDS`). */
export const MANAGER_NEEDS: readonly string[] = Object.freeze(["git_push", "gh_pr_create", "gh_pr_edit", "gh_pr_comment"]);
