// One time a trigger fired, or should have (D326): what happened, what came of it, why not, and the way to the playbook,
// the trigger and the session it started. All of it is what the kernel stored; what it didn't keep is said as such.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { AutomationHistoryRow, AutomationHistoryRowResponse, AutomationStarted, StudioBridge, Trigger } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { ReadSentence, isDown } from "../../components/Failure/ReadFailure";
import { Crumb, useCrumbFocus } from "../../shell/Crumb";
import { usePlaceName } from "../../shell/navigation";
import { useLiveStore, useResource } from "../../store/react";
import { when } from "../chat/model";
import { runItemText, runTokensText, runWhyText, safe } from "../playbooks/model";
import { INTEGRATIONS_HASH, type Reply, SCHEDULES_TEST_IDS as IDS, linksToIntegrations } from "../schedules/model";
import { Skeleton } from "../schedules/parts";
import { useFeedRefetch } from "../schedules/useSchedule";
import { newestHistoryEventId } from "./HistoryList";
import { resultOf, startedResult, whatHappened, whyNot } from "./history";
import { HISTORY_NAME, playbookHash, triggerHash } from "./route";
import { startWords } from "./rows";
import { ask } from "./useAutomationHistory";

const SessionLink = ({ id }: { readonly id: number }) => <a className="pb-link" href={`#/sessions/${id}`}>{`Open session #${id}`}</a>;

function Started({ started }: { readonly started: AutomationStarted }) {
  const result = startedResult(started);
  let about: ReactNode;
  if (started.kind === "run") {
    const { run } = started;
    const why = runWhyText(run, when);
    about = (
      <>
        {run.item_ref === null ? null : <b>{runItemText(run)}</b>}
        <span className="auto-quiet">{`Started ${when(run.started)}${run.ended === null ? "" : `, ended ${when(run.ended)}`} · ${runTokensText(run)} · version ${run.version}`}</span>
        {why === "" ? null : <span>{why}</span>}
        {run.status === "deferred" && typeof run.deferred_reason === "string" ? <span>{`It put this off: ${safe(run.deferred_reason)}`}</span> : null}
        {run.session === null ? <span className="auto-quiet">It has no session.</span> : <SessionLink id={run.session} />}
      </>
    );
  } else if (started.kind === "session") about = <SessionLink id={started.session} />;
  else about = <span className="auto-quiet">{started.error !== null ? safe(started.error) : started.state === "waiting" ? "It is in line and starts by itself." : "What it became wasn't kept."}</span>;
  return (
    <li data-testid="automations-started">
      <Badge tone={result.tone}>{result.text}</Badge>
      {about}
    </li>
  );
}

function Facts({ row, trigger, triggersRead, now }: { readonly row: AutomationHistoryRow; readonly trigger: Trigger | undefined; readonly triggersRead: boolean; readonly now: Date }) {
  const result = resultOf(row);
  const missed = row.kind === "trigger_missed";
  return (
    <>
      <div className="auto-head">
        <h2 data-testid="automations-fire-title">{whatHappened(row, trigger, now)}</h2>
        <Badge tone={result.tone}>{result.text}</Badge>
      </div>
      <dl className="auto-facts auto-fire-facts">
        <dt>When</dt>
        <dd>{when(row.at)}</dd>
        {row.scheduled_at === null || Math.abs(Date.parse(row.at) - Date.parse(row.scheduled_at)) < 60_000 ? null : (
          <>
            <dt>Was due</dt>
            <dd>{when(row.scheduled_at)}</dd>
          </>
        )}
        <dt>Started by</dt>
        <dd>{trigger !== undefined ? <a className="pb-link" href={triggerHash(trigger.id)}>{startWords(trigger, now)}</a> : triggersRead ? "A trigger that has been deleted" : "…"}</dd>
        {row.playbook !== null ? (
          <>
            <dt>Playbook</dt>
            <dd>
              <a className="pb-link" href={playbookHash(row.playbook.id)}>
                {safe(row.playbook.name)}
              </a>
            </dd>
          </>
        ) : row.name === "" ? null : (
          <>
            <dt>What for</dt>
            <dd>{safe(row.name)}</dd>
          </>
        )}
        {missed ? (
          <>
            <dt>Why not</dt>
            <dd>
              {whyNot(row.reason)} {linksToIntegrations(row) ? <a className="pb-link" href={INTEGRATIONS_HASH} data-testid={IDS.fireLink}>Connect it in Integrations</a> : null}
            </dd>
          </>
        ) : null}
      </dl>
      {missed ? null : (
        <section aria-labelledby="auto-came">
          <h3 className="auto-sub" id="auto-came">
            What came of it
          </h3>
          {row.count === null ? (
            <p>{row.action === "notify" ? "You got a notice with these words." : "This one is from before Studio kept what each start led to. The playbook's own page lists its runs."}</p>
          ) : row.count === 0 ? (
            <p>There was nothing new, so nothing was started.</p>
          ) : (
            <ul className="auto-started">
              {row.started.map((s, i) => (
                <Started key={s.kind === "run" ? `r${s.run.id}` : s.kind === "session" ? `s${s.session}` : `q${i}`} started={s} />
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
}

export function FireDetail({ api, id, onUp }: { readonly api: StudioBridge; readonly id: number; readonly onUp: () => void }) {
  const triggersRes = useResource("triggers", api);
  const { connection, eventLog } = useLiveStore(api);
  const [row, setRow] = useState<AutomationHistoryRow | undefined>(undefined);
  const [latest, setLatest] = useState<Reply<AutomationHistoryRowResponse> | undefined>(undefined);
  const turn = useRef(0);
  const read = useCallback(() => {
    turn.current += 1;
    const mine = turn.current;
    void ask(() => api.request<AutomationHistoryRowResponse>({ method: "GET", path: "/automations/history/:id", params: { id } })).then((reply) => {
      if (turn.current !== mine) return;
      setLatest(reply);
      if (reply.kind === "ok") setRow(reply.body.row);
    });
  }, [api, id]);
  useEffect(() => {
    read();
    return () => {
      turn.current += 1;
    };
  }, [read]);
  useFeedRefetch(newestHistoryEventId(eventLog), read);
  const live = connection.state === "live";
  const failed = latest !== undefined && latest.kind !== "ok";
  useEffect(() => {
    if (live && failed && isDown(latest)) read();
  }, [live, failed, latest, read]);

  const name = row === undefined ? "One time" : when(row.at);
  usePlaceName(row === undefined ? undefined : `${HISTORY_NAME}, ${name}`);
  const triggers = triggersRes?.data?.triggers;
  const crumb = useCrumbFocus(id);
  return (
    <div className="automations" data-testid="automations-fire" data-id={id}>
      <Crumb ref={crumb} className="auto-crumb" parent={HISTORY_NAME} current={name} onBack={onUp} />
      {latest !== undefined && latest.kind !== "ok" ? (
        latest.kind === "refused" && latest.status === 404 ? (
          <p className="auto-none" role="status">This isn't in the history any more.</p>
        ) : (
          <ReadSentence latest={latest} step={{ action: "Read one time in the history", request: "GET /automations/history/:id" }} of={id} down="The kernel isn't answering.">
            {(why) => <p className="auto-none" role="alert">{row === undefined ? why : `Last known: it couldn't be read again. ${why}`}</p>}
          </ReadSentence>
        )
      ) : null}
      {row !== undefined ? <Facts row={row} trigger={triggers?.find((t) => t.id === row.trigger_id)} triggersRead={triggers !== undefined} now={new Date()} /> : latest === undefined ? <Skeleton testId="automations-fire-loading" what="this one" /> : null}
    </div>
  );
}
