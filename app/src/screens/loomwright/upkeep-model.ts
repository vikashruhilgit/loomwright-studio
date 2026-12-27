// The words of a project's two Upkeep sections (D202), pure. Setup's checks and Cleanup's rows come from the kernel and from Loomwright
// (`janitor-report.sh`, whose header is the contract for what each action does); this file only says them plainly and
// decides what stands together. A check or an action it doesn't know keeps its own words, never dropped or guessed at.
import type { LoomwrightReadiness, LoomwrightReadinessCheck } from "../../api/contract";
import { type JanitorRow, type JanitorView, checkStateWords, janitorRowRun } from "./model";
import { WORDS } from "../../platform/words";

// ---- Setup checks ---------------------------------------------------------------------------------------------------

type State = LoomwrightReadinessCheck["state"];

export interface SetupWords {
  readonly title: string;
  /** What it means for the owner, where the title doesn't say it. */
  readonly means: string | null;
  /** The button of a fix that is a Loomwright action. */
  readonly fix: string;
}

const SETUP_TITLES: Readonly<Record<string, Readonly<Record<State, string>>>> = Object.freeze({
  install: { ok: "Loomwright is installed", missing: "Loomwright isn't installed for this project", partial: "Loomwright is only partly installed", unknown: "Loomwright's install couldn't be checked" },
  not_protected: { ok: "The project folder is one Studio can read", missing: `The project is in a folder ${WORDS.system} protects`, partial: `The project is in a folder ${WORDS.system} protects`, unknown: "The project folder couldn't be checked" },
  github_remote: { ok: "GitHub can be reached", missing: "No GitHub repository is connected", partial: "GitHub is connected but can't be read", unknown: "GitHub couldn't be checked" },
  base_branch: { ok: "A main branch is chosen", missing: "No main branch chosen", partial: "The main branch chosen isn't a branch name", unknown: "The main branch setting couldn't be read" },
  required_checks: { ok: "GitHub asks for checks before a merge", missing: "GitHub asks for no checks before a merge", partial: "GitHub's required checks are only partly read", unknown: "GitHub's required checks haven't been read" },
  reports_first_run: { ok: "The first reports have been read", missing: "No report has been read yet", partial: "Some of the first reports failed", unknown: "The first reports couldn't be checked" },
  setup: { ok: "Loomwright's own setup is done", missing: "Loomwright's own setup isn't done", partial: "Loomwright's own setup is partly done", unknown: "Loomwright's own setup wasn't checked" },
  "setup:base-branch": { ok: "Loomwright knows the main branch", missing: "Loomwright isn't told the main branch", partial: "Loomwright's main branch setting isn't usable", unknown: "Loomwright's main branch setting wasn't read" },
  "setup:memory": { ok: "Loomwright's memory files can be committed", missing: "Loomwright's memory files can't be committed yet", partial: "Loomwright's memory files can only partly be committed", unknown: "Loomwright's memory files weren't checked" },
  "setup:providers-routing": { ok: "The AI for each step is set up", missing: "No AI is chosen for any step", partial: "The AI for each step isn't set up properly", unknown: "The AI for each step wasn't read" },
  "setup:statusline": { ok: "Loomwright's status line is on", missing: "Loomwright's status line isn't on", partial: "Loomwright's status line isn't on", unknown: "Loomwright's status line wasn't checked" },
  "setup:providers": { ok: "The other AIs answer", missing: "None of the other AIs answer", partial: "Not every other AI answers", unknown: "Whether the other AIs answer" },
});

const MEANS: Readonly<Record<string, Partial<Record<State, string>>>> = Object.freeze({
  base_branch: { missing: "Runs guess which branch PRs go to." },
  required_checks: { unknown: "Studio can't tell yet what the main branch asks of a PR." },
  "setup:providers-routing": { missing: "Every step runs on Claude." },
  "setup:providers": { unknown: "Checking sends each one a message, which uses tokens, so Studio never does it by itself. It isn't counted as something to fix." },
});

const plain = (id: string): string => id.replace(/[_-]+/g, " ").trim();

/** A setup check in plain words. An id with none here reads as its own name and state. */
export function setupWords(check: Pick<LoomwrightReadinessCheck, "id" | "state">): SetupWords {
  const { id, state } = check;
  const means = (Object.hasOwn(MEANS, id) ? MEANS[id]?.[state] : undefined) ?? null;
  const fix = id === "base_branch" || id === "setup:base-branch" ? "Choose it" : "Set it up";
  const titles = Object.hasOwn(SETUP_TITLES, id) ? SETUP_TITLES[id] : undefined;
  if (titles !== undefined) return { title: titles[state], means, fix };
  const name = id.startsWith("setup:") ? `Loomwright's ${plain(id.slice("setup:".length))} setup` : `${plain(id).charAt(0).toUpperCase()}${plain(id).slice(1)}`;
  return { title: `${name}: ${checkStateWords(state)}`, means, fix };
}

/** A check the owner can do something about: not ready, or not known where Studio has the step that finds out. */
export const canFix = (check: LoomwrightReadinessCheck): boolean => check.state === "missing" || check.state === "partial" || (check.state === "unknown" && check.fix?.kind === "studio");

/** Setup's one line: what is left, then what is ready. Never "ready" while a check wasn't run. */
export function setupLine(count: { readonly ready: number; readonly toFix: number; readonly notChecked: number }): string {
  const { ready, toFix, notChecked } = count;
  const rest = [`${ready} ready`, ...(notChecked === 0 ? [] : [`${notChecked} not checked`])].join(", ");
  if (toFix > 0) return `${toFix} to fix, ${rest}.`;
  if (notChecked > 0) return `Nothing to fix. ${rest}.`;
  return ready === 1 ? "The one check is ready." : `All ${ready} checks are ready.`;
}

/** The whole check failed (the kernel answers one `readiness` check, unknown, with why): what it said, else null. */
export function setupFailure(readiness: LoomwrightReadiness): string | null {
  const only = readiness.result?.checks.length === 1 ? readiness.result.checks[0] : undefined;
  return only?.id === "readiness" && only.state === "unknown" ? only.evidence : null;
}

// ---- Cleanup --------------------------------------------------------------------------------------------------------

/** Disk use in words, from whole MB. */
export function sizeWords(mb: number): string {
  if (mb < 1) return "under 1 MB";
  return mb < 1000 ? `${mb} MB` : `${(mb / 1024).toFixed(1)} GB`;
}

export interface RowWords {
  readonly title: string;
  /** What pressing the button does, in one line. */
  readonly does: string;
  readonly run: string;
  /** Loomwright's own reason belongs in view: it can hold a warning (a live session under a process), or is all there is. */
  readonly reasonInView: boolean;
}

/** A row Loomwright can clear, by its action (the closed set in `janitor-report.sh`), in plain words. */
export function rowWords(row: JanitorRow): RowWords {
  const size = row.sizeMb === null ? "" : `${sizeWords(row.sizeMb)}. `;
  const said = (title: string, does: string, run = "Clear", reasonInView = false): RowWords => ({ title, does: `${size}${does}`, run, reasonInView });
  switch (row.action) {
    case "wave-prune":
      return said("Folder of a finished run", "Its lanes are gone. Anything rescued from them moves to the archive first.");
    case "lane-remove":
      return said("Folder of a finished lane", "Loomwright refuses if anything in it would be lost.");
    case "lock-reclaim":
      return said("A run lock nobody holds", "The process that held it has ended.");
    case "run-finalize":
      return said("A finished run still marked paused", "Every item in it is checked off. This marks the run done.", "Mark it done");
    case "config-restore":
      return said("Loomwright's settings, left changed by a run that ended", "Puts this project's Loomwright settings back as they were, then removes the copy they came from.", "Put them back");
    case "plugin-version-remove":
      return said(versionName(row), "Nothing uses it. Only its own folder is deleted.");
    case "stop-unregistered":
      return said("A process left running", "Loomwright has no record of it, and stops it only if it is still the same one.", "Stop it", true);
    case "reap": {
      if (row.state !== "finished") return said("A process left running", "Loomwright stops it only if it is still the same one.", "Stop it", true);
      const n = /^(\d+) /.exec(row.what)?.[1];
      return said(n === undefined ? "Finished process notes" : `${n} finished process ${n === "1" ? "note" : "notes"}`, "The processes have ended. Nothing is stopped.");
    }
    default:
      return { title: row.what === "" ? row.id : row.what, does: "", run: `Run ${row.action}`, reasonInView: true };
  }
}

/** "Loomwright 18.1.0", from "loomwright 18.1.0 in the plugin cache"; else the row's own words. */
const versionName = (row: JanitorRow): string => {
  const v = /^loomwright (\S+)/.exec(row.what)?.[1];
  return v === undefined ? row.what || row.id : `Loomwright ${v}`;
};

/** Rows one click clears together: Loomwright's action takes the whole set, whichever row is picked. */
export interface CleanupSet {
  readonly action: string;
  readonly title: string;
  readonly does: string;
  readonly run: string;
  readonly rows: readonly JanitorRow[];
}

export interface CleanupParts {
  readonly together: readonly CleanupSet[];
  readonly single: readonly JanitorRow[];
  readonly versions: readonly JanitorRow[];
  /** Rows with no button, by Loomwright's group, with each group's notes. */
  readonly kept: readonly { readonly title: string; readonly notes: readonly string[]; readonly rows: readonly JanitorRow[] }[];
  /** Parts Loomwright couldn't look at: its `unknown — …` rows. While there is one, "nothing" isn't known. */
  readonly unread: number;
}

/** `sweep --apply` and `worktree prune` have no per-row filter (the script's own "honest limit"). */
const WHOLE_SET: ReadonlySet<string> = new Set(["sweep-apply", "worktree-prune"]);

const many = (n: number, one: string, more: string): string => `${n} ${n === 1 ? one : more}`;

function setOf(action: string, rows: readonly JanitorRow[]): CleanupSet {
  const n = rows.length;
  const all = n === 1 ? "" : ` One click clears all ${n}.`;
  const run = n === 1 ? "Clear" : `Clear all ${n}`;
  if (action === "worktree-prune") return { action, rows, run, title: many(n, "record of a folder already gone", "records of folders already gone"), does: `Only git's own note is left. No file or branch is touched.${all}` };
  const branches = rows.filter((r) => r.what.startsWith("branch ")).length;
  const title = [...(branches === 0 ? [] : [many(branches, "merged branch", "merged branches")]), ...(branches === n ? [] : [many(n - branches, "finished work folder", "finished work folders")])].join(" and ");
  return { action, rows, run, title, does: `Their work is merged, so nothing is lost.${all}` };
}

/** The report's rows as Cleanup shows them. */
export function cleanupParts(view: Extract<JanitorView, { readonly kind: "ok" }>): CleanupParts {
  const all = view.groups.flatMap((g) => g.rows);
  const runnable = all.filter((r) => janitorRowRun(r).kind === "run");
  return {
    together: [...WHOLE_SET].map((action) => ({ action, rows: runnable.filter((r) => r.action === action) })).filter((s) => s.rows.length > 0).map((s) => setOf(s.action, s.rows)),
    single: runnable.filter((r) => !WHOLE_SET.has(r.action) && r.action !== "plugin-version-remove"),
    versions: runnable.filter((r) => r.action === "plugin-version-remove"),
    kept: view.groups.map((g) => ({ title: g.title, notes: g.notes, rows: g.rows.filter((r) => janitorRowRun(r).kind === "reason") })).filter((g) => g.rows.length > 0 || g.notes.length > 0),
    unread: all.filter((r) => /^unknown — /.test(r.state)).length,
  };
}
