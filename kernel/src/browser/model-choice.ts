// Which model reads the pages of one browser task (D230, step 5), and who chose it. The owner's table:
//
//   saved setting      | the owner names one | the session wants another | nobody says
//   same as the member | the owner's         | may pick it               | the session's own
//   a chosen model     | the owner's         | must ask first            | the chosen one
//   ask each time      | the owner's         | may suggest it            | must ask first
//
// - "The owner names one" is found in the message itself, never taken from a session: a session can be mistaken, or fooled
//   by something it read. Only what was typed in Studio's chat counts (`typedMessageOf`).
// - When in doubt it is not a naming, and the saved setting applies: two models, a "not" before it, or a model the
//   task is about ("what does Haiku cost?").
// - A session never picks Haiku by itself: a page that hides instructions is likelier to trick it.
import { isOwnerSource } from "../brain/context.js";
import { ownPayloadOf } from "../brain/place.js";
import type { ModelRow } from "../detect/models.js";
import type { Store } from "../store/store.js";
import type { BrowserSettings } from "./settings.js";

export type ModelChooser = "owner" | "session" | "setting" | "member";
export type ModelChoice =
  | { readonly ok: true; readonly model: string; readonly by: ModelChooser }
  /** The owner answers a card first. `suggested`: what the session wants. `saved`: what applies without it. `running`: what the member itself runs on. */
  | { readonly ok: false; readonly error: "ask_model"; readonly suggested: string | null; readonly saved: string | null; readonly running: string }
  | { readonly ok: false; readonly error: "model_unknown" | "haiku_not_by_session"; readonly model: string };

type Rows = readonly Pick<ModelRow, "value" | "resolved">[];
interface Name {
  readonly family: string;
  /** `5.6`, or undefined when it says none. */
  readonly version: string | undefined;
}

/** `claude-opus-5-6`, `opus` and `opus[1m]` as a family and a version. */
function nameOf(id: string): Name | undefined {
  const m = /^(?:claude-)?([a-z]+)(?:-(\d{1,2})(?:-(\d{1,2}))?)?(?:-\d{8})?(?:\[1m\])?$/i.exec(id);
  if (m?.[1] === undefined || /^(default|claude)$/i.test(m[1])) return undefined;
  return { family: m[1].toLowerCase(), version: m[2] === undefined ? undefined : m[3] === undefined ? m[2] : `${m[2]}.${m[3]}` };
}
const rowOf = (rows: Rows, model: string): Rows[number] | undefined => rows.find((r) => r.value === model || r.resolved === model);
/** What `model` is, by the id it leads to when the list says. */
const known = (rows: Rows, model: string): Name | undefined => nameOf(rowOf(rows, model)?.resolved ?? model);
/** What the owner calls it: "Sonnet 5.6". Undefined for one that no name can be made of, as `default`. */
export function modelNameOf(rows: readonly Pick<ModelRow, "value" | "resolved">[], model: string): string | undefined {
  const name = known(rows, model);
  return name === undefined ? undefined : `${name.family.charAt(0).toUpperCase()}${name.family.slice(1)}${name.version === undefined ? "" : ` ${name.version}`}`;
}
/** Whether its name alone says what it is, for one the list doesn't resolve. */
const plain = (model: string): boolean => /^(?:claude-|(?:opus|sonnet|haiku|fable)\b)/i.test(model);
/** Whether two names lead to one model. An alias the list doesn't resolve is only ever itself. */
function same(rows: Rows, a: string, b: string): boolean {
  const id = (model: string): string => rowOf(rows, model)?.resolved ?? model;
  return a === b || id(a) === id(b);
}

/** The words of a choice: "Opus" by itself can be what the task is about. */
const CHOSEN_BEFORE = /(?:\b(?:use|using|with|via|switch to|change to|(?:run|running|do|read|this|it) on)\s+(?:claude[ -])?)$/i;
const CHOSEN_AFTER = /^\s+(?:please|for (?:this|it)|this time)\b/i;
const REFUSED = /(?:\bnot|n[’']t|\bnever|\bwithout|\bavoid|\bno|\binstead of|\brather than|\bexcept)\b[^.,;!?\n]{0,20}$/i;
const LISTED = /(?:\bor|\band|[,/])\s*(?:claude[ -])?$/i;

/** The one model the owner's words choose, or undefined when they choose none, or could mean more than one. */
export function namedIn(text: string, families: readonly string[]): Name | undefined {
  const words = families.filter((f) => /^[a-z]+$/.test(f)).join("|");
  if (words === "") return undefined;
  const chosen: Name[] = [];
  const listed: Name[] = [];
  for (const m of text.matchAll(new RegExp(`\\b(${words})(?:[ -](\\d{1,2})(?:[.-](\\d{1,2}))?)?(?!\\w)`, "gi"))) {
    const before = text.slice(Math.max(0, m.index - 40), m.index);
    if (REFUSED.test(before)) continue;
    const name = { family: (m[1] as string).toLowerCase(), version: m[2] === undefined ? undefined : m[3] === undefined ? m[2] : `${m[2]}.${m[3]}` };
    if (CHOSEN_BEFORE.test(before) || CHOSEN_AFTER.test(text.slice(m.index + m[0].length))) chosen.push(name);
    else if (LISTED.test(before)) listed.push(name);
  }
  // "Use Opus … with Opus 5.6" is one model. "Use Opus or Sonnet" is none.
  const all = chosen.length === 0 ? [] : [...chosen, ...listed];
  const versions = new Set(all.flatMap((n) => n.version ?? []));
  if (new Set(all.map((n) => n.family)).size !== 1 || versions.size > 1) return undefined;
  return chosen.find((n) => n.version !== undefined) ?? chosen[0];
}

export interface ModelQuestion {
  readonly setting: NonNullable<BrowserSettings["model"]>;
  /** The model the member's session runs on. */
  readonly running: string;
  /** What the session asks for, if it does. Its own wish, whatever it says about the owner. */
  readonly wanted: string | undefined;
  /** The message the owner typed, when the session answers one. */
  readonly typed: string | undefined;
  /** The models Studio was offered (`../detect/models.ts`). */
  readonly models: Rows;
}

export function chooseModel({ setting, running, wanted, typed, models }: ModelQuestion): ModelChoice {
  const chosen = typeof setting === "object" ? setting.use : undefined;
  // In the order a bare "Opus" is read: the member's own, the saved one, then the list's.
  const all = [running, ...(chosen === undefined ? [] : [chosen]), ...models.map((r) => r.value)];
  const families = [...new Set(all.flatMap((m) => known(models, m)?.family ?? []))];
  const said = typed === undefined ? undefined : namedIn(typed, families);
  if (said !== undefined) {
    const model = all.find((m) => {
      const name = known(models, m);
      return name?.family === said.family && (said.version === undefined || name.version === said.version);
    });
    return model === undefined ? { ok: false, error: "model_unknown", model: `${said.family} ${said.version ?? ""}`.trim() } : { ok: true, model, by: "owner" };
  }

  const saved = chosen ?? (setting === "same" ? running : null);
  const wish = wanted === undefined || (saved !== null && same(models, wanted, saved)) ? undefined : wanted;
  if (wish !== undefined) {
    const name = known(models, wish);
    // One Studio can't place could be Haiku under another name.
    const listed = rowOf(models, wish);
    if (name === undefined || (listed === undefined ? !same(models, wish, running) : listed.resolved === null && !plain(wish))) return { ok: false, error: "model_unknown", model: wish };
    if (setting === "same") return name.family === "haiku" ? { ok: false, error: "haiku_not_by_session", model: wish } : { ok: true, model: wish, by: "session" };
  }
  if (saved === null || wish !== undefined) return { ok: false, error: "ask_model", suggested: wish ?? null, saved, running };
  return { ok: true, model: saved, by: chosen === undefined ? "member" : "setting" };
}

/**
 * The message session `id` answers, when it is marked as typed by the owner in Studio's chat (`typedMark`). Not one that
 * was spoken (words are misheard), sent from the command line or by a session, passed on by another member, written by
 * the kernel, or without the mark for any other reason.
 */
export function typedMessageOf(store: Store, session: number, agent: string): string | undefined {
  const row = store.prepare<[number, string], { queue_id: number; source: string; text: string }>("SELECT queue_id, source, text FROM brain_messages WHERE session_id = ? AND agent = ? ORDER BY id DESC LIMIT 1").get(session, agent);
  if (row === undefined || !isOwnerSource(row.source)) return undefined;
  return ownPayloadOf(store, row)?.typed === true ? row.text : undefined;
}
