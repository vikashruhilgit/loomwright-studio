// What the kill switch could not stop (D240). `POST /stop-all` answers yes once the switch is on, even when a session or a
// lane of a parallel run may still be running, so its answer is read here: for the menu, the tray and Budget & audit.
// Every name and reason comes from outside the app and is made safe (`safeWords`).
import { type Failure, safeWords } from "../../components/Failure/failure-model";

/** Sessions that were over before the stop (as `studio stop --all` reads them, `kernel/src/cli/index.ts`). */
const ALREADY_ENDED: ReadonlySet<unknown> = new Set(["completed", "interrupted", "failed:auth"]);
/** The lane outcomes that leave nothing running, so not `started_again` (`LaneStopOutcome`, `kernel/src/loomwright/lanes.ts`). */
const LANE_STOPPED: ReadonlySet<unknown> = new Set(["removed", "stopped", "not_running"]);
/** The most named in the sentence; the details name them all. */
const MAX_NAMED = 3;

type Obj = Readonly<Record<string, unknown>>;
const objs = (value: unknown): readonly Obj[] => (Array.isArray(value) ? value.filter((v): v is Obj => typeof v === "object" && v !== null) : []);
const words = (value: unknown, otherwise: string): string => (typeof value === "string" && value.trim() !== "" ? safeWords(value) : otherwise);

/** The same, when the switch was released before the answer came: it is no longer on. */
export const NOT_ALL_WAS_STOPPED = "Something may not have been stopped.";

export interface NotStopped {
  readonly name: string;
  readonly why: string;
}

/** The sessions and lanes the answer does not confirm as stopped. Anything it can't place counts as not confirmed. */
export function notStopped(body: unknown): readonly NotStopped[] {
  const answer = (typeof body === "object" && body !== null ? body : {}) as Obj;
  const sessions = objs(answer.sessions)
    .filter((s) => s.status !== "stopped" && s.ended_on_its_own !== true && !ALREADY_ENDED.has(s.status))
    .map((s) => ({ name: `session #${typeof s.id === "number" ? s.id : "?"}`, why: words(s.error, words(s.status, "unknown")) }));
  const runs = objs(answer.lanes).flatMap((r) => {
    const run = `run ${words(r.parent_run_id, "?")}`;
    const lanes = objs(r.lanes)
      .filter((l) => !LANE_STOPPED.has(l.outcome))
      .map((l) => ({ name: `lane ${words(l.lane, "?")} of ${run}`, why: words(l.detail, words(l.outcome, "unknown")) }));
    return typeof r.error === "string" ? [...lanes, { name: `the lanes of ${run}`, why: words(r.error, "unknown") }] : lanes;
  });
  // The whole step failed, so no run's lanes are known.
  const all = typeof answer.lanes === "object" && answer.lanes !== null && !Array.isArray(answer.lanes) ? [{ name: "the lanes of the running runs", why: words((answer.lanes as Obj).error, "unknown") }] : [];
  return [...sessions, ...runs, ...all];
}

/** "a, b and c", the first few of them. */
export function namesOf(left: readonly NotStopped[]): string {
  const names = left.slice(0, MAX_NAMED).map((l) => l.name);
  if (left.length > MAX_NAMED) names.push(`${left.length - MAX_NAMED} more`);
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export const NOT_ALL_STOPPED = "The kill switch is on, but something may still be running.";

/** The failure to show for a kill switch that went on without stopping everything; `undefined` when it did. */
export function notStoppedFailure(body: unknown, at: Date = new Date()): Failure | undefined {
  const left = notStopped(body);
  if (left.length === 0) return undefined;
  return {
    text: `Studio couldn't confirm that ${namesOf(left)} stopped. Look at Sessions and Lanes.`,
    report: { action: "The kill switch", request: "POST /stop-all", at: at.toISOString(), happened: "unknown", result: "It is on, but not everything is confirmed stopped", code: "not_all_stopped", more: left.map((l) => ["Not stopped", `${l.name}: ${l.why}`]) },
  };
}
