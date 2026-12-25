// D135: the Requirements tab's reads. A saved project's requirement files, where they are, and the state Loomwright's
// `/backlog` board gives each one. Studio derives no state and defines no format (invariant 4).
//
// Where the files are read from:
// - The meta branch (branch mode), through the kernel's existing read (`metaReadOf`, 28r: the kernel's own mirror, else
//   the checkout's refs). Committed objects only: `ls-tree` lists them and one `cat-file --batch` reads them.
// - The checkout's working tree, `.supervisor/requirements/` and below. The product-owner writes its stories there
//   before it publishes them. Regular files only: a symlink is never followed, and the folder itself must resolve
//   inside the checkout. Each file is read bounded (`MAX_REQUIREMENT_FILE_BYTES`), and the walk is bounded too
//   (`MAX_WALK_FILES`, `MAX_WALK_DEPTH`).
//
// A checkout file is compared with the meta branch's copy by git blob id (`blobIdOf`: sha1, or sha256 for a sha256
// repository, of `blob <size>\0<bytes>`), so `changed here` means the bytes differ, exactly as git would say.
//
// The lists:
// - `requirements`: every `.md` on the meta branch except plan docs (`_BACKLOG*.md`) and `proposed/`. In a project not
//   in branch mode, the checkout's own files.
// - `plans`: the plan docs, kept apart because a plan is not an item (the Backlog tab's rule).
// - `proposed`: `proposed/*.md`, from the meta branch and the checkout (each path once, the meta branch's wins).
// - `drafts` (branch mode only): checkout files the meta branch lacks (`only_here`) or holds with other bytes
//   (`changed_here`). Proposed files are left out: they are already in their own list.
//
// Every text served is untrusted (a session or another person wrote the file): the app renders it as text.
//
// Imports no Agent SDK and no session manager (the `studio` CLI loads the console).
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { isInsideResolved } from "../protected-paths.js";
import type { Store } from "../store/store.js";
import { isNotAnItem, parsePlanDoc, readItemFacts } from "../automate/run-history.js";
import type { BacklogPlanItem, MetaRunRead } from "../automate/run-history.js";
import { builtBy, readBuilt } from "./built-evidence.js";
import { readBounded } from "./bounded-read.js";
import { metaReadOf } from "./meta-mirror.js";
import type { MetaFreshness } from "./meta-mirror.js";
import { readCachedReportBody, readReportResults } from "./reports.js";
import type { MetaBranch, MetaEntry } from "./run-state-checkout.js";

/** The requirement folder, relative to the repository root. */
export const REQUIREMENTS_DIR = ".supervisor/requirements";
/** Its `proposed/` folder (Loomwright's `/propose` writes there). */
export const PROPOSED_DIR = `${REQUIREMENTS_DIR}/proposed`;
/** The largest requirement file read for a title, a comparison or a preview. */
export const MAX_REQUIREMENT_FILE_BYTES = 256 * 1024;
/** The most checkout files one walk takes; past it the read says it stopped (`truncated`). */
export const MAX_WALK_FILES = 2000;
/** How deep under the folder the walk goes. */
export const MAX_WALK_DEPTH = 4;
/** The longest title kept (the file's first `# ` heading). */
const MAX_TITLE = 200;
/** The report whose rows carry each item's state. */
export const BOARD_REPORT = "backlog";

/** A path the reads accept: `.supervisor/requirements/…/<name>.md`, plain segments, no `..`, no control characters. */
export function isRequirementPath(path: string): boolean {
  if (typeof path !== "string" || path.length > 400 || !path.startsWith(`${REQUIREMENTS_DIR}/`) || !path.endsWith(".md")) return false;
  if (/[\u0000-\u001f\u007f\\]/.test(path)) return false;
  const parts = path.split("/");
  return parts.every((p) => p !== "" && p !== "." && p !== "..") && parts.length <= 3 + MAX_WALK_DEPTH;
}

/** Whether `path` is a plan doc (`_BACKLOG*.md`): a plan, not an item. */
export function isPlanDoc(path: string): boolean {
  return /^_BACKLOG.*\.md$/.test(path.slice(path.lastIndexOf("/") + 1));
}

/** Whether `path` is under `proposed/`. */
export function isProposed(path: string): boolean {
  return path.startsWith(`${PROPOSED_DIR}/`);
}

/** Git's blob id of `bytes`: sha1 (`len` 40) or sha256 (`len` 64) of `blob <size>\0<bytes>`. */
export function blobIdOf(bytes: Buffer, len: 40 | 64 = 40): string {
  const hash = createHash(len === 40 ? "sha1" : "sha256");
  hash.update(`blob ${bytes.length}\0`);
  hash.update(bytes);
  return hash.digest("hex");
}

/** One checkout requirement file: its repo path, size and blob ids. */
export interface CheckoutFile {
  readonly path: string;
  readonly size: number;
  /** sha1 blob id. */
  readonly id: string;
  /** sha256 blob id (a sha256 repository's meta branch names blobs by it). */
  readonly id256: string;
  readonly text: string;
}

/** The checkout's requirement files, or why they can't be listed. */
export type CheckoutWalk = { readonly ok: true; readonly files: readonly CheckoutFile[]; readonly truncated: boolean } | { readonly ok: false; readonly reason: string };

/**
 * Every regular `.md` file under `<checkout>/.supervisor/requirements/` (depth ≤ `MAX_WALK_DEPTH`), read bounded. A
 * missing folder is an empty list. The folder must resolve inside the checkout; a symlink below it is skipped, never
 * followed; a file over the bound is skipped. Never throws.
 */
export function walkCheckoutRequirements(checkout: string): CheckoutWalk {
  if (!checkout.startsWith("/")) return { ok: false, reason: "checkout_not_absolute" };
  const root = join(checkout, REQUIREMENTS_DIR);
  let real: string;
  let realCheckout: string;
  try {
    realCheckout = realpathSync(checkout);
    real = realpathSync(root);
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    return code === "ENOENT" || code === "ENOTDIR" ? { ok: true, files: [], truncated: false } : { ok: false, reason: `unreadable: ${String(code ?? err)}` };
  }
  if (!isInsideResolved(real, realCheckout)) return { ok: false, reason: "folder_outside_checkout" };
  const files: CheckoutFile[] = [];
  let truncated = false;
  const walk = (dir: string, rel: string, depth: number): void => {
    if (truncated || depth > MAX_WALK_DEPTH) return;
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (files.length >= MAX_WALK_FILES) {
        truncated = true;
        return;
      }
      const abs = join(dir, name);
      const relPath = `${rel}/${name}`;
      let st;
      try {
        st = lstatSync(abs);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(abs, relPath, depth + 1);
      else if (st.isFile() && name.endsWith(".md") && st.size <= MAX_REQUIREMENT_FILE_BYTES && isRequirementPath(relPath)) {
        const read = readBounded(abs, MAX_REQUIREMENT_FILE_BYTES);
        if (read.kind !== "ok") continue;
        const bytes = Buffer.from(read.text, "utf8");
        files.push({ path: relPath, size: bytes.length, id: blobIdOf(bytes, 40), id256: blobIdOf(bytes, 64), text: read.text });
      }
    }
  };
  walk(real, REQUIREMENTS_DIR, 0);
  return { ok: true, files, truncated };
}

/** The blob id `file` has in a repository whose ids are `len` long. */
function idFor(file: CheckoutFile, len: number): string {
  return len === 64 ? file.id256 : file.id;
}

/** The board's word on one item, as its row says it (untrusted text). */
export interface BoardState {
  readonly state: string;
  readonly evidence: string;
  readonly pr: number | null;
  readonly pr_state: string | null;
  /** The board's own guesses at a merged PR for an item it has no merge evidence for (`candidates`): numbers only. */
  readonly candidates: readonly number[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const clip = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").slice(0, max) : "");

/** A row's candidate PR numbers, at most three (the board lists the likeliest first). Checked shape: D193 in `docs/OPEN_QUESTIONS.md`. */
function candidatesOf(raw: unknown): readonly number[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((c: unknown) => (isRecord(c) && typeof c.number === "number" && Number.isSafeInteger(c.number) && c.number > 0 ? [c.number] : [])).slice(0, 3);
}

/** Each board row's state by its `path`, from the project's last good `/backlog` body; empty when there is none. */
export function boardStates(store: Store, workspaceId: number): ReadonlyMap<string, BoardState> {
  const out = new Map<string, BoardState>();
  const row = readReportResults(store, workspaceId).find((r) => r.report === BOARD_REPORT);
  if (row === undefined) return out;
  const cached = readCachedReportBody(store.dataDir, row);
  if (cached === undefined || !isRecord(cached.body) || !Array.isArray(cached.body.items)) return out;
  for (const raw of cached.body.items as unknown[]) {
    if (!isRecord(raw) || typeof raw.path !== "string" || !isRequirementPath(raw.path)) continue;
    const pr = typeof raw.pr === "number" && Number.isSafeInteger(raw.pr) && raw.pr > 0 ? raw.pr : null;
    out.set(raw.path, { state: clip(raw.state, 60) || "unknown", evidence: clip(raw.evidence, 300), pr, pr_state: clip(raw.pr_state, 40) || null, candidates: candidatesOf(raw.candidates) });
  }
  return out;
}

/** A file's title: its first `# ` heading, else its name without the `.md`. */
export function titleOf(path: string, text: string | undefined): string {
  const heading = text === undefined ? undefined : /^#[ \t]+(.+?)[ \t#]*$/m.exec(text)?.[1];
  const name = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "");
  return clip(heading ?? name, MAX_TITLE) || name;
}

/** Where a listed file is, and how the checkout's copy compares with the meta branch's. */
export type FilePlace = "meta" | "checkout";
export type LocalCopy = "same" | "changed_here" | "only_here" | "none";

/** One listed requirement file. */
export interface RequirementFile {
  readonly path: string;
  readonly title: string;
  /** Where its listed copy was read: the meta branch, or the checkout's working tree. */
  readonly place: FilePlace;
  /** The checkout's copy against the meta branch's (branch mode); `none` when the checkout has none, null outside branch mode. */
  readonly local: LocalCopy | null;
  readonly size: number;
  /** The board's word on it, or null when the board has no row for it (or no board has been read). */
  readonly board: BoardState | null;
  /**
   * A plan doc's checklist items (`parsePlanDoc`, the Automate runs tab's read), so the tab counts a plan by its items'
   * board states: the board tracks items, never a plan doc. Absent on any other file, and when the text wasn't read.
   */
  readonly plan_items?: readonly PlanItem[];
  /** D193: what this file is and what is known of it now. Absent on a plan doc. */
  readonly facts?: FileFacts;
}

/**
 * One plan doc checklist item: its repo path, the plan's own check mark, and (D186) what the runs and the item's own file
 * say about it now (`readItemFacts`), so the tab never counts a finished item as still to do because the board is old.
 */
export type PlanItem = BacklogPlanItem;

/** D193: the file as an item: what the runs and its own file say now, and what its text says about starting it. */
export interface FileFacts extends Required<Pick<BacklogPlanItem, "run_check" | "run_checked_in" | "status" | "queued_in">> {
  /** Loomwright never runs it (`isNotAnItem`, or a `*-plan.md` directly in the requirement folder). */
  readonly note: boolean;
  /** Sections a live run's add asks for that the text lacks. Loomwright's own check decides; this only says it early. */
  readonly lacks: readonly ("touches" | "depends_on")[];
  /** The merged PR that says it builds this item (`built-evidence.ts`), or null. */
  readonly built_by: { readonly number: number; readonly title: string } | null;
  /** A dismissed review finding's own header lines, or null for any other file. */
  readonly draft: DraftFacts | null;
}

/** Where a dismissed finding came from, from its header lines (untrusted text). */
export interface DraftFacts {
  readonly item: string | null;
  readonly item_title: string | null;
  readonly run: string | null;
  /** Its PR, or null unless its link names the project's current repo (the app links by number). */
  readonly pr: number | null;
  /** The owner's or the run's decision; `undecided` drafts are asked about by their run first. */
  readonly decision: string | null;
  readonly findings: number;
}

/** `path` is one of the files Loomwright's item set leaves out. */
export function isNote(path: string): boolean {
  return isNotAnItem(path) || (path.startsWith(`${REQUIREMENTS_DIR}/`) && path.indexOf("/", REQUIREMENTS_DIR.length + 1) < 0 && path.endsWith("-plan.md"));
}

/** The lines of `text`'s one `## <name>` section outside code fences, or null when it is missing, repeated or fenced. */
export function sectionLines(text: string, name: string): readonly string[] | null {
  let fence = false;
  let inside = false;
  let seen = 0;
  const lines: string[] = [];
  for (const line of text.split("\n")) {
    if (line.startsWith("```")) {
      if (inside) return null;
      fence = !fence;
    } else if (!fence && (line.startsWith("# ") || line.startsWith("## "))) {
      inside = line === `## ${name}`;
      if (inside) seen += 1;
    } else if (!fence && line === "<!-- loomwright:requirement-closeout -->") inside = false;
    else if (inside && line.trim() !== "") lines.push(line);
  }
  return seen === 1 && lines.length > 0 ? lines : null;
}

/** What a live run's add would miss in `text` (Loomwright's `plan-waves --lint` grammar, read only as a hint). */
export function lacksOf(text: string): readonly ("touches" | "depends_on")[] {
  const touches = sectionLines(text, "Touches");
  const depends = sectionLines(text, "Depends on");
  const isPath = (l: string): boolean => /^[A-Za-z0-9._/@+-]+$/.test(l) && !l.startsWith("/") && !l.includes("//") && !l.split("/").some((p) => p === "." || p === "..");
  const okTouches = touches !== null && ((touches.length === 1 && touches[0] === "unknown") || touches.every((l) => l !== "unknown" && isPath(l)));
  const okDepends = depends !== null && ((depends.length === 1 && depends[0] === "none") || depends.every((l) => /^[0-9]{1,3}$/.test(l) || (isPath(l) && l.endsWith(".md"))));
  return [...(okTouches ? [] : ["touches" as const]), ...(okDepends ? [] : ["depends_on" as const])];
}

/** A draft's own text: `DraftFacts` before its item's title, with the repo its PR link names. */
type DraftText = Omit<DraftFacts, "item_title"> & { readonly pr_repo: string | null };

/** A dismissed finding's own Decision line (`follow-up`, `undecided`, …), or null when it has none or is another file. */
export function draftDecisionOf(path: string, text: string): string | null {
  return draftOf(path, text)?.decision ?? null;
}

/** A dismissed finding's header lines (`proposed/*--dismissed-*.md`), or null for any other file. */
function draftOf(path: string, text: string): DraftText | null {
  if (!isProposed(path) || !path.includes("--dismissed-")) return null;
  const line = (key: string): string | null => clip(new RegExp(`^- \\*\\*${key}:\\*\\*[ \\t]*(.+)$`, "m").exec(text)?.[1]?.trim(), 300) || null;
  const link = /([^/\s]+\/[^/\s]+)\/pull\/([1-9][0-9]{0,8})\/?$/.exec(line("PR") ?? "");
  return { item: line("Item"), run: line("Run"), pr: link === null ? null : Number(link[2]), pr_repo: link?.[1] ?? null, decision: line("Decision"), findings: text.match(/^### Entry\b/gm)?.length ?? 0 };
}

/** What a file's text alone says (`FileFacts` without the runs, the board and GitHub). */
type TextFacts = Pick<FileFacts, "note" | "lacks"> & { readonly draft: DraftText | null };

/** Text facts by blob id and path, so a repeated read parses only what changed. */
const TEXT_FACTS = new Map<string, TextFacts>();
const MAX_TEXT_FACTS = 5000;

function textFacts(path: string, id: string, text: string | undefined): TextFacts {
  const key = `${id}:${path}`;
  const known = TEXT_FACTS.get(key);
  if (known !== undefined) return known;
  const facts: TextFacts = { note: isNote(path), lacks: text === undefined ? [] : lacksOf(text), draft: text === undefined ? null : draftOf(path, text) };
  if (TEXT_FACTS.size >= MAX_TEXT_FACTS) TEXT_FACTS.clear();
  if (text !== undefined) TEXT_FACTS.set(key, facts);
  return facts;
}

/** `plan_items` for a plan doc whose text was read, else nothing (spread into a `RequirementFile`). */
function planItemsOf(path: string, text: string | undefined): { readonly plan_items?: readonly PlanItem[] } {
  if (!isPlanDoc(path) || text === undefined) return {};
  return { plan_items: parsePlanDoc(path, text, "checkout").items.map((i) => ({ path: i.path, checked: i.checked })) };
}

/** The tab's read. */
export interface RequirementsView {
  readonly workspace_id: number;
  /** The meta branch the checkout names, and where it was read; null when the project is not in branch mode. */
  readonly meta: { readonly branch: string; readonly commit: string | null; readonly freshness: MetaFreshness | null; readonly error: string | null } | null;
  readonly requirements: readonly RequirementFile[];
  readonly plans: readonly RequirementFile[];
  readonly proposed: readonly RequirementFile[];
  readonly drafts: readonly RequirementFile[];
  /** Why the checkout's folder could not be read, else null. */
  readonly checkout_error: string | null;
  /** The checkout walk stopped at `MAX_WALK_FILES`. */
  readonly truncated: boolean;
  /** Whether a `/backlog` board body was found (each file's state comes from it). */
  readonly board_read: boolean;
}

/** The meta branch's requirement files and their texts (one batch read), or why not. */
interface MetaFiles {
  readonly meta: MetaBranch;
  readonly entries: ReadonlyMap<string, MetaEntry>;
  readonly texts: ReadonlyMap<string, string>;
}

function metaFilesOf(meta: MetaBranch): MetaFiles | { readonly error: string } {
  const entries = new Map<string, MetaEntry>();
  for (const e of meta.requirements) if (isRequirementPath(e.path)) entries.set(e.path, e);
  let texts: ReadonlyMap<string, string>;
  try {
    const ids = [...entries.values()].filter((e) => e.size <= MAX_REQUIREMENT_FILE_BYTES).map((e) => e.id);
    const byId = meta.read(ids, MAX_REQUIREMENT_FILE_BYTES);
    const map = new Map<string, string>();
    for (const e of entries.values()) {
      const t = byId.get(e.id);
      if (t !== undefined) map.set(e.path, t);
    }
    texts = map;
  } catch {
    return { error: "git_failed" };
  }
  return { meta, entries, texts };
}

/** `view` with every item's facts (D186 for a plan's items, D193 for every file): the runs, the files, the evidence. */
function withItemFacts(view: RequirementsView, checkout: string, meta: MetaRunRead | undefined, texts: ReadonlyMap<string, TextFacts>, dataDir: string, repo: string | null): RequirementsView {
  const lists = [view.requirements, view.plans, view.proposed, view.drafts];
  const files = lists.flat();
  const facts = readItemFacts(checkout, files.flatMap((f) => (f.plan_items === undefined ? [f.path] : f.plan_items.map((i) => i.path))), meta);
  const keyOf = (path: string): string => path.slice(REQUIREMENTS_DIR.length + 1).replace(/\.md$/, "");
  const items = files.filter((f) => !isPlanDoc(f.path) && !isProposed(f.path) && !isNote(f.path)).map((f) => keyOf(f.path));
  const built = builtBy(items, readBuilt(dataDir, view.workspace_id, repo)?.pulls ?? []);
  const titles = new Map(files.map((f) => [f.path, f.title]));
  const draftFacts = ({ pr_repo, ...d }: DraftText): DraftFacts => ({
    ...d,
    pr: repo !== null && pr_repo?.toLowerCase() === repo.toLowerCase() ? d.pr : null,
    item_title: d.item === null ? null : (titles.get(d.item) ?? null),
  });
  const fileFacts = (f: RequirementFile): FileFacts => {
    const own = texts.get(f.path) ?? { note: isNote(f.path), lacks: [], draft: null };
    const pull = built.get(keyOf(f.path));
    return {
      ...facts(f.path),
      note: own.note,
      lacks: own.lacks,
      built_by: pull === undefined ? null : { number: pull.number, title: pull.title },
      draft: own.draft === null ? null : draftFacts(own.draft),
    };
  };
  const filled = (list: readonly RequirementFile[]): RequirementFile[] =>
    list.map((f) => (f.plan_items !== undefined ? { ...f, plan_items: f.plan_items.map((i) => ({ ...i, ...facts(i.path) })) } : isPlanDoc(f.path) ? f : { ...f, facts: fileFacts(f) }));
  return { ...view, requirements: filled(view.requirements), plans: filled(view.plans), proposed: filled(view.proposed), drafts: filled(view.drafts) };
}

/** The tab's read of workspace `workspace` (its saved id, checkout path and repo). Never throws. */
export function requirementsView(store: Store, workspace: { readonly id: number; readonly path: string; readonly repo: string | null }): RequirementsView {
  const board = boardStates(store, workspace.id);
  const boardOf = (path: string): BoardState | null => board.get(path) ?? null;
  const walk = walkCheckoutRequirements(workspace.path);
  const checkout = walk.ok ? walk.files : [];
  const local = new Map(checkout.map((f) => [f.path, f]));
  // What each file's text says: the checkout's copy, the one a run here reads, else the meta branch's.
  const texts = new Map(checkout.map((f) => [f.path, textFacts(f.path, f.id, f.text)]));
  const { read, freshness } = metaReadOf(store.dataDir, workspace);
  const base = { workspace_id: workspace.id, checkout_error: walk.ok ? null : walk.reason, truncated: walk.ok && walk.truncated, board_read: board.size > 0 };
  if (read === undefined) {
    // Not in branch mode: the checkout's folder is where the requirements are.
    const files = checkout.map((f): RequirementFile => ({ path: f.path, title: titleOf(f.path, f.text), place: "checkout", local: null, size: f.size, board: boardOf(f.path), ...planItemsOf(f.path, f.text) }));
    const view: RequirementsView = { ...base, meta: null, requirements: files.filter((f) => !isPlanDoc(f.path) && !isProposed(f.path)), plans: files.filter((f) => isPlanDoc(f.path)), proposed: files.filter((f) => isProposed(f.path)), drafts: [] };
    return withItemFacts(view, workspace.path, undefined, texts, store.dataDir, workspace.repo);
  }
  const metaFiles = read.ok ? metaFilesOf(read.meta) : { error: read.reason };
  const metaHead = { branch: read.ok ? read.meta.branch : read.branch, commit: read.ok ? read.meta.commit : null, freshness, error: "error" in metaFiles ? metaFiles.error : null };
  const onMeta: RequirementFile[] = [];
  if (!("error" in metaFiles)) {
    for (const e of metaFiles.entries.values()) {
      const mine = local.get(e.path);
      if (mine === undefined) texts.set(e.path, textFacts(e.path, e.id, metaFiles.texts.get(e.path)));
      const copy: LocalCopy = mine === undefined ? "none" : idFor(mine, e.id.length) === e.id ? "same" : "changed_here";
      onMeta.push({ path: e.path, title: titleOf(e.path, metaFiles.texts.get(e.path)), place: "meta", local: copy, size: e.size, board: boardOf(e.path), ...planItemsOf(e.path, metaFiles.texts.get(e.path)) });
    }
  }
  const metaPaths = new Set(onMeta.map((f) => f.path));
  const drafts: RequirementFile[] = [];
  const localProposed: RequirementFile[] = [];
  for (const f of checkout) {
    const entry = "error" in metaFiles ? undefined : metaFiles.entries.get(f.path);
    const file = (copy: LocalCopy): RequirementFile => ({ path: f.path, title: titleOf(f.path, f.text), place: "checkout", local: copy, size: f.size, board: boardOf(f.path), ...planItemsOf(f.path, f.text) });
    if (isProposed(f.path)) {
      if (!metaPaths.has(f.path)) localProposed.push(file("only_here"));
      continue;
    }
    if (entry === undefined) drafts.push(file("only_here"));
    else if (idFor(f, entry.id.length) !== entry.id) drafts.push(file("changed_here"));
  }
  const byPath = (a: RequirementFile, b: RequirementFile): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const view: RequirementsView = {
    ...base,
    meta: metaHead,
    requirements: onMeta.filter((f) => !isPlanDoc(f.path) && !isProposed(f.path)).sort(byPath),
    plans: onMeta.filter((f) => isPlanDoc(f.path)).sort(byPath),
    proposed: [...onMeta.filter((f) => isProposed(f.path)), ...localProposed].sort(byPath),
    drafts: drafts.sort(byPath),
  };
  return withItemFacts(view, workspace.path, read, texts, store.dataDir, workspace.repo);
}

/** One file's text for the preview, or why it can't be read. */
export type RequirementFileRead =
  | { readonly ok: true; readonly path: string; readonly place: FilePlace; readonly title: string; readonly text: string }
  | { readonly ok: false; readonly error: "invalid_path" | "not_found" | "unreadable"; readonly message: string };

/** The text of `path` from `place` (the meta branch's commit, or the checkout's working tree). Never throws. */
export function readRequirementFile(store: Store, workspace: { readonly id: number; readonly path: string }, path: string, place: FilePlace): RequirementFileRead {
  if (!isRequirementPath(path)) return { ok: false, error: "invalid_path", message: `${String(path).slice(0, 80)} is not a requirement file path` };
  if (place === "checkout") {
    const walk = walkCheckoutRequirements(workspace.path);
    if (!walk.ok) return { ok: false, error: "unreadable", message: walk.reason };
    const f = walk.files.find((x) => x.path === path);
    return f === undefined ? { ok: false, error: "not_found", message: `the checkout has no ${path}` } : { ok: true, path, place, title: titleOf(path, f.text), text: f.text };
  }
  const { read } = metaReadOf(store.dataDir, workspace);
  if (read === undefined || !read.ok) return { ok: false, error: "not_found", message: "the project's meta branch can't be read" };
  const entry = read.meta.requirements.find((e) => e.path === path);
  if (entry === undefined) return { ok: false, error: "not_found", message: `the meta branch has no ${path}` };
  try {
    const text = read.meta.read([entry.id], MAX_REQUIREMENT_FILE_BYTES).get(entry.id);
    return text === undefined ? { ok: false, error: "unreadable", message: `${path} is over ${MAX_REQUIREMENT_FILE_BYTES} bytes` } : { ok: true, path, place, title: titleOf(path, text), text };
  } catch {
    return { ok: false, error: "unreadable", message: "git failed reading the meta branch" };
  }
}

/** Each checkout requirement file's sha1 blob id (a thread's start snapshot). */
export function checkoutSnapshot(checkout: string): Readonly<Record<string, string>> {
  const walk = walkCheckoutRequirements(checkout);
  if (!walk.ok) return {};
  return Object.fromEntries(walk.files.map((f) => [f.path, f.id]));
}
