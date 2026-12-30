// D295: which other runs an item is in, for the mark on its row (`OtherRunsMark`). The kernel says which runs hold which
// items (`holding_runs`) and what waits in a queued run (`waiting`); the run's state and the words are the ones the rest
// of the page uses. Pure: no React, no fetch.
//
// The rule: every unfinished run and every queued one counts. A finished run counts only when it built the item and the
// row's own item is still open, because starting it would build it twice. Any other finished run is history.
import type { LoomwrightHoldingRun, RequirementsResponse } from "../../api/contract";
import type { BadgeTone } from "../../components/Badge/Badge";
import { safe } from "../settings/model";
import type { PlanRunReads } from "./planRun";
import { planRunState } from "./planRun";
import { runItemWords } from "./requirement-groups";
import { automateRunLink, workspaceLink } from "./route";
import { planName, runName, statusBadge } from "./runs-model";
import type { Run } from "./runs-model";

/** Another run an item is in, in words. */
export interface OtherRun {
  readonly key: string;
  readonly name: string;
  readonly href: string;
  readonly badge: { readonly tone: BadgeTone; readonly words: string };
  /** Where the item stands there, to follow "This item: ". */
  readonly here: string;
  readonly pr: { readonly url: string; readonly number: number } | null;
}

/** The row the mark sits on. */
export interface ShownItem {
  readonly path: string;
  /** The run the row itself is about (its list, or the run the row names), or null. */
  readonly run: string | null;
  /** The row already says that the item waits in a queued run. */
  readonly queued?: boolean;
  /** Still to do on this row. */
  readonly open: boolean;
}

export type OtherRunsOf = (item: ShownItem) => readonly OtherRun[];

type Held = LoomwrightHoldingRun["items"][number];

/** `3rd`. */
function ordinal(n: number): string {
  const tail = n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${tail}`;
}

const full = (pr: string | null): OtherRun["pr"] => {
  const m = pr === null ? null : /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/([1-9]\d{0,8})\/?$/.exec(pr);
  return m === null ? null : { url: pr as string, number: Number(m[1]) };
};

function standing(run: LoomwrightHoldingRun, item: Held, running: boolean, lanes: PlanRunReads["lanes"]): Pick<OtherRun, "here" | "pr"> {
  const pr = item.pr === null ? null : { url: item.pr.url, number: item.pr.number };
  const why = item.reason === null || item.reason === "" ? "" : `: ${safe(item.reason)}`;
  // A skip's reason names its own run and PR; the item's PR here would be a second, unrelated one.
  if (item.check === "skipped" || item.check === "abandoned") return { here: `${item.check}${why}`, pr: null };
  if (item.check === "done") return { here: "done", pr };
  const waiting = `waiting, ${ordinal(item.place)} of ${run.total}`;
  const lane = lanes.find((l) => l.parent_run_id === run.run_id)?.lanes.some((l) => l.item === item.path && l.put_off === undefined) === true;
  if (lane) {
    const w = runItemWords(item.path, run.run_id, lanes);
    const at = pr ?? full(w.pr);
    if (w.badge === "Needs you") return { here: "being built, and it asks you a question", pr: at };
    if (w.badge === "Working") return { here: "being built", pr: at };
    if (w.badge === "Finishing") return { here: "merged, being closed out", pr: at };
    return at === null ? { here: waiting, pr: null } : { here: "built, its PR isn't merged yet", pr: at };
  }
  if (item.current && item.current_status === "awaiting_merge") return { here: "built, its PR waits to be merged", pr };
  if (item.current) return { here: running ? "being built" : "started, not finished", pr };
  return { here: waiting, pr };
}

/** The run's state in the words of its own card, else its file's. */
function stateBadge(run: LoomwrightHoldingRun, reads: PlanRunReads): { readonly badge: OtherRun["badge"]; readonly running: boolean } {
  const state = planRunState({ runs: [{ run_id: run.run_id, status: run.status, origin: run.origin, parallel: null, waves: null, own: true }] }, reads);
  if (state.kind === "running") return { badge: { tone: "accent", words: "Running" }, running: true };
  if (state.kind === "parked") return { badge: { tone: "attention", words: state.run.stranded ? "Stranded" : "Parked" }, running: false };
  return { badge: statusBadge({ status: run.status, origin: run.origin } as Run), running: run.status === "running" };
}

/** What a row's mark names, from the last requirements read; an older kernel sends no runs, so no row has a mark. */
export function otherRunsOf(workspace: number, files: Pick<RequirementsResponse, "holding_runs" | "waiting"> | undefined, reads: PlanRunReads): OtherRunsOf {
  const held = new Map<string, { readonly run: LoomwrightHoldingRun; readonly item: Held }[]>();
  for (const run of files?.holding_runs ?? []) {
    for (const item of run.items) {
      const list = held.get(item.path) ?? [];
      // A Queue that names an item twice is still one run.
      if (!list.some((h) => h.run === run)) held.set(item.path, [...list, { run, item }]);
    }
  }
  const waiting = files?.holding_runs === undefined ? [] : (files.waiting ?? []);
  return (shown) => {
    const runs = (held.get(shown.path) ?? [])
      .filter(({ run }) => run.run_id !== shown.run && (run.status !== "done" || shown.open))
      .map(({ run, item }): OtherRun => {
        const { badge, running } = stateBadge(run, reads);
        return { key: run.run_id, name: runName(run), href: automateRunLink(workspace, run.run_id), badge, ...standing(run, item, running, reads.lanes) };
      });
    const queues = new Map(waiting.filter((w) => w.path === shown.path).map((w) => [w.queue_id, w]));
    const queued = [...queues.values()]
      .slice(shown.queued === true ? 1 : 0)
      .map((w): OtherRun => ({ key: `queue-${w.queue_id}`, name: w.title === undefined ? "A queued run" : planName({ path: "", title: w.title }), href: workspaceLink(workspace, "queue"), badge: { tone: "neutral", words: "Queued" }, here: "waiting for the run to start", pr: null }));
    return [...runs, ...queued];
  };
}

export const otherRunsTitle = (n: number): string => (n === 1 ? "Also in another run" : `Also in ${n} other runs`);

/** The whole mark in words, for a screen reader. */
export function otherRunsWords(runs: readonly OtherRun[]): string {
  return `${otherRunsTitle(runs.length)}. ${runs.map((r) => `${r.name}, ${r.badge.words.toLowerCase()}. This item: ${r.here}${r.pr === null ? "" : `, PR ${r.pr.number}`}.`).join(" ")}`;
}
