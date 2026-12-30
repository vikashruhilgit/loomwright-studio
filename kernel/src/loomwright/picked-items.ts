// D194: the requirements the owner ticks on the Requirements tab, checked before a start. The page offers a tick only
// where one makes sense, but what it shows can be minutes old, so the kernel reads each item again: one that is gone,
// finished, not a requirement, in a run or waiting in the run queue starts nothing, and the owner hears which and why.
// All or nothing, as Loomwright's own add is: never a run of fewer items than the owner asked for, unsaid.
//
// D293: a start from a plan asks the same question of each of the plan's items (`placeOf`), but starts the ones that can
// start and says which it left out and where they are (`planReadiness`, `leftOutWords`).
import { readBacklogPlans, readItemFacts } from "../automate/run-history.js";
import { openItemCount, startItemPaths } from "../automate/run-flags.js";
import { MAX_PICKED } from "../automate/picked-list.js";
import { queuedRuns } from "../automate/run-queue.js";
import { resolvedPath } from "../protected-paths.js";
import { resolve } from "node:path";
import type { Store } from "../store/store.js";
import { metaReadOf } from "./meta-mirror.js";
import { isPlanDoc, isRequirementPath, requirementsView } from "./requirements.js";
import type { RequirementFile } from "./requirements.js";

interface PickWorkspace {
  readonly id: number;
  readonly path: string;
  readonly repo?: string | null;
}

/** A path a plan doc's checklist line can carry: no space, no `#` that would read as a comment. */
const LISTABLE = /^[A-Za-z0-9._/@=+,%-]+$/;

/** The start body's `items` as the kernel runs them, each once, in file order (a folder's items are numbered in the order they build); or why not. */
export function pickedItems(raw: unknown): readonly string[] | string {
  if (!Array.isArray(raw) || raw.length === 0) return "items must be a list of requirement files, at least one";
  if (raw.length > MAX_PICKED) return `at most ${MAX_PICKED} requirements in one start`;
  for (const i of raw as readonly unknown[]) {
    if (typeof i !== "string" || !isRequirementPath(i)) return "each item must be a requirement file's path";
    if (!LISTABLE.test(i)) return `${JSON.stringify(i.slice(0, 200))} has a space or a sign in its file name that a run's list can't carry; rename the file first`;
  }
  return [...new Set(raw as readonly string[])].sort();
}

/** One item that waits in a queued run of this checkout. */
export interface WaitingItem {
  readonly path: string;
  readonly queue_id: number;
  /** D295: the title of the plan the queued run works through. */
  readonly title: string;
}

/** The items the checkout's queued runs will start, by the plan doc each names. A removed or started run holds none here. */
export function waitingItems(store: Store, workspace: PickWorkspace): readonly WaitingItem[] {
  const here = resolvedPath(workspace.path);
  const queued = queuedRuns(store).filter((q) => q.kind === "backlog" && q.backlog !== null && resolvedPath(q.checkout) === here);
  if (queued.length === 0) return [];
  const plans = readBacklogPlans(workspace.path, [], metaReadOf(store.dataDir, workspace).read);
  return queued.flatMap((q) => {
    const plan = plans.find((p) => p.kind === "plan" && resolve(workspace.path, p.path) === q.backlog);
    return plan === undefined ? [] : startItemPaths(plan.items).map((path) => ({ path, queue_id: q.queue_id, title: plan.title }));
  });
}

/** Where an item is when a start must not take it: in an unfinished run, waiting in a queued one, or finished. */
export type ItemPlace = { readonly in: "run"; readonly run_id: string } | { readonly in: "queue"; readonly queue_id: number } | { readonly in: "done" };

/** The one check behind ticks and plans: where an item already is, or undefined when nothing has it. Pure. */
export function placeOf(facts: { readonly queued_in?: string | null; readonly run_check?: string | null; readonly status?: string | null }, queueId: number | undefined): ItemPlace | undefined {
  if (queueId !== undefined) return { in: "queue", queue_id: queueId };
  if (facts.queued_in !== undefined && facts.queued_in !== null) return { in: "run", run_id: facts.queued_in };
  return facts.run_check === "done" || facts.status === "done" ? { in: "done" } : undefined;
}

/** `ItemPlace` to follow a ticked item's title. */
function placeWords(place: ItemPlace): string {
  if (place.in === "queue") return "is already waiting to start in a queued run";
  return place.in === "run" ? `is already in the run ${place.run_id}` : "is already done";
}

/** Why `file` can't start, to follow its title; undefined when it can. */
function unreadyWhy(file: RequirementFile, queueId: number | undefined): string | undefined {
  const place = placeOf(file.facts ?? {}, queueId);
  if (place !== undefined) return placeWords(place);
  const f = file.facts;
  if (f === undefined) return "could not be read";
  if (f.note) return "is a note, not work a run can do";
  if (f.status === null || f.status === "open") return undefined;
  if (f.status === "unknown") return "has a status line Loomwright can't read";
  return f.status === "brief_shipped" ? "has a brief marked shipped, with no merged PR to show for it" : `is ${f.status}`;
}

/** Why these picked items can't start now, naming the first in the way; undefined when every one can. */
export function pickRefusal(store: Store, workspace: PickWorkspace, picked: readonly string[]): { readonly error: "items_not_ready"; readonly message: string } | undefined {
  const view = requirementsView(store, { ...workspace, repo: workspace.repo ?? null });
  const ready = new Map(view.requirements.map((f) => [f.path, f]));
  const drafts = new Map([...view.proposed, ...view.drafts].map((f) => [f.path, f]));
  const waiting = new Map(waitingItems(store, workspace).map((w) => [w.path, w.queue_id]));
  const problems = picked.flatMap((path) => {
    const file = ready.get(path);
    const title = `"${(file ?? drafts.get(path))?.title ?? path}"`;
    if (isPlanDoc(path)) return [`${title} is a plan, not one requirement`];
    if (file === undefined) return [`${title} ${drafts.has(path) ? "is a draft, not a published requirement" : "is no longer in this project"}`];
    const why = unreadyWhy(file, waiting.get(path));
    return why === undefined ? [] : [`${title} ${why}`];
  });
  if (problems.length === 0) return undefined;
  const more = problems.length - 1;
  return { error: "items_not_ready", message: `${problems[0] as string}${more === 0 ? "" : `, and ${more} more of these can't start either`}. Nothing started.` };
}

// ---- D293: a start from a plan -------------------------------------------------------------------------------------

/** One plan item a start leaves out: its title as the Requirements tab shows it, and where it is. */
export interface LeftOut {
  readonly path: string;
  readonly title: string;
  readonly place: ItemPlace;
}

/** A plan's items split for a start. */
export interface PlanReadiness {
  /** The items the start takes, in plan order. */
  readonly start: readonly string[];
  /** The unticked items it leaves out, in plan order. */
  readonly left_out: readonly LeftOut[];
  /**
   * Whether the run must read a list of `start` instead of the plan doc: Loomwright takes every line of a plan that is
   * neither ticked nor stamped done, so an item that another run holds would come along.
   */
  readonly needs_list: boolean;
}

/**
 * What a start from a plan with `items` takes now. `queue`: also leave out what waits in a queued run, except the queued
 * run `except` (this start's own, when its join is tried again). A queued run whose turn has come passes no `queue`: it
 * goes first, and the runs behind it are checked at their own turn.
 */
export function planReadiness(store: Store, workspace: PickWorkspace, items: readonly { readonly path: string; readonly checked: boolean }[], opts: { readonly queue: boolean; readonly except?: number }): PlanReadiness {
  const paths = [...new Set(items.filter((i) => !i.checked).map((i) => i.path))];
  const facts = readItemFacts(workspace.path, paths, metaReadOf(store.dataDir, workspace).read);
  const waiting = new Map(opts.queue ? waitingItems(store, workspace).filter((w) => w.queue_id !== opts.except).map((w) => [w.path, w.queue_id]) : []);
  const start: string[] = [];
  const out: { path: string; place: ItemPlace }[] = [];
  let needsList = false;
  for (const path of paths) {
    const f = facts(path);
    // Abandoned in its own file: Loomwright and the page both count it as finished with, so it is nobody's to name.
    const place = f.status === "abandoned" ? undefined : placeOf(f, waiting.get(path));
    if (place !== undefined) {
      out.push({ path, place });
      if (place.in !== "done" || f.status !== "done") needsList = true;
    } else if (openItemCount([{ checked: false, status: f.status }]) === 1) start.push(path);
  }
  if (out.length === 0) return { start, left_out: [], needs_list: false };
  const view = requirementsView(store, { ...workspace, repo: workspace.repo ?? null });
  const titles = new Map([...view.requirements, ...view.proposed, ...view.drafts].map((f) => [f.path, f.title]));
  return { start, left_out: out.map((o) => ({ ...o, title: titles.get(o.path) ?? o.path })), needs_list: needsList && start.length > 0 };
}

/** The most titles one group names, and the longest a title may be there. */
const MAX_NAMED = 3;
const MAX_NAMED_TITLE = 80;

/** `"A", "B" and 2 more`. */
function namesOf(items: readonly LeftOut[]): string {
  const named = items.slice(0, items.length > MAX_NAMED ? MAX_NAMED - 1 : MAX_NAMED).map((i) => {
    const title = i.title.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim();
    return `"${title.length > MAX_NAMED_TITLE ? `${title.slice(0, MAX_NAMED_TITLE - 1)}…` : title}"`;
  });
  if (items.length > MAX_NAMED) return `${named.join(", ")} and ${items.length - named.length} more`;
  return named.length < 2 ? named.join("") : `${named.slice(0, -1).join(", ")} and ${named[named.length - 1] as string}`;
}

/** Where `items` are, a sentence for each place: `In the run X: "A" and "B". Waiting in a queued run: "C". Already done: "D".` */
function placesOf(items: readonly LeftOut[]): string {
  const groups = new Map<string, LeftOut[]>();
  for (const i of items) {
    const at = i.place.in === "run" ? `In the run ${i.place.run_id}` : i.place.in === "queue" ? "Waiting in a queued run" : "Already done";
    groups.set(at, [...(groups.get(at) ?? []), i]);
  }
  // What is finished comes last: the owner looks for what is somewhere else.
  const order = [...groups].sort(([a], [b]) => Number(a === "Already done") - Number(b === "Already done"));
  return order.map(([at, list]) => `${at}: ${namesOf(list)}.`).join(" ");
}

/** What a start left out, for the owner; undefined when nothing was. */
export function leftOutWords(items: readonly LeftOut[]): string | undefined {
  return items.length === 0 ? undefined : `Left out ${items.length} ${items.length === 1 ? "item" : "items"}. ${placesOf(items)}`;
}

/** Why a plan with nothing left to take starts nothing. */
export function nothingLeftWords(items: readonly LeftOut[]): string {
  return items.length === 0 ? "Every item of this plan is done or abandoned. Nothing started." : `This plan has nothing left to start. ${placesOf(items)}`;
}
