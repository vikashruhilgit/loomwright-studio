// D188: the Runs tab's plan docs. Ready to start: a plan with items to start and no unfinished run of its own, each with
// Start (`PageStart.tsx`, unchanged). A plan whose run is on a card shows there. Every other plan has nothing to start,
// so it has no Start: it waits behind a control that counts it, and its row says which run has its items. The plans are
// joined to the backlog board's item states by `planView` (the board stays the authority, D170, D186).
import { Badge } from "../../components/Badge/Badge";
import { safe } from "../settings/model";
import type { LaneRunView } from "../../api/contract";
import { StartButton, planStartBlock } from "./PageStart";
import type { StartContext } from "./PageStart";
import { stateWords } from "./model";
import { Chevron } from "./parts";
import { itemPlaceWords, sharedUnfinishedRuns } from "./planRun";
import { automateRunLink } from "./route";
import { planFacts, planName, restBadge, restKind, settledWords, tickedWords } from "./runs-model";
import type { PlanRowView } from "./runs-model";
import { useKept } from "../../shell/navigation";

/** A plan's items, each with where it stands, and the runs that worked on the plan. */
export function PlanItems({ id, row, lanes, workspace }: { readonly id: string; readonly row: PlanRowView; readonly lanes: readonly LaneRunView[]; readonly workspace?: number }) {
  const { plan, view } = row;
  return (
    <ul className="loomwright-items" id={id} aria-label={`Items of ${planName(plan)}`}>
      {view.items.map((item, index) => (
        <li key={`${item.path}-${index}`} className="loomwright-item" data-testid="loomwright-plan-item" data-state={item.state ?? "none"} data-place={item.place ?? undefined}>
          <span className="loomwright-quiet" data-testid="loomwright-plan-item-place">
            {item.place === "in_run" && item.queued_in !== null
              ? safe(itemPlaceWords(item.path, item.queued_in, lanes))
              : item.place === "ticked"
                ? tickedWords(item.state)
                : item.settled_by !== null && item.state !== null && item.board !== null
                  ? settledWords(item.state, item.settled_by, item.board)
                  : item.state === null
                    ? "Not on the board"
                    : stateWords(item.state)}
          </span>
          <span className="loomwright-mono"> {safe(item.path)}</span>
        </li>
      ))}
      {plan.runs.length === 0 || workspace === undefined ? null : (
        <li className="loomwright-item" data-testid="loomwright-plan-runs">
          <span className="loomwright-quiet">Runs:</span>
          {plan.runs.map((r) => (
            <a key={r.run_id} className="loomwright-link loomwright-mono" href={automateRunLink(workspace, r.run_id)}>
              {` ${safe(r.run_id)}`}
            </a>
          ))}
        </li>
      )}
    </ul>
  );
}

/** Why a plan has nothing to start, and the run that has or had its items. */
function RestWhy({ workspace, row }: { readonly workspace: number; readonly row: PlanRowView }) {
  const { plan, view, state } = row;
  const kind = restKind(row);
  const seeRuns = (ids: readonly string[]) =>
    ids.map((r) => (
      <a key={r} className="loomwright-link loomwright-mono" href={automateRunLink(workspace, r)} data-testid="loomwright-plan-all-in-run-link">
        {safe(r)}
      </a>
    ));
  if (state.kind !== "start")
    return (
      <p className="loomwright-quiet" data-testid="loomwright-plan-all-in-run">
        {"Its own run isn't finished: "}
        {seeRuns([state.runId])}
      </p>
    );
  if (kind === "in_run")
    return (
      <p className="loomwright-quiet lw-runs-why" data-testid="loomwright-plan-all-in-run">
        {`${view.inRun === 1 ? "The one item left is" : `All ${view.inRun} items left are`} in ${view.inRunIds.length === 1 ? "run" : "runs"} `}
        {seeRuns(view.inRunIds)}
      </p>
    );
  if (kind === "folder") return <p className="loomwright-quiet">{planStartBlock(plan)}</p>;
  const last = plan.runs[0];
  if (kind === "waiting" || last === undefined) return null;
  return (
    <p className="loomwright-quiet lw-runs-why">
      {"Last run: "}
      {seeRuns([last.run_id])}
    </p>
  );
}

/** One plan. With `start` it is ready and offers Start; without, it says why there is nothing to start. */
export function PlanRow({ workspace, row, lanes, start }: { readonly workspace: number; readonly row: PlanRowView; readonly lanes: readonly LaneRunView[]; readonly start: StartContext | undefined }) {
  const [open, setOpen] = useKept(`plan:${workspace}:${row.plan.path}`, false);
  const { plan, view } = row;
  const listId = `loomwright-plan-${plan.path}`;
  const folder = plan.kind === "folder" ? "" : plan.path.replace(/^\.supervisor\/requirements\//, "").replace(/\/?[^/]*$/, "");
  const badge = start === undefined ? restBadge(row) : null;
  const facts = [folder === "" ? null : safe(folder), planFacts(plan, view), plan.origin === "meta" ? "read from the meta branch" : null].filter((p) => p !== null && p !== "").join(" · ");
  const name = planName(plan);
  return (
    <li className="lw-runs-row" data-testid="loomwright-plan" data-plan={plan.path} data-pending={view.pending} data-never-run={view.neverRun ? "true" : undefined}>
      <div className="loomwright-plan-head">
        <button type="button" className="lw-runs-row-toggle" aria-expanded={open} aria-controls={listId} title={safe(plan.path)} onClick={() => setOpen(!open)}>
          <Chevron />
          <span className="lw-runs-name">{name}</span>
          {badge === null ? null : <Badge tone={badge.tone}>{badge.words}</Badge>}
        </button>
        {start === undefined ? null : <StartButton ctx={start} plan={plan} />}
      </div>
      <p className="lw-runs-facts loomwright-quiet" data-testid="loomwright-plan-facts">
        {facts}
      </p>
      {start === undefined ? (
        <RestWhy workspace={workspace} row={row} />
      ) : (
        sharedUnfinishedRuns(plan).map((r) => (
          <p key={r.runId} className="loomwright-quiet lw-runs-why" data-testid="loomwright-plan-shared-run" data-run={r.runId}>
            {`${r.items} of its items ${r.items === 1 ? "is" : "are"} in run `}
            <a className="loomwright-link loomwright-mono" href={automateRunLink(workspace, r.runId)}>
              {safe(r.runId)}
            </a>
          </p>
        ))
      )}
      {open ? <PlanItems id={listId} row={row} lanes={lanes} workspace={workspace} /> : null}
    </li>
  );
}
