// D193: the one shared list of a project's requirements, read by the Requirements tab and the Runs tab, so the two
// always show the same items and the same counts. Every row `itemLists` joins lands in exactly one group, and every
// item still to do has a place: in a run, ready to start, or waiting with a reason. Nothing is dropped and no state is
// made up: each comes from `readItem` (the board, a run's check-off, the item's own file), and "looks already built" is
// a warning that names its evidence, never a state (invariant 4). Pure: no React, no fetch.
import type { LaneRunView, RequirementFacts, RequirementsResponse } from "../../api/contract";
import { safe } from "../settings/model";
import { putOffWords } from "./lane-tries";
import { laneStanding } from "./lane-states";
import { type BacklogView, type ItemEvidence, type PlanItemSettledBy, matchesSearch, readItem, runIdOf, stateWords } from "./model";
import { type ItemRow, itemLists, rowMatches } from "./requirement-items";

export type ItemGroup = "todo" | "drafts" | "parked" | "done" | "notes";
/** Where an item still to do stands. */
export type TodoPlace = "ready" | "queued" | "blocked" | "in_run";

/** The quick filter, in order; To do opens first. */
export const ITEM_GROUPS: readonly { readonly id: ItemGroup; readonly label: string }[] = Object.freeze([
  { id: "todo", label: "To do" },
  { id: "drafts", label: "Drafts to decide" },
  { id: "parked", label: "Parked" },
  { id: "done", label: "Done and abandoned" },
  { id: "notes", label: "Plans and notes" },
]);

/** Why an open item looks built. `named`: a merged PR's own text says it builds this item. `match`: the board only lists PRs that might match. */
export interface BuiltSign {
  readonly how: "named" | "match";
  readonly prs: readonly number[];
}

export interface SharedItem extends ItemRow {
  readonly group: ItemGroup;
  /** Set only for an item still to do. */
  readonly place: TodoPlace | null;
  readonly state: string | null;
  readonly settledBy: PlanItemSettledBy | null;
  /** The run that holds it now, or (once done) the one that finished it; null when none is known. */
  readonly run: string | null;
  /** Why it waits, is parked or can't start, in plain words; null when there is nothing to say. */
  readonly why: string | null;
  readonly built: BuiltSign | null;
  /** The folder it is listed under: the first part of its name, or `""` for one directly in the requirement folder. */
  readonly folder: string;
}

export interface SharedItems {
  readonly all: readonly SharedItem[];
  /** The running run that takes added items now (the kernel's word, D194), or null. */
  readonly liveRun: string | null;
}

export type ItemFiles = Pick<RequirementsResponse, "requirements" | "plans" | "proposed" | "drafts"> & Partial<Pick<RequirementsResponse, "meta" | "start" | "waiting">>;

const folderOf = (key: string): string => (key.includes("/") ? key.slice(0, key.indexOf("/")) : "");

const evidenceOf = (facts: RequirementFacts | undefined, checked: boolean): ItemEvidence => ({ run_check: facts?.run_check ?? null, run_checked_in: facts?.run_checked_in ?? null, status: facts?.status ?? null, queued_in: facts?.queued_in ?? null, checked });

/** A parked item's own reason: its status line without the status itself ("## Status: parked (waits for x)"). */
function parkedReason(evidence: string): string | null {
  const m = /^(?:#+\s*)?Status:\s*parked\b[\s:(\u2014\u2013-]*(.*)$/i.exec(evidence.trim());
  const text = (m === null ? evidence.trim() : (m[1] as string).trim()).replace(/^\(|(?<=^[^(]*)\)$/g, "");
  return text === "" ? null : text;
}

/** What a file needs before a run takes it, in words. */
function lacksWords(lacks: RequirementFacts["lacks"]): string {
  const says = lacks.map((l) => (l === "touches" ? "which files it changes" : "what it waits for")).join(" or ");
  return `Doesn't say ${says}, so the running run won't take it. Discuss it to fill that in.`;
}

/** Why an open item that no run holds can't simply be started, or null when it can. */
function blockedWhy(row: ItemRow, state: string | null, ticked: boolean, liveRun: string | null, branchMode: boolean): string | null {
  if (ticked) return "A plan ticks it done, but its own file still says it is open. Check it before starting it again.";
  switch (state) {
    case "conflict":
      return `Loomwright's item list says a run finished it, but its own file disagrees.${row.board === null || row.board.evidence === "" ? "" : ` ${row.board.evidence}`}`;
    case "in_flight":
      return `${row.board?.lane == null ? "A run" : `Lane ${row.board.lane}`} was working on it when the item list was read.`;
    case "pr_open":
      return `${row.board?.pr == null ? "A PR" : `PR ${row.board.pr}`} for it was open when the item list was read.`;
    case "brief_shipped":
      return "Its brief is marked shipped, but nothing shows its PR merged. Check it before starting it again.";
    case "unknown":
      return "Loomwright can't read the status line in its file.";
    default:
  }
  if (row.file === null) return "It is in Loomwright's item list, but its file wasn't found.";
  if (branchMode && row.file.place === "checkout") return "Not published yet, so a run can't take it. Discuss it to publish it.";
  const lacks = row.file.facts?.lacks ?? [];
  return liveRun !== null && lacks.length > 0 ? lacksWords(lacks) : null;
}

/** A state no list below knows still has a place: it waits, under Loomwright's own word. */
const OPEN_WORDS: ReadonlySet<string> = new Set(["open", "conflict", "in_flight", "pr_open", "brief_shipped", "unknown"]);

/** The parallel run of this checkout that is live now: the one an item can be added to. */
export function liveRunOf(lanes: readonly Pick<LaneRunView, "parent_run_id" | "settled">[]): string | null {
  return lanes.find((l) => !l.settled)?.parent_run_id ?? null;
}

/**
 * Every requirement item once, in its group. `board` null: no usable board was read, so each row stands on the run files
 * and its own file. `lanes` is the checkout's lane runs (`GET …/lanes`).
 */
export function sharedItems(files: ItemFiles, board: Extract<BacklogView, { kind: "ok" }> | null, lanes: readonly Pick<LaneRunView, "parent_run_id" | "settled">[]): SharedItems {
  const lists = itemLists(files, board);
  const liveRun = files.start === undefined ? liveRunOf(lanes) : files.start?.how === "join" ? files.start.run_id : null;
  const waiting = new Set((files.waiting ?? []).map((w) => w.path));
  const branchMode = files.meta != null;
  const ticks = new Set([...files.plans, ...files.drafts].flatMap((f) => (f.plan_items ?? []).filter((i) => i.checked).map((i) => i.path)));
  const item = (row: ItemRow): SharedItem => {
    const facts = row.file?.facts;
    const isPlan = row.file?.plan_items !== undefined || lists.plans.includes(row);
    const { state, settledBy, open, place: held } = readItem(evidenceOf(facts, row.file !== null && ticks.has(row.file.path)), row.board?.state ?? null, row.board?.run ?? null);
    const base = { ...row, state, settledBy, folder: folderOf(row.key), built: null, why: null, place: null, run: null } as const;
    if (isPlan) return { ...base, group: "notes" };
    // An unfinished run still has it unchecked: it is that run's, whatever its file already says, as the run's card counts it.
    if (facts != null && facts.queued_in !== null) return { ...base, group: "todo", place: "in_run", run: facts.queued_in };
    if (facts?.note === true) return { ...base, group: "notes" };
    // No state at all still means open here: only a plan's own tick settles an item nobody else speaks of.
    if (!open && state !== null && !["parked", "proposed", "follow_up"].includes(state)) {
      return { ...base, group: "done", run: settledBy === "run" || row.board === null ? (facts?.run_checked_in ?? null) : row.board.run === null ? null : runIdOf(row.board.run) };
    }
    if (state === "parked") return { ...base, group: "parked", why: parkedReason(row.board?.evidence ?? "") };
    if (row.key.startsWith("proposed/") || state === "proposed" || state === "follow_up") return { ...base, group: "drafts" };
    // D194: a queued run holds it, so it is neither ready (a second start would run it twice) nor held back.
    if (row.file !== null && waiting.has(row.file.path)) return { ...base, group: "todo", place: "queued" };
    const why = blockedWhy(row, state, held === "ticked" || !open, liveRun, branchMode) ?? (state !== null && !OPEN_WORDS.has(state) ? `Loomwright calls it "${stateWords(state)}".` : null);
    const named = facts?.built_by ?? null;
    const candidates = row.board?.candidates ?? [];
    const built: BuiltSign | null = named !== null ? { how: "named", prs: [named.number] } : candidates.length > 0 ? { how: "match", prs: candidates } : null;
    return { ...base, group: "todo", place: why === null ? "ready" : "blocked", why, built };
  };
  return { all: [...lists.requirements, ...lists.drafts, ...lists.proposed, ...lists.plans].map(item), liveRun };
}

/** Whether every search term is in the item's row, its reason or its draft's origin. */
export function itemMatches(terms: readonly string[], i: SharedItem): boolean {
  return rowMatches(terms, i) || matchesSearch(terms, i.file?.title, i.key, i.why, i.run, i.state === null ? null : stateWords(i.state), i.file?.facts?.draft?.item_title, i.board?.evidence);
}

/** Whether ticking a folder ticks `i`: one that looks built is left for the owner to tick. */
export const tickedWithFolder = (i: SharedItem): boolean => i.built === null;

/** The items of one place still to do. */
export const placed = (items: readonly SharedItem[], place: TodoPlace): readonly SharedItem[] => items.filter((i) => i.place === place);

/** `items` by folder, the folder with the most first; items directly in the requirement folder last. */
export function byFolder(items: readonly SharedItem[]): readonly { readonly folder: string; readonly items: readonly SharedItem[] }[] {
  const map = new Map<string, SharedItem[]>();
  for (const i of items) {
    const list = map.get(i.folder);
    if (list === undefined) map.set(i.folder, [i]);
    else list.push(i);
  }
  return [...map.entries()].map(([folder, list]) => ({ folder, items: list })).sort((a, b) => Number(a.folder === "") - Number(b.folder === "") || b.items.length - a.items.length || (a.folder < b.folder ? -1 : 1));
}

export const folderWords = (folder: string): string => (folder === "" ? "No folder" : safe(folder));
export const itemCount = (n: number): string => `${n} ${n === 1 ? "item" : "items"}`;

/** A file's title for a row: without a dismissed finding's opening words or markdown's code ticks. */
export const plainTitle = (title: string): string => title.replace(/^Dismissed findings?(?: below the tracking threshold)?:\s*/i, "").replace(/`([^`]+)`/g, "$1");

/** An item's title as its file gives it (`plainTitle`), else its name. */
export const itemTitle = (i: Pick<ItemRow, "file" | "key">): string => (i.file === null ? i.key : plainTitle(i.file.title));

/** The warning on an item that looks built, after its PRs, which the row links: the evidence and what it means. Never "done". */
export function builtWords(how: BuiltSign["how"]): string {
  return how === "named" ? " is merged and says it builds this, so a run may find nothing left to do." : " might have built this: only a branch name or title matches.";
}

/** What "Check it" puts in the conversation's first message, for the owner to read, change and send. */
export function builtQuestion(sign: BuiltSign): string {
  const prs = sign.prs.map((n) => `PR ${n}`).join(", ");
  return `Is this already built? ${prs} may have built it. Compare the code on the main branch with what this requirement asks for, and tell me what is done and what is still missing. Don't change or publish anything yet.`;
}

// ---- An item in a run ------------------------------------------------------------------------------------------------

export interface RunItemWords {
  readonly badge: "Working" | "Needs you" | "Finishing" | "Waiting";
  readonly why: string;
  readonly pr: string | null;
}

const FINISHING: ReadonlySet<string> = new Set(["closing", "done", "merged"]);
const WORKING: ReadonlySet<string> = new Set(["running", "created", "resuming", "answer_pending"]);

/** What a run is doing about one of its items, from its lanes and Loomwright's last lane fill. */
export function runItemWords(path: string, runId: string, lanes: readonly Pick<LaneRunView, "parent_run_id" | "lanes" | "fill">[]): RunItemWords {
  const run = lanes.find((l) => l.parent_run_id === runId);
  const lane = [...(run?.lanes ?? [])].reverse().find((l) => l.item === path);
  if (lane !== undefined && lane.put_off === undefined) {
    const state = laneStanding(lane.state);
    const at = `lane ${safe(lane.lane)}`;
    if (lane.questions > 0 || state === "awaiting_input") return { badge: "Needs you", why: `Asks you a question in ${at}`, pr: lane.pr };
    if (FINISHING.has(state)) return { badge: "Finishing", why: `Merged. ${at.charAt(0).toUpperCase()}${at.slice(1)} is being closed out`, pr: lane.pr };
    if (WORKING.has(state)) return { badge: "Working", why: `Working in ${at}${lane.pr === null ? ", no PR yet" : ""}`, pr: lane.pr };
    if (state === "awaiting_merge") return { badge: "Waiting", why: `Built in ${at}. Its PR waits to be merged`, pr: lane.pr };
    return { badge: "Waiting", why: `${safe(state.replace(/_/g, " "))} in ${at}${lane.reason === null ? "" : `: ${safe(lane.reason)}`}`, pr: lane.pr };
  }
  if (lane?.put_off !== undefined) return { badge: "Waiting", why: `${putOffWords(lane.put_off)}. ${safe(lane.put_off.reason)}`, pr: null };
  const slot = (run?.fill?.slots ?? []).find((s) => s.item === path);
  return { badge: "Waiting", why: slot === undefined ? "Next in the queue. It starts when a lane is free" : safe(slot.text), pr: null };
}

const RUN_ORDER: readonly RunItemWords["badge"][] = ["Needs you", "Working", "Finishing", "Waiting"];

/** One run's items, what needs the owner first, then the ones at work, as the run's card orders its lanes. */
export function runItemOrder(items: readonly SharedItem[], runId: string, lanes: Parameters<typeof runItemWords>[2]): readonly SharedItem[] {
  const rank = new Map(items.map((i) => [i, RUN_ORDER.indexOf(runItemWords(i.file?.path ?? i.key, runId, lanes).badge)]));
  return [...items].sort((a, b) => (rank.get(a) as number) - (rank.get(b) as number));
}

// ---- Drafts, done, notes ---------------------------------------------------------------------------------------------

export interface DraftGroup {
  readonly id: string;
  readonly title: string;
  readonly pr: number | null;
  readonly items: readonly SharedItem[];
}

/** Drafts by the requirement whose review found them, the largest first; the ones written by hand last. */
export function draftGroups(items: readonly SharedItem[]): readonly DraftGroup[] {
  const map = new Map<string, SharedItem[]>();
  for (const i of items) {
    const id = i.file?.facts?.draft?.item ?? "";
    map.set(id, [...(map.get(id) ?? []), i]);
  }
  return [...map.entries()]
    .map(([id, list]) => {
      const prs = new Set(list.map((i) => i.file?.facts?.draft?.pr ?? null));
      const name = list[0]?.file?.facts?.draft?.item_title ?? id.replace(/^\.supervisor\/requirements\//, "").replace(/\.md$/, "");
      return { id, title: id === "" ? "Ideas and proposals written by hand" : `From: ${name}`, pr: prs.size === 1 ? ([...prs][0] ?? null) : null, items: list };
    })
    .sort((a, b) => Number(a.id === "") - Number(b.id === "") || b.items.length - a.items.length || (a.title < b.title ? -1 : 1));
}

/** A draft its run asks the owner about first (`dismissed-decide`), so it is not decided here. */
export const askedByRun = (i: SharedItem): boolean => i.file?.facts?.draft?.decision?.startsWith("undecided") === true;

/** D195: whether a draft can be sent to the product owner here: it has a file, and no run asks about it first. */
export const sendable = (i: SharedItem): boolean => i.group === "drafts" && i.file !== null && i.file.path.startsWith(".supervisor/requirements/proposed/") && !askedByRun(i);

/** The most drafts one conversation takes (`MAX_THREAD_DRAFTS` in the kernel, which decides). */
export const MAX_SENT_DRAFTS = 40;

/** "1 draft" / "3 drafts". */
export const draftCount = (n: number): string => `${n} ${n === 1 ? "draft" : "drafts"}`;

/** Done items, the ones that finished since the board was read first, then the newest PR, then the newest name. */
export function doneOrder(items: readonly SharedItem[]): readonly SharedItem[] {
  const rank = (i: SharedItem): number => (i.settledBy !== null ? 0 : 1);
  return [...items].sort((a, b) => rank(a) - rank(b) || (b.board?.prNumber ?? 0) - (a.board?.prNumber ?? 0) || (a.key < b.key ? 1 : a.key > b.key ? -1 : 0));
}

/** How a settled item reads. */
export function doneWords(i: SharedItem): { readonly badge: string; readonly why: string | null } {
  // D195: a draft closed because a requirement covers it (the reason `backlog-stamp` was given) was not given up.
  const became = i.state === "abandoned" ? /ABANDONED \(Became \.supervisor\/requirements\/([^\s)]+\.md)\)/.exec(i.board?.evidence ?? "")?.[1] : undefined;
  if (became !== undefined) return { badge: "Now a requirement", why: `Became ${became}` };
  const badge = i.state === "abandoned" ? "Abandoned" : i.state === "merged_unstamped" ? "Merged" : "Done";
  if (i.state === "merged_unstamped") return { badge, why: "Merged, but its file isn't marked done yet" };
  if (i.settledBy === "run") return { badge, why: `${badge} in a run since the item list was read` };
  if (i.settledBy === "file") return { badge, why: "Its own file says so, since the item list was read" };
  return { badge, why: null };
}

export type NoteKind = "plan" | "overview" | "operator" | "readme";
export const NOTE_KINDS: readonly { readonly id: NoteKind; readonly label: string }[] = Object.freeze([
  { id: "plan", label: "Plan docs" },
  { id: "overview", label: "Overviews and plans" },
  { id: "operator", label: "Notes for steps you run by hand" },
  { id: "readme", label: "Folder readmes" },
]);

export function noteKind(i: SharedItem): NoteKind {
  const name = i.key.slice(i.key.lastIndexOf("/") + 1);
  if (i.file?.plan_items !== undefined || /^_/.test(name)) return "plan";
  if (/^readme/i.test(name)) return "readme";
  return i.key.includes("/operator-run/") ? "operator" : "overview";
}
