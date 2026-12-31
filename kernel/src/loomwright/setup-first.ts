// D317: approving the setup before anything stopped for it: the first approval of this computer and every saved project,
// the same step for a project added later, and the list of what was approved.
//
// Nothing here runs by itself, and nothing announces it (the owner, 2026-12-31): it is off until the owner turns it
// on. The app asks for one place at a time (`openPlace`), this computer first, and then the owner presses once (`approvePlaces`). Until that press nothing is written and every run works as before.
//
// What a press covers. Exactly the places it names, each at the fingerprint this kernel last answered for it. The shared
// part goes first: when it can't be approved, nothing is. Approving a project also records the shared part as it is then,
// so after the shared part is approved each project is read again, and it goes on only when its fingerprint is still the
// one shown and nothing differs that was not shown under it. Loomwright checks the fingerprint once more itself.
//
// Loomwright keeps one approval of a repository's tracked setup for all its copies. So of two saved copies that differ
// there, a press covers the first and leaves the other out: approving that one would silently take the first one back.
// Approving another copy later does take it back, and then the first one is named as not covered until it is looked at.
//
// A place that can't be approved whole is never sent: half an approval would turn the check on for a setup that stops
// every run.
//
// What is kept. Per approval an event with the project's name, how many files and entries it was for, and which press it
// was. Never a file's name and never a line. Turning it off (D334) is an entry of the same list. The press itself runs to its end in the kernel, whether the page stays open
// or not; if the kernel ends in the middle, what was approved is in the list and the rest can be approved in another press.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { SETUP_MATCHES, SETUP_OFF, SETUP_RECORDED, SETUP_SENT, noteApprovalSent, recordSetupApproval, repoMark } from "../approvals/setup-state.js";
import type { SetupHow } from "../approvals/setup-state.js";
import { crewCheckouts } from "../gui/paused-runs.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import type { Store } from "../store/store.js";
import { closeSetupCards, rereadSetupCards, runsStoppedForSetup } from "./setup-card.js";
import type { SetupPressDeps } from "./setup-card.js";
import type { SetupLines, SetupRefusal, SetupReview, SetupReviewRead, SetupRevokeRefusal } from "./setup-review-parse.js";
import { setupReviewsOf } from "./setup-review.js";
import type { SetupReviews, SetupTarget } from "./setup-review.js";
import { PLUGIN, pluginLine } from "./update-approval.js";

/** How many approvals the list shows. */
export const MAX_APPROVALS = 50;

/**
 * How one place of a press ended. `matches`: nothing was left to approve there. `not_tried`: the shared part wasn't
 * approved, so nothing was. `same_repo`: approving it would replace what was just approved for another copy of its repository.
 */
export interface PlaceResult {
  readonly workspace_id: number | null;
  readonly project: string | null;
  readonly outcome: "waiting" | "recorded" | "matches" | "moved" | "refused" | "unknown" | "not_tried";
  readonly why: SetupRefusal | "unreadable" | "same_repo" | null;
}

export interface FirstPress {
  readonly started_at: string;
  readonly finished_at: string | null;
  readonly places: readonly PlaceResult[];
}

/** What was last answered for a place: its fingerprint, and each change the owner was shown there. */
interface Shown {
  readonly review_id: string | null;
  readonly state: SetupReview["state"];
  readonly whole: boolean;
  readonly changes: number;
  readonly keys: ReadonlySet<string>;
  readonly items: ReadonlySet<string>;
}

interface Memory {
  shared: Shown | undefined;
  /** The number of the shared read now on the screen: a project read beside an older one is not kept. */
  round: number;
  readonly projects: Map<number, Shown>;
  press: FirstPress | null;
  /** Loomwright is being asked to turn it off. */
  turningOff: boolean;
}
const MEMORY = new WeakMap<Store, Memory>();
function memoryOf(store: Store): Memory {
  let m = MEMORY.get(store);
  if (m === undefined) MEMORY.set(store, (m = { shared: undefined, round: 0, projects: new Map(), press: null, turningOff: false }));
  return m;
}

/** Why no look and no press begins now, or undefined. */
const underWay = (m: Memory): "busy" | "turning_off" | undefined => (m.turningOff ? "turning_off" : m.press !== null && m.press.finished_at === null ? "busy" : undefined);

/** What was on the screen no longer counts. */
function forgetShown(m: Memory): void {
  m.round += 1;
  m.shared = undefined;
  m.projects.clear();
}

// ---- What is approved -------------------------------------------------------------------------------------------------

export interface ApprovedPlace {
  readonly workspace_id: number | null;
  readonly project: string | null;
  /** Set when only that lane's own folder was approved. */
  readonly lane: string | null;
  /** How many files and entries differed from what was approved before. */
  readonly changes: number;
  /** Loomwright recorded it and left something out that it can't approve. */
  readonly partly: boolean;
}

/** One press, newest first. `off`: it was turned off, for every project, so `places` is empty. `version`: the Loomwright an update brought. */
export interface PastApproval {
  readonly at: string;
  readonly how: SetupHow | "off";
  readonly version: string | null;
  readonly places: readonly ApprovedPlace[];
}

interface Recorded extends ApprovedPlace {
  readonly press: string;
  readonly how: SetupHow;
  readonly version: string | null;
}

/** Every approval the owner gave in Studio, grouped by press, and each time they turned it off, newest first. */
export function pastApprovals(store: Store): PastApproval[] {
  const presses = store
    .prepare<[string, string, number], string>("SELECT json_extract(payload_json, '$.press') AS press FROM events WHERE kind IN (?, ?) GROUP BY press ORDER BY max(id) DESC LIMIT ?")
    .pluck()
    .all(SETUP_RECORDED, SETUP_OFF, MAX_APPROVALS);
  const of = store.prepare<[string, string, string], { at: string; kind: string; payload_json: string }>("SELECT at, kind, payload_json FROM events WHERE kind IN (?, ?) AND json_extract(payload_json, '$.press') = ? ORDER BY id");
  return presses.flatMap((press): PastApproval[] => {
    const rows = of.all(SETUP_RECORDED, SETUP_OFF, press).map((r) => ({ at: r.at, kind: r.kind, ...(JSON.parse(r.payload_json) as Recorded) }));
    const last = rows.at(-1);
    if (last?.kind === SETUP_OFF) return [{ at: last.at, how: "off", version: null, places: [] }];
    return last === undefined ? [] : [{ at: last.at, how: last.how, version: last.version, places: rows.map((r) => ({ workspace_id: r.workspace_id, project: r.project, lane: r.lane, changes: r.changes, partly: r.partly === true })) }];
  });
}

/**
 * When each project was last covered since the check was turned on: approved whole, or read with nothing left to approve.
 * Loomwright keeps one approval of a repository for all its copies, so an approval of one copy, or of a lane, ends what
 * was known of the others: a look tells whether they still match.
 */
function coveredSince(store: Store): ReadonlyMap<number, string> {
  const on = store.prepare<[string, string], number>("SELECT max(id) FROM events WHERE kind = ? OR (kind = ? AND json_extract(payload_json, '$.how') = 'first' AND json_extract(payload_json, '$.workspace_id') IS NULL)").pluck().get(SETUP_OFF, SETUP_RECORDED) ?? 0;
  const rows = store.prepare<[number, string, string, string], { at: string; kind: string; payload_json: string }>("SELECT at, kind, payload_json FROM events WHERE id > ? AND kind IN (?, ?, ?) ORDER BY id").all(on, SETUP_RECORDED, SETUP_MATCHES, SETUP_SENT);
  const covered = new Map<number, { readonly at: string; readonly repo: string | null }>();
  for (const { at, kind, payload_json } of rows) {
    const e = JSON.parse(payload_json) as { workspace_id: number | null; lane: string | null; partly?: boolean; repo?: string | null };
    const repo = e.repo ?? null;
    if (kind !== SETUP_MATCHES && repo !== null) for (const [id, c] of covered) if (c.repo === repo) covered.delete(id);
    if (kind !== SETUP_SENT && e.workspace_id !== null && e.lane === null && e.partly !== true) covered.set(e.workspace_id, { at, repo });
  }
  return new Map([...covered].map(([id, c]) => [id, c.at]));
}

export interface ApprovedSetupView {
  /** False where Loomwright takes no approval from Studio: then the page offers none of this. */
  readonly available: boolean;
  /** Whether anything is approved, so that a changed setup stops a run. */
  readonly on: boolean;
  readonly projects: readonly { readonly workspace_id: number; readonly project: string; readonly covered_at: string | null }[];
  /** Folders that Studio knows and that aren't saved projects, by name: a crew member's, or a removed project's. */
  readonly unsaved: readonly string[];
  readonly press: FirstPress | null;
  readonly approvals: readonly PastApproval[];
  /** Whether the installed Loomwright can turn it off again (D334). */
  readonly can_turn_off: boolean;
  readonly turning_off: boolean;
  /** When the owner turned it off in Studio, while it is off and nothing was approved since. */
  readonly turned_off_at: string | null;
  /** How many runs are stopped for a changed setup. */
  readonly stopped_runs: number;
}

/** Git checkouts a crew member works in and projects removed from Studio, still there and not saved: no press here covers them. */
function unsavedFolders(store: Store, reviews: SetupReviews): string[] {
  const saved = new Set(projectsOf(reviews).map((w) => resolve(w.path)));
  const removed = store.prepare<[], string>("SELECT path FROM removed_workspaces ORDER BY id").pluck().all();
  const paths = [...new Set([...crewCheckouts(store).map((c) => c.checkout), ...removed].map((p) => resolve(p)))];
  return paths.filter((p) => !saved.has(p) && existsSync(join(p, ".git"))).map((p) => basename(p)).sort();
}

const projectsOf = (reviews: SetupReviews): readonly (SetupTarget & { readonly workspace_id: number })[] => reviews.targets().flatMap((t) => (t.workspace_id === null ? [] : [{ ...t, workspace_id: t.workspace_id }]));

/** Reads no setup and starts nothing. */
export function approvedSetupView(store: Store, reviews: SetupReviews, now = new Date()): ApprovedSetupView {
  const on = reviews.anythingApproved();
  const covered = on ? coveredSince(store) : new Map<number, string>();
  const approvals = pastApprovals(store);
  const projects = projectsOf(reviews).map((t) => ({ workspace_id: t.workspace_id, project: basename(t.path), covered_at: covered.get(t.workspace_id) ?? null }));
  return {
    available: reviews.takesApprovals,
    on,
    projects,
    unsaved: unsavedFolders(store, reviews),
    press: memoryOf(store).press,
    approvals,
    can_turn_off: reviews.canTurnOff,
    turning_off: memoryOf(store).turningOff,
    turned_off_at: !on && approvals[0]?.how === "off" ? approvals[0].at : null,
    stopped_runs: on ? runsStoppedForSetup(store, now) : 0,
  };
}

// ---- The presses -------------------------------------------------------------------------------------------------------

export type SetupFirstError = "unavailable" | "no_such_project" | "shared_first" | "not_shown" | "busy" | "turning_off";
type Refused = { readonly ok: false; readonly error: SetupFirstError };

/** One change with its lines, so that the same file with other lines is another change. */
function keysOf(read: SetupReviewRead<SetupReview>): string[] {
  return read.review.changes.map((c, i) => createHash("sha256").update(JSON.stringify([c, read.lines[i]])).digest("hex"));
}

/** The file or entry a change is about. */
const itemOf = (c: SetupReview["changes"][number]): string => JSON.stringify([c.kind, c.scope, c.name]);

/** Whether Loomwright keeps this for the repository, and so for every copy of it, and not for this folder alone. */
const isOfRepo = (c: SetupReview["changes"][number]): boolean => c.scope === "repo" || (c.scope.startsWith("repo:") && !c.scope.includes("@checkout-"));

const isWhole = (r: SetupReview): boolean => r.state === "none" || (r.state === "changes" && r.can_approve && r.counts.cannot_approve === 0);

export interface OpenedPlace {
  readonly ok: true;
  readonly workspace_id: number | null;
  readonly project: string | null;
  readonly review: SetupReview;
  readonly lines: readonly SetupLines[];
  /** Changes that this computer's own part already showed, left out of `review.changes`. */
  readonly shared: number;
  /** This computer's part: whether the installed Loomwright is exactly its published version; null when that can't be told. */
  readonly published: boolean | null;
}

/** Whether Loomwright's files, as this read hashed them, are the published ones. It only informs: nothing is approved by it. */
async function publishedIn(reviews: SetupReviews, { review, lines }: SetupReviewRead<SetupReview>): Promise<boolean | null> {
  const at = review.changes.findIndex((c) => c.kind === "plugin" && c.name === PLUGIN);
  const [hash] = pluginLine(lines[at], "content_hash");
  const [version] = pluginLine(lines[at], "version");
  if (hash === undefined || version === undefined) return null;
  const published = await reviews.publishedOf(version);
  return published === undefined ? null : published === hash;
}

/**
 * Read one place afresh: this computer (null) or a saved project. This computer comes first, and starts the look anew. A
 * project's answer leaves out what this computer's part already showed.
 */
export async function openPlace(deps: SetupPressDeps, workspace: number | null): Promise<OpenedPlace | Refused> {
  const { store } = deps;
  const reviews = setupReviewsOf(store);
  if (reviews === undefined || !reviews.takesApprovals) return { ok: false, error: "unavailable" };
  const memory = memoryOf(store);
  const wait = underWay(memory);
  if (wait !== undefined) return { ok: false, error: wait };
  const target = reviews.targets().find((t) => t.workspace_id === workspace);
  if (target === undefined) return { ok: false, error: "no_such_project" };
  if (workspace === null) {
    forgetShown(memory);
  } else {
    memory.projects.delete(workspace);
    if (memory.shared === undefined) return { ok: false, error: "shared_first" };
  }
  const { round } = memory;
  const read = await reviews.readLines(target);
  const published = workspace === null ? await publishedIn(reviews, read) : null;
  // Another look began, or a press did, while this was read.
  if (memory.round !== round || underWay(memory) !== undefined) return { ok: false, error: "not_shown" };
  const keys = keysOf(read);
  const shared = workspace === null ? undefined : memory.shared;
  const own = keys.map((k) => shared?.keys.has(k) !== true);
  const review: SetupReview = { ...read.review, changes: read.review.changes.filter((_, i) => own[i]) };
  const shown: Shown = { review_id: review.review_id, state: review.state, whole: isWhole(review), changes: review.changes.length, keys: new Set(keys.filter((_, i) => own[i])), items: new Set(review.changes.map(itemOf)) };
  if (workspace === null) memory.shared = shown;
  else {
    memory.projects.set(workspace, shown);
    if (review.state === "none" && reviews.anythingApproved()) noteMatches(store, workspace, read.repo_key, deps.now());
  }
  // Nothing is left to approve here any more, so the last press has nothing left to say about it.
  if (review.state === "none" && memory.press !== null && reviews.anythingApproved())
    memory.press = { ...memory.press, places: memory.press.places.map((p) => (p.workspace_id === workspace && p.outcome !== "recorded" ? { ...p, outcome: "matches", why: null } : p)) };
  return { ok: true, workspace_id: workspace, project: workspace === null ? null : basename(target.path), review, lines: read.lines.filter((_, i) => own[i]), shared: keys.length - review.changes.length, published };
}

/** A project with nothing left to approve needs no press, so it counts as covered. */
function noteMatches(store: Store, workspace: number, repo: string | null | undefined, now: Date): void {
  if (!coveredSince(store).has(workspace)) appendEvent(store, SETUP_MATCHES, NO_REF, { workspace_id: workspace, lane: null, repo: repoMark(repo) }, now.toISOString());
}

/** One place of a press: what the owner was shown there, by its fingerprint. */
export interface PlaceShown {
  readonly workspace_id: number | null;
  readonly review_id: string;
}

/**
 * The owner's Approve for `places`, each at the fingerprint on the screen. Answers at once; `done` when every place has
 * ended (the view says how each did). Refused whole when any of them is not what was last shown, or can't be approved whole.
 */
export function approvePlaces(deps: SetupPressDeps, places: readonly PlaceShown[]): { readonly ok: true; readonly done: Promise<void> } | Refused {
  const { store } = deps;
  const reviews = setupReviewsOf(store);
  if (reviews === undefined || !reviews.takesApprovals) return { ok: false, error: "unavailable" };
  const memory = memoryOf(store);
  const wait = underWay(memory);
  if (wait !== undefined) return { ok: false, error: wait };
  const { shared } = memory;
  const targets = reviews.targets();
  const jobs = places.map((p) => ({ ...p, target: targets.find((t) => t.workspace_id === p.workspace_id), shown: p.workspace_id === null ? shared : memory.projects.get(p.workspace_id) }));
  const fits = jobs.every((j) => j.target !== undefined && j.shown !== undefined && j.shown.whole && j.shown.review_id === j.review_id);
  const named = new Set(places.map((p) => p.workspace_id));
  if (shared === undefined || !shared.whole || !named.has(null) || named.size !== places.length || !fits) return { ok: false, error: "not_shown" };
  const on = reviews.anythingApproved();
  const nameOf = (t: SetupTarget): string | null => (t.workspace_id === null ? null : basename(t.path));
  const order = jobs.map((j) => ({ target: j.target as SetupTarget, shown: j.shown as Shown, review_id: j.review_id })).sort((a, b) => Number(a.target.workspace_id !== null) - Number(b.target.workspace_id !== null));
  const at = deps.now().toISOString();
  const how: SetupHow = on ? "projects" : "first";
  let press: FirstPress = { started_at: at, finished_at: null, places: order.map(({ target }) => ({ workspace_id: target.workspace_id, project: nameOf(target), outcome: "waiting", why: null })) };
  memory.press = press;
  const say = (i: number, outcome: PlaceResult["outcome"], why: PlaceResult["why"] = null): void => {
    memory.press = press = { ...press, places: press.places.map((p, k) => (k === i ? { ...p, outcome, why } : p)) };
  };
  const recorded = (target: SetupTarget, changes: number, repo: string | null): void => recordSetupApproval(store, { press: `${how}:${at}`, how, workspace_id: target.workspace_id, project: nameOf(target), lane: null, changes, version: null, repo }, deps.now());

  const run = async (): Promise<void> => {
    let sharedIsOn = false;
    /** Repositories with a copy that this press covered. */
    const repos = new Set<string>();
    const ofRepo = new Map<number, { readonly repo: string; readonly sent: boolean }>();
    for (const [i, { target, shown, review_id: id }] of order.entries()) {
      if (!store.isOpen) return;
      const project = target.workspace_id !== null;
      if (project && !sharedIsOn) {
        say(i, "not_tried");
        continue;
      }
      let repoOf: string | null = null;
      // What the approval would record beside this project must be what was approved a moment ago. The items are compared
      // and not their lines: a first approval names a file without them. What an item holds is in the fingerprint.
      if (project || (shown.state === "none" && on)) {
        const now = await reviews.readLines(target);
        if (!store.isOpen) return;
        const repo = project ? (now.repo_key ?? null) : null;
        if (repo !== null) ofRepo.set(i, { repo, sent: false });
        if (now.review.state === "none") {
          if (repo !== null) repos.add(repo);
          if (!project) sharedIsOn = true;
          // Approved meanwhile, and it is exactly what the owner pressed for.
          else if (now.review.review_id === id && shown.changes > 0) {
            recorded(target, shown.changes, repo);
            say(i, "recorded");
            continue;
          } else noteMatches(store, target.workspace_id as number, repo, deps.now());
          say(i, "matches");
          continue;
        }
        if (now.review.state !== "changes") {
          say(i, "refused", "unreadable");
          continue;
        }
        if (repo !== null && repos.has(repo) && now.review.changes.some(isOfRepo)) {
          say(i, "refused", "same_repo");
          continue;
        }
        if (now.review.review_id !== id || !isWhole(now.review) || !project || now.review.changes.some((c) => !shown.items.has(itemOf(c)))) {
          say(i, "moved");
          continue;
        }
        repoOf = repo;
      }
      if (repoOf !== null) ofRepo.set(i, { repo: repoOf, sent: true });
      noteApprovalSent(store, repoOf, deps.now());
      const answer = await reviews.approve(target, id, !on && !project);
      if (!store.isOpen) return;
      let ok = answer.outcome === "recorded" && answer.left === 0;
      if (answer.outcome === "unknown") {
        // It may have been recorded: only a read at the very same fingerprint can tell.
        const { review } = await reviews.readLines(target);
        if (!store.isOpen) return;
        ok = review.state === "none" && review.review_id === id;
      }
      if (ok) {
        if (!project) sharedIsOn = true;
        if (repoOf !== null) repos.add(repoOf);
        recorded(target, shown.changes, repoOf);
        say(i, "recorded");
      } else if (answer.outcome === "refused") say(i, answer.why === "review_moved" || answer.why === "file_moved" ? "moved" : "refused", answer.why);
      else {
        // It may have been recorded, so another copy must not replace it.
        if (repoOf !== null) repos.add(repoOf);
        say(i, "unknown");
      }
    }
    // Loomwright replaces a repository's whole part, also the files a review doesn't list. So a copy covered earlier in
    // this press is read once more, and it stays covered only when nothing differs in it.
    for (const [i, { repo }] of ofRepo) {
      const { outcome } = press.places[i] as PlaceResult;
      if ((outcome !== "recorded" && outcome !== "matches") || ![...ofRepo].some(([k, o]) => k > i && o.sent && o.repo === repo)) continue;
      const { target } = order[i] as (typeof order)[number];
      const { review } = await reviews.readLines(target);
      if (!store.isOpen) return;
      if (review.state === "none") noteMatches(store, target.workspace_id as number, repo, deps.now());
      else say(i, "refused", review.state === "changes" ? "same_repo" : "unreadable");
    }
  };
  const done = run()
    .catch(() => undefined)
    .then(() => {
      // What was on the screen is from before the press.
      forgetShown(memory);
      memory.press = { ...press, places: press.places.map((p) => (p.outcome === "waiting" ? { ...p, outcome: "unknown" } : p)), finished_at: deps.now().toISOString() };
      if (store.isOpen) rereadSetupCards(store, deps.now());
    });
  return { ok: true, done };
}

// ---- Turning it off (D334) ---------------------------------------------------------------------------------------------

/**
 * How the owner's Turn off ended. `on`: it is still on, and why; `why` is null when Loomwright gave no answer. `unknown`:
 * neither an answer nor a look at the approved file tells. `file`: the approved file, when the owner has to look at it.
 */
export type TurnedOff = { readonly ok: true; readonly outcome: "off" | "on" | "unknown"; readonly why: SetupRevokeRefusal | null; readonly file: string | null };

const ODD_FILE: readonly SetupRevokeRefusal[] = ["approved_file_not_regular", "approved_file_unreadable"];

/**
 * The owner's Turn off, for every project at once. Loomwright moves its approved file aside; Studio never touches it. What
 * counts is whether the file is still there afterwards, whatever the answer said. It ends no run and starts none.
 */
export async function turnOffSetup(deps: SetupPressDeps): Promise<TurnedOff | Refused> {
  const { store } = deps;
  const reviews = setupReviewsOf(store);
  if (reviews === undefined || !reviews.takesApprovals) return { ok: false, error: "unavailable" };
  const memory = memoryOf(store);
  const wait = underWay(memory) ?? (reviews.approving ? "busy" : undefined);
  if (wait !== undefined) return { ok: false, error: wait };
  if (!reviews.anythingApproved()) return { ok: true, outcome: "off", why: null, file: null };
  memory.turningOff = true;
  try {
    const answer = await reviews.turnOff();
    const file = reviews.approvedFile();
    const off = file === "gone" || (file === "unknown" && answer.outcome === "off");
    if (off) {
      forgetShown(memory);
      memory.press = null;
      if (store.isOpen) {
        const now = deps.now();
        appendEvent(store, SETUP_OFF, NO_REF, { press: `off:${now.toISOString()}` }, now.toISOString());
        closeSetupCards(store, now);
      }
      return { ok: true, outcome: "off", why: null, file: null };
    }
    const why = answer.outcome === "refused" ? answer.why : answer.outcome === "off" ? "failed" : null;
    return { ok: true, outcome: file === "there" || answer.outcome === "refused" ? "on" : "unknown", why, file: why !== null && ODD_FILE.includes(why) ? reviews.approvedPath : null };
  } finally {
    memory.turningOff = false;
  }
}
