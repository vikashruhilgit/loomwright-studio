// D194: the requirements the owner ticks on the Requirements tab, checked before a start. The page offers a tick only
// where one makes sense, but what it shows can be minutes old, so the kernel reads each item again: one that is gone,
// finished, not a requirement, in a run or waiting in the run queue starts nothing, and the owner hears which and why.
// All or nothing, as Loomwright's own add is: never a run of fewer items than the owner asked for, unsaid.
import { readBacklogPlans } from "../automate/run-history.js";
import { startItemPaths } from "../automate/run-flags.js";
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
}

/** The items the checkout's queued runs will start, by the plan doc each names. A removed or started run holds none here. */
export function waitingItems(store: Store, workspace: PickWorkspace): readonly WaitingItem[] {
  const here = resolvedPath(workspace.path);
  const queued = queuedRuns(store).filter((q) => q.kind === "backlog" && q.backlog !== null && resolvedPath(q.checkout) === here);
  if (queued.length === 0) return [];
  const plans = readBacklogPlans(workspace.path, [], metaReadOf(store.dataDir, workspace).read);
  return queued.flatMap((q) => {
    const plan = plans.find((p) => p.kind === "plan" && resolve(workspace.path, p.path) === q.backlog);
    return plan === undefined ? [] : startItemPaths(plan.items).map((path) => ({ path, queue_id: q.queue_id }));
  });
}

/** Why `file` can't start, to follow its title; undefined when it can. */
function unreadyWhy(file: RequirementFile): string | undefined {
  const f = file.facts;
  if (f === undefined) return "could not be read";
  if (f.queued_in !== null) return `is already in the run ${f.queued_in}`;
  if (f.run_check === "done" || f.status === "done") return "is already done";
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
    if (waiting.has(path)) return [`${title} is already waiting to start in a queued run`];
    const why = unreadyWhy(file);
    return why === undefined ? [] : [`${title} ${why}`];
  });
  if (problems.length === 0) return undefined;
  const more = problems.length - 1;
  return { error: "items_not_ready", message: `${problems[0] as string}${more === 0 ? "" : `, and ${more} more of these can't start either`}. Nothing started.` };
}
