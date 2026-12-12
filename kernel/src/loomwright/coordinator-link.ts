// D82: which kernel session coordinates a parallel `/automate` run (`lane_runs.coordinator_session`), written in ONE place.
//
// Every coordinator-scoped mechanism reads that link: the lane-integration merge gate (`./lane-integration-gate.ts`), the
// lane answer, note and card (`./lane-view.ts`, `./lane-note.ts`, `./lane-card.ts`), the wake (`./coordinator-wake.ts`),
// auto-resume's env (`./auto-resume.ts`) and the lane watch's stop (`./lane-watch.ts`). Before D82 only the lane watch's
// 15 s timer wrote it, and only for a backlog or resume launch, so a coordinator the kernel started by any other path was
// never the run's coordinator. Seen live 2026-12-12 (run automate-2026-12-09-005520): the Manager answered session 505's
// question, the kernel continued the run in session 507 (`kind: "continue"`, `of: "resume"`), and 507's lane-integration
// merge in L9 was denied `checkout_confinement` (event 112267) because `lane_runs` still named 505.
//
// Now every start of a coordinator session links it here at start (`../automate/launch.ts` `startRun`: the owner's
// Resume, the D63 wake, and a continuation carrying an owner, Manager or approval answer), and the lane watch links a new
// backlog run here once Loomwright has made its run id (`linkLaneRuns`). A newer session replaces the older link; an
// older one never replaces a newer one. Nothing here widens a gate: each mechanism still checks its own facts.
import type { Store } from "../store/store.js";
import { resolvedPath } from "../protected-paths.js";

/** One run a coordinator session coordinates. */
export interface CoordinatorRun {
  readonly parentRunId: string;
  /** The command the owner started the run with (`lane-answer --owner-command`). */
  readonly ownerCommand: string;
}

/** The owner command of a parallel run resumed by id (`lane_runs.owner_command`). */
export function resumeOwnerCommand(runId: string): string {
  return `/loomwright:automate --resume ${runId}`;
}

/**
 * Link `session` (crew member `agent`) as the coordinator of `run` in `checkout` (resolved on disk, as the lane watch
 * always stored it). A newer session replaces the link and reopens a settled row; an older or the same session changes
 * nothing. Answers whether the row changed.
 */
export function linkCoordinator(store: Store, checkout: string, run: CoordinatorRun, session: number, agent: string, at: Date): boolean {
  return (
    store
      .prepare(
        `INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (checkout, parent_run_id) DO UPDATE SET coordinator_session = excluded.coordinator_session, agent = excluded.agent,
           owner_command = excluded.owner_command, linked_at = excluded.linked_at, settled_at = NULL
         WHERE excluded.coordinator_session > lane_runs.coordinator_session`,
      )
      .run(resolvedPath(checkout), run.parentRunId, session, agent, run.ownerCommand, at.toISOString()).changes > 0
  );
}

/** The unsettled runs `session` is linked to as coordinator in `checkout` (raw or resolved spelling). */
export function linkedRunsOf(store: Store, session: number, checkout: string): CoordinatorRun[] {
  return store
    .prepare<[number, string, string], { parent_run_id: string; owner_command: string }>(
      "SELECT parent_run_id, owner_command FROM lane_runs WHERE coordinator_session = ? AND checkout IN (?, ?) AND settled_at IS NULL ORDER BY id",
    )
    .all(session, checkout, resolvedPath(checkout))
    .map((r) => ({ parentRunId: r.parent_run_id, ownerCommand: r.owner_command }));
}

/** The session linked as `runId`'s coordinator in `checkout` (raw or resolved spelling), settled or not, or `undefined`. */
export function linkedCoordinatorOf(store: Store, checkout: string, runId: string): number | undefined {
  return store
    .prepare<[string, string, string], number>("SELECT MAX(coordinator_session) FROM lane_runs WHERE parent_run_id = ? AND checkout IN (?, ?)")
    .pluck()
    .get(runId, checkout, resolvedPath(checkout)) ?? undefined;
}

/**
 * The runs a coordinator session the kernel is starting will coordinate, known at start: the resumed run (a resume, a
 * wake, or a continuation of either, which carries the run id), and every run the session it continues was linked to (a
 * continuation of a new backlog run, whose id Loomwright made after that launch). A new backlog run's id is not known
 * yet: the lane watch links it (`linkLaneRuns`). Pure but for the store read.
 */
export function runsAtStart(store: Store, checkout: string, resumedRunId: string | undefined, continuedFrom: number | undefined): CoordinatorRun[] {
  const out = new Map<string, CoordinatorRun>();
  if (resumedRunId !== undefined) out.set(resumedRunId, { parentRunId: resumedRunId, ownerCommand: resumeOwnerCommand(resumedRunId) });
  if (continuedFrom !== undefined) for (const r of linkedRunsOf(store, continuedFrom, checkout)) if (!out.has(r.parentRunId)) out.set(r.parentRunId, r);
  return [...out.values()];
}
