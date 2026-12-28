// D80: how Studio shows Loomwright's merge-overlap check. Studio computes no overlap: every line here is built from
// Loomwright's `merge-overlap --json` (MERGE_OVERLAP_JSON v1), read by the kernel (`kernel/src/loomwright/merge-overlap.ts`).
//
// - The Lanes page: each live lane's files (Loomwright's `lane-status --json --scope`: its declared and changed files)
//   and every open PR into the base that shares one, for example
//   "PR #1157 (not in this wave) shares 4 files with L6: a, b, c, d, conflict: simple (1 file, 2 hunks)". The open PRs
//   come through Studio's GitHub connection, which is optional (invariant 5): without it the page says they can't be
//   read. The kernel reads all this on a slow timer (5 minutes), not on every poll, so this block has its own Refresh.
// - The merge approval card's "Overlaps live lanes" row (`OverlapRow`, used by `../approvals/MergeApprovalCard.tsx`).
//
// Loomwright's text (paths, lane names, reasons) renders as React text only, through `safe`.
import { useRef } from "react";
import type { ConflictGrade, LaneScope, LanesOverlapView, MergeOverlapCheck, OpenPrOverlap, OverlapLane, StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import type { BadgeTone } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { safe } from "../settings/model";
import { readLanesOverlap, usePolledRead } from "./cockpit-api";
import { Note } from "./parts";
import { LoadingLine } from "../../components/Loader/Loader";
import type { FailedReply } from "../../components/Failure/ReadFailure";
import { Unreadable } from "./reads";

/** The kernel refreshes its read this often; the page asks no more often than that while nothing is being read. */
export const OVERLAP_IDLE_POLL_MS = 5 * 60_000;

/** How many paths a line names before it says how many more. */
export const PATHS_SHOWN = 6;

/** `n` and the noun, singular for one. */
const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** A list of paths, cut at `PATHS_SHOWN` with how many more. */
export function pathList(paths: readonly string[]): string {
  const shown = paths.slice(0, PATHS_SHOWN).map((p) => safe(p));
  return paths.length > PATHS_SHOWN ? `${shown.join(", ")} and ${paths.length - PATHS_SHOWN} more` : shown.join(", ");
}

/** The PR number of a github.com PR URL, else null. */
const prNumber = (url: string | null): string | null => {
  const m = url === null ? null : /\/pull\/(\d+)$/.exec(url);
  return m === null ? null : (m[1] as string);
};

/** A lane's conflict in words: `conflict: simple (1 file, 2 hunks)`, `no conflict`, `conflict unknown (why)`. */
export function conflictWords(lane: Pick<OverlapLane, "conflict" | "conflict_grade" | "conflict_files" | "conflict_why">): string {
  if (lane.conflict === null) return "conflict not read";
  if (lane.conflict === "no") return "no conflict";
  if (lane.conflict === "unknown") return `conflict unknown${lane.conflict_why === null ? "" : ` (${safe(lane.conflict_why)})`}`;
  const files = lane.conflict_files ?? [];
  const hunks = files.reduce((n, f) => n + f.hunks, 0);
  const largest = files.reduce((n, f) => Math.max(n, f.max_hunk_lines), 0);
  const size = files.length === 0 ? "" : ` (${count(files.length, "file")}, ${count(hunks, "hunk")}${largest > 0 ? `, largest ${count(largest, "line")}` : ""})`;
  return `conflict: ${lane.conflict_grade === null ? "yes" : lane.conflict_grade}${size}`;
}

/** A grade's badge tone: a complex conflict asks for attention; the rest are facts. */
export function gradeTone(grade: ConflictGrade | null): BadgeTone {
  return grade === "complex" ? "attention" : "neutral";
}

/** One overlapping lane of one PR, for the Lanes page: `PR #1157 (not in this wave) shares 4 files with L6: …, conflict: simple (…)`. */
export function prLaneLine(pr: Pick<OpenPrOverlap, "number">, lane: OverlapLane): string {
  const regen = lane.regenerated.length === 0 ? "" : `; ${count(lane.regenerated.length, "file")} regenerated at wave build, not counted: ${pathList(lane.regenerated)}`;
  return `PR #${pr.number} (not in this wave) shares ${count(lane.shared.length, "file")} with ${safe(lane.lane)}: ${pathList(lane.shared)}, ${conflictWords(lane)}${regen}`;
}

/** One overlapping lane, for the merge card: `L6 of automate-… (PR #1155) shares 2 files: …, conflict: complex (…)`. */
export function cardLaneLine(lane: OverlapLane): string {
  const pr = prNumber(lane.pr);
  return `${safe(lane.lane)} of ${safe(lane.run)}${pr === null ? "" : ` (PR #${pr})`} shares ${count(lane.shared.length, "file")}: ${pathList(lane.shared)}, ${conflictWords(lane)}`;
}

/** What the repo's mode means for a merge, in the owner's words. */
export const MODE_WORDS: Readonly<Record<string, string>> = Object.freeze({
  warn: "Warn: Loomwright shows the overlap and the merge goes on.",
  refuse: "Refuse: Loomwright holds a merge with a complex conflict; a simple one goes on and the lane resolves it at its next base merge.",
  off: "Off: Loomwright doesn't check.",
});

// ---- The merge card's row ----------------------------------------------------------------------------------------------

/** The merge approval card's "Overlaps live lanes" row body: lanes and files, "No live lane shares a file", or "Couldn't check: <why>". */
export function OverlapRow({ check, reading }: { readonly check: MergeOverlapCheck | null; readonly reading: boolean }) {
  if (check === null) return <span className="approvals-merge-missing" data-testid="merge-overlap-state" data-state="reading">{reading ? <LoadingLine text="Checking with Loomwright…" /> : "Not checked yet."}</span>;
  if (check.kind !== "read") return <span className="approvals-merge-text" data-testid="merge-overlap-state" data-state={check.kind}>{`Couldn't check: ${safe(check.why)}`}</span>;
  const r = check.reading;
  const mode = <span className="approvals-merge-note" data-testid="merge-overlap-mode">{MODE_WORDS[r.policy.mode] ?? safe(r.policy.mode)}</span>;
  if (r.check_failed) {
    return (
      <span className="approvals-merge-text" data-testid="merge-overlap-state" data-state="check_failed">
        {`Couldn't check: ${safe(r.why ?? "Loomwright gave no reason")}`} {mode}
      </span>
    );
  }
  const lanes = r.lanes.filter((l) => l.shared.length > 0);
  if (lanes.length === 0) {
    return (
      <span className="approvals-merge-text" data-testid="merge-overlap-state" data-state="clear">
        {r.state === "own_wave" ? "No live lane shares a file (this PR is a live wave's own)." : "No live lane shares a file."}
        {r.unreadable.length === 0 ? null : <span className="approvals-merge-note">{` ${count(r.unreadable.length, "lane")} couldn't be read: ${r.unreadable.map((u) => `${safe(u.lane ?? u.run)}: ${safe(u.why)}`).join("; ")}`}</span>}
      </span>
    );
  }
  return (
    <span className="approvals-merge-text" data-testid="merge-overlap-state" data-state="overlap">
      <ul className="merge-overlap-lanes" data-testid="merge-overlap-lanes">
        {lanes.map((l) => (
          <li key={`${l.run}:${l.lane}`} data-testid="merge-overlap-lane" data-grade={l.conflict_grade ?? ""}>
            {l.conflict_grade === "complex" ? <Badge tone="attention">complex</Badge> : null} {cardLaneLine(l)}
          </li>
        ))}
      </ul>
      {mode}
    </span>
  );
}

// ---- The Lanes page ---------------------------------------------------------------------------------------------------

/** What the Lanes page shows inside one lane's block: its files and the open PRs that share them. */
export interface LaneOverlap {
  readonly scope: LaneScope | null;
  readonly prs: readonly { readonly pr: OpenPrOverlap; readonly lane: OverlapLane }[];
}

/** Per lane of run `runId`, its files and the open PRs whose check names it. Pure. */
export function lanesOverlapOf(view: LanesOverlapView, runId: string): ReadonlyMap<string, LaneOverlap> {
  const out = new Map<string, { scope: LaneScope | null; prs: { pr: OpenPrOverlap; lane: OverlapLane }[] }>();
  const at = (lane: string) => {
    let e = out.get(lane);
    if (e === undefined) {
      e = { scope: null, prs: [] };
      out.set(lane, e);
    }
    return e;
  };
  if (view.scope.state === "read") for (const s of view.scope.lanes) at(s.lane).scope = s;
  if (view.open_prs.state === "read") {
    for (const pr of view.open_prs.prs) {
      if (pr.check.kind !== "read") continue;
      for (const l of pr.check.reading.lanes) if (l.run === runId && l.shared.length > 0) at(l.lane).prs.push({ pr, lane: l });
    }
  }
  return out;
}

/** A sentence's paths: only they are in the code font. */
function PathList({ lead, paths }: { readonly lead: string; readonly paths: readonly string[] }) {
  return (
    <>
      {`${lead}: `}
      {paths.slice(0, PATHS_SHOWN).map((p, i) => (
        <span key={`${i}:${p}`}>
          {i === 0 ? null : ", "}
          <span className="loomwright-mono">{safe(p)}</span>
        </span>
      ))}
      {paths.length > PATHS_SHOWN ? ` and ${paths.length - PATHS_SHOWN} more` : null}
    </>
  );
}

/** One lane's files and overlapping PRs, for the Files row of its block. */
export function LaneFiles({ overlap }: { readonly overlap: LaneOverlap | undefined }) {
  if (overlap === undefined) return null;
  const s = overlap.scope;
  return (
    <div className="lanes-files" data-testid="lanes-files">
      {s === null ? (
        <p className="loomwright-quiet" data-testid="lanes-files-none">Loomwright reports no files for this lane.</p>
      ) : (
        <>
          <p data-testid="lanes-files-declared">{s.declared.length === 0 ? "Plans no files yet." : <PathList lead={`Plans ${count(s.declared.length, "file")}`} paths={s.declared} />}</p>
          <p data-testid="lanes-files-changed">{s.changed.length === 0 ? "Has changed no files yet." : <PathList lead={`Has changed ${count(s.changed.length, "file")}`} paths={s.changed} />}</p>
          {s.read === "ok" ? null : <p className="loomwright-quiet" data-testid="lanes-files-unread">{`Part of its files couldn't be read: ${safe(s.why ?? "no reason given")}`}</p>}
        </>
      )}
      {overlap.prs.length === 0 ? null : (
        <ul className="loomwright-items" aria-label="Open PRs that share its files" data-testid="lanes-overlap-prs">
          {overlap.prs.map(({ pr, lane }) => (
            <li key={pr.number} className="loomwright-item" data-testid="lanes-overlap-pr" data-pr={pr.number} data-grade={lane.conflict_grade ?? ""}>
              {lane.conflict_grade === "complex" ? <Badge tone="attention">complex conflict</Badge> : null}
              <span className="loomwright-item-evidence">{prLaneLine(pr, lane)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The run-level line above the lanes: whether the check exists, the open PRs' read, and Refresh. */
export function OverlapSummary({ view, reading, onRefresh, failed }: { readonly view: LanesOverlapView | null; readonly reading: boolean; readonly onRefresh: () => void; readonly failed: FailedReply | null }) {
  const refresh = (
    <Button size="row" variant="secondary" loading={reading} disabled={reading} onClick={onRefresh} data-testid="lanes-overlap-refresh">
      {reading ? "Checking…" : "Check merges again"}
    </Button>
  );
  if (view === null) {
    return (
      <div className="loomwright-bar" data-testid="lanes-overlap" data-state="reading">
        {failed === null ? <LoadingLine text="Checking open PRs against these lanes' files with Loomwright…" testId="lanes-overlap-note" className="loomwright-note" /> : <Unreadable latest={failed} route="GET /loomwright/workspaces/:id/merge-overlap">{(why) => <Note testId="lanes-overlap-note">{`The merge check can't be read now: ${why}.`}</Note>}</Unreadable>}
      </div>
    );
  }
  if (!view.supported) {
    return (
      <div className="loomwright-bar" data-testid="lanes-overlap" data-state="unsupported">
        <Note testId="lanes-overlap-note">{view.scope.state === "read" ? "" : safe(view.scope.why)}</Note>
      </div>
    );
  }
  const prs = view.open_prs;
  let words: string;
  if (prs.state !== "read") words = safe(prs.why);
  else {
    const shared = prs.prs.filter((p) => p.check.kind === "read" && p.check.reading.lanes.some((l) => l.shared.length > 0)).length;
    const failed = prs.prs.filter((p) => p.check.kind !== "read" || p.check.reading.check_failed).length;
    words = `${count(prs.prs.length, "open PR")} checked${prs.cut ? ` (the ${prs.prs.length} most recently updated of ${prs.open_count})` : ""}: ${shared === 0 ? "none shares a file with a live lane" : `${shared} ${shared === 1 ? "shares" : "share"} files with a live lane`}${failed === 0 ? "" : `; ${failed} couldn't be checked`}.`;
  }
  return (
    <div className="loomwright-bar" data-testid="lanes-overlap" data-state={prs.state}>
      <span className="loomwright-quiet" data-testid="lanes-overlap-summary">{`Merges into the base: ${words}`}</span>
      {refresh}
      {failed === null ? null : <Unreadable latest={failed} route="GET /loomwright/workspaces/:id/merge-overlap">{(why) => <span className="loomwright-quiet">{`The merge check can't be read now: ${why}.`}</span>}</Unreadable>}
    </div>
  );
}

/** The run's overlap read: the kernel's slow cache, asked again only every few minutes (or on Refresh). */
export function useLanesOverlap(api: StudioBridge, workspace: number, runId: string, pollMs: number, live: boolean) {
  const fresh = useRef(false);
  const polled = usePolledRead(
    live ? `lanes-overlap:${workspace}:${runId}` : "",
    () => {
      const f = fresh.current;
      fresh.current = false;
      return readLanesOverlap(api, workspace, runId, f);
    },
    (body) => body.reading || body.overlap === null,
    pollMs,
    OVERLAP_IDLE_POLL_MS,
  );
  const latest = polled.read.latest;
  return {
    view: polled.read.lastOk?.overlap ?? null,
    reading: polled.read.lastOk?.reading === true || polled.reading,
    failed: latest !== undefined && latest.kind !== "ok" ? latest : null,
    refresh: () => {
      fresh.current = true;
      polled.reload();
    },
  };
}
