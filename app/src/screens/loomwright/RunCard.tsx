// D188: one card per live or parked run of this checkout on the Runs tab: what it is, how far it got, what it waits on
// the owner for, the lanes still at work, and the plan it runs (which then has no second row). Questions are answered
// and the run is resumed on the Queue tab; lanes are controlled on the Lanes tab. The card links there and starts
// nothing. Every run-file, plan and kernel value renders as React text only.
import { useEffect, useRef } from "react";
import { Badge } from "../../components/Badge/Badge";
import { ClippedValue } from "../../components/CopyValue/CopyValue";
import { openExternalUrl } from "../integrations/actions";
import { safe } from "../settings/model";
import { approvalCardLink } from "../approvals/LaneQuestionAnswer";
import { PlanItems } from "./PlanRows";
import { ItemBox, type ItemContext } from "./RequirementItems";
import type { SharedItem } from "./requirement-groups";
import "./requirements.css";
import type { TabProps } from "./ProjectTabs";
import { RunOpened } from "./RunDetails";
import { EarlierTries } from "./lane-tries";
import { Chevron } from "./parts";
import { SlowedLine } from "./slowed";
import { itemKey, prWords, waveProgressText } from "./planRun";
import type { PlanRunReads } from "./planRun";
import { laneLink, lanesLink, workspaceLink } from "./route";
import { HeldElsewhereLines } from "./HeldElsewhereLines";
import { SetupStopLines } from "./SetupStopLines";
import { CLAIMED_ELSEWHERE } from "./held-elsewhere";
import { cardLaneWords, cardRunning, itemsDone, lanesMergeAlone, parkedWords, planName, runName, runTimes, splitLanes } from "./runs-model";
import type { CardLane, PlanRowView, RunCardView, RunNeed } from "./runs-model";
import { useKept } from "../../shell/navigation";

/** Scrolls its element into view once, when a link opened it. */
export function useOpenedByLink<T extends HTMLElement>(linked: boolean): React.RefObject<T | null> {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (linked) ref.current?.scrollIntoView?.({ block: "start" });
  }, [linked]);
  return ref;
}

/** A PR named by its number: a button that opens a full pull URL through the app's allowlist, else plain text. */
function PrMark({ api, pr }: { readonly api: TabProps["api"]; readonly pr: string | null }) {
  const words = prWords(pr);
  if (pr === null || words === null) return null;
  if (!/^https:\/\//.test(pr)) return <span>{words}</span>;
  return (
    <button type="button" className="loomwright-link" title={safe(pr)} data-testid="loomwright-run-pr" onClick={() => void openExternalUrl(api, pr)}>
      {words}
    </button>
  );
}

/** One thing the run itself waits on the owner for; a lane's own wait is on its lane row. */
function NeedLine({ api, workspace, need }: { readonly api: TabProps["api"]; readonly workspace: number; readonly need: RunNeed }) {
  const queue = (words: string) => (
    <a className="loomwright-link" href={workspaceLink(workspace, "queue")}>
      {words}
    </a>
  );
  return (
    <p className="lw-runs-need" data-testid="loomwright-run-need" data-kind={need.kind}>
      {need.kind === "parked" ? (
        <>
          {need.setup !== undefined ? <SetupStopLines stopped={need.setup} /> : need.reason === CLAIMED_ELSEWHERE && !need.stranded ? <HeldElsewhereLines held={need.held} /> : <span>{parkedWords(need)}</span>}{" "}
          {need.setup?.card !== undefined ? null : queue("Resume in Queue")}
        </>
      ) : need.kind === "question" ? (
        <>
          <span>The run asks you a question.</span>{" "}
          {need.approval === null ? null : (
            <a className="loomwright-link" href={approvalCardLink(need.approval)}>
              Answer in Approvals
            </a>
          )}
        </>
      ) : (
        <>
          <span>
            {need.wave === true ? "Its wave PR " : ""}
            {prWords(need.pr) === null ? (need.wave === true ? "" : "Its PR") : <PrMark api={api} pr={need.pr} />}
            {" waits for your merge."}
          </span>{" "}
          {need.wave === true ? null : queue("Open in Queue")}
        </>
      )}
    </p>
  );
}

function LaneRow({ api, workspace, runId, lane, tries, alone }: { readonly api: TabProps["api"]; readonly workspace: number; readonly runId: string; readonly lane: CardLane; readonly tries: readonly CardLane[]; readonly alone: boolean }) {
  const asks = lane.questions > 0 || lane.state === "awaiting_input";
  const waits = asks || (alone && lane.state === "awaiting_merge");
  return (
    <li className="lw-runs-lane" data-testid="loomwright-automate-lane" data-lane={lane.lane} data-state={lane.state} data-needs={waits ? "true" : undefined}>
      <a className="loomwright-link loomwright-mono" href={laneLink(workspace, runId, lane.lane)} aria-label={`Open lane ${safe(lane.lane)}`}>
        {safe(lane.lane)}
      </a>
      <span className="lw-runs-lane-item" title={lane.item === null ? undefined : safe(lane.item)}>
        {lane.item === null ? "No item yet" : safe(itemKey(lane.item))}
      </span>
      <span className="lw-runs-lane-state">
        <span>{cardLaneWords(lane, alone)}</span>
        <PrMark api={api} pr={lane.pr} />
        {asks ? (
          <a className="loomwright-link" href={workspaceLink(workspace, "queue")} data-testid="loomwright-automate-lane-question">
            Answer in Queue
          </a>
        ) : null}
      </span>
      <EarlierTries tries={tries} />
    </li>
  );
}

/** The plan this run works through. Items of it that the run does not hold are counted, never offered to Start here. */
function CardPlan({ row, held, reads }: { readonly row: PlanRowView; readonly held: ReadonlySet<string>; readonly reads: PlanRunReads }) {
  const [open, setOpen] = useKept(`run-plan:${row.plan.path}`, false);
  const listId = `loomwright-plan-${row.plan.path}`;
  const outside = row.view.items.filter((i) => i.pending && !held.has(itemKey(i.path))).length;
  return (
    <div className="lw-runs-plan" data-testid="loomwright-run-plan" data-plan={row.plan.path}>
      <button type="button" className="loomwright-disclose" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}>
        <Chevron />
        <span>
          {`Plan: ${planName(row.plan)}`}
          {outside === 0 ? null : <span className="loomwright-quiet">{` · ${outside} of its items ${outside === 1 ? "isn't" : "aren't"} in this run`}</span>}
        </span>
      </button>
      {open ? <PlanItems id={listId} row={row} lanes={reads.lanes} /> : null}
    </div>
  );
}

/**
 * D193: the items this run still holds, the same ones Requirements lists under it. An item whose lane has a row above is
 * counted, not listed twice.
 */
function ItemsLeft({ run, items, lanes, ctx }: { readonly run: string; readonly items: readonly SharedItem[]; readonly lanes: readonly CardLane[]; readonly ctx: ItemContext }) {
  const [open, setOpen] = useKept(`run-items-left:${run}`, true);
  if (items.length === 0) return null;
  const inLanes = new Set(lanes.flatMap((l) => (l.item === null ? [] : [itemKey(l.item)])));
  const rest = items.filter((i) => !inLanes.has(itemKey(i.file?.path ?? i.key)));
  const above = items.length - rest.length;
  const words = `${items.length} ${items.length === 1 ? "item" : "items"} left${above === 0 ? "" : rest.length === 0 ? ", in the lanes above" : `: ${above} in the lanes above, ${rest.length} more here`}`;
  if (rest.length === 0) return <p className="loomwright-quiet" data-testid="loomwright-run-items-left">{words}</p>;
  return (
    <>
      <button type="button" className="loomwright-disclose" aria-expanded={open} data-testid="loomwright-run-items-left" onClick={() => setOpen(!open)}>
        <Chevron />
        {words}
      </button>
      {open ? <ItemBox label={`Items left in ${run}`} items={rest} ctx={ctx} brief /> : null}
    </>
  );
}

const STATE_BADGE = { running: { tone: "accent", words: "Running" }, parked: { tone: "attention", words: "Parked" }, stranded: { tone: "attention", words: "Stranded" } } as const;

export function RunCard({ api, workspace, pollMs, card, plan, reads, items, itemCtx, open, toggle, linked }: { readonly api: TabProps["api"]; readonly workspace: number; readonly pollMs: number; readonly card: RunCardView; readonly plan: PlanRowView | undefined; readonly reads: PlanRunReads; /** The items of the shared list this run holds. */ readonly items: readonly SharedItem[]; readonly itemCtx: ItemContext; readonly open: boolean; readonly toggle: () => void; readonly linked: boolean }) {
  const { run, state, lanes, needs } = card;
  const ref = useOpenedByLink<HTMLLIElement>(linked);
  const kind = state.kind === "parked" ? (state.run.stranded ? "stranded" : "parked") : cardRunning(card) ? "running" : "parked";
  const alone = lanesMergeAlone(run);
  const { active, rest } = splitLanes(lanes, alone);
  // A per-PR run has no wave to report: its lanes' rows and counts already say it.
  const waves = alone ? null : waveProgressText(run.waves);
  const name = runName(run);
  const openedId = `loomwright-automate-${run.run_id}`;
  const share = run.items.length === 0 ? 0 : Math.round((run.checked / run.items.length) * 100);
  const times = runTimes({ first_at: run.first_at, last_at: null });
  return (
    <li ref={ref} className="lw-runs-card" data-testid="loomwright-run-card" data-run={run.run_id} data-state={state.kind === "reading" ? "reading" : kind} data-needs={needs.length}>
      <div className="lw-runs-card-head">
        <h4 className="lw-runs-name">{name}</h4>
        <span className="lw-runs-badges">
          <Badge tone={STATE_BADGE[kind].tone}>{STATE_BADGE[kind].words}</Badge>
          {needs.length === 0 || kind !== "running" ? null : <Badge tone="attention">{needs.length === 1 ? "1 thing needs you" : `${needs.length} things need you`}</Badge>}
        </span>
        <span className="lw-runs-links">
          <a className="loomwright-link" href={workspaceLink(workspace, "queue")} data-testid="loomwright-automate-queue">
            Queue
          </a>
          {lanes.length === 0 ? null : (
            <a className="loomwright-link" href={lanesLink(workspace, run.run_id)} data-testid="loomwright-automate-lanes-open">
              Lanes
            </a>
          )}
        </span>
      </div>
      <div className="lw-runs-facts loomwright-quiet">
        <span data-testid="loomwright-automate-facts">{[itemsDone(run), run.parallel === null || run.parallel === 0 ? null : `${run.parallel} lanes at once`, times === null ? null : `started ${times}`].filter((p) => p !== null).join(" · ")}</span>
        <ClippedValue value={safe(run.run_id)} what="run id" mono />
      </div>
      {run.items.length === 0 ? null : (
        <div className="lw-runs-bar" role="progressbar" aria-label={`Items done in ${name}`} aria-valuemin={0} aria-valuemax={run.items.length} aria-valuenow={run.checked}>
          <span style={{ width: `${share}%` }} />
        </div>
      )}
      {kind === "running" ? <SlowedLine slowed={run.slowed} /> : null}
      {state.kind === "reading" ? <p className="loomwright-quiet">Studio hasn't read whether this run is parked yet.</p> : null}
      {needs
        .filter((n) => n.kind === "parked" || n.lane === null)
        .map((n, i) => (
          <NeedLine key={i} api={api} workspace={workspace} need={n} />
        ))}
      {waves === null ? null : <p data-testid="loomwright-plan-run-progress">{waves}</p>}
      {active.length === 0 ? null : (
        <ul className="lw-runs-lanes" aria-label={`Lanes at work in ${name}`} data-testid="loomwright-automate-lanes">
          {active.map(({ lane, tries }) => (
            <LaneRow key={lane.lane} api={api} workspace={workspace} runId={run.run_id} lane={lane} tries={tries} alone={alone} />
          ))}
        </ul>
      )}
      {rest === "" ? null : <p className="loomwright-quiet" data-testid="loomwright-automate-lanes-rest">{`${active.length === 0 ? "Lanes" : "Other lanes"}: ${rest}.`}</p>}
      <ItemsLeft run={run.run_id} items={items} lanes={active.map((a) => a.lane)} ctx={itemCtx} />
      {plan === undefined ? null : <CardPlan row={plan} held={new Set(run.items.map((i) => itemKey(i.path)))} reads={reads} />}
      <button type="button" className="loomwright-disclose" aria-expanded={open} aria-controls={openedId} onClick={toggle} aria-label={`Items, speed and timeline of ${name}`}>
        <Chevron />
        Items, speed and timeline
      </button>
      {open ? <RunOpened id={openedId} api={api} workspace={workspace} run={run} pollMs={pollMs} finished={false} otherRuns={itemCtx.otherRuns} /> : null}
    </li>
  );
}
