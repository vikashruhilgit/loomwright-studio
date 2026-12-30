// "How Loomwright is doing" (D286) at `#/loomwright/doing[?project=<id>]`: one page over every saved project, from
// `GET /loomwright/doing`. It draws what Loomwright's own reports say and scores nothing (`doing-model.ts`). Opening it
// reads stored results only; Refresh asks the kernel to run the page's two reports, through the same route every other
// Loomwright page uses. It changes nothing in a run and switches nothing on or off.
//
// The parts Loomwright has no report for yet (steps, trials, reviewers) keep their place and say so.
import { Fragment, type ReactNode, type RefObject, useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import type { LoomwrightDoingAskResponse, LoomwrightDoingFeature, LoomwrightDoingFeaturePart, LoomwrightDoingProject, LoomwrightDoingResponse, LoomwrightDoingShare, LoomwrightDoingTotals, StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { FailureLine } from "../../components/Failure/Failure";
import type { Told } from "../../components/Failure/failure-model";
import { SelectField } from "../../components/Input/Input";
import { Loading, SkeletonLines } from "../../components/Loader/Loader";
import { useKept } from "../../shell/navigation";
import { replyFailed } from "../schedules/model";
import { safe } from "../settings/model";
import { type PolledRead, readDoing, readDoingAsk, refreshWorkspace, usePolledRead } from "./cockpit-api";
import { DoingAsk, SendToProductOwner, featureText, loomwrightProject } from "./DoingAsk";
import {
  type Catches,
  DOING_REPORTS,
  anyReading,
  apartText,
  catchesOf,
  costKnownText,
  costText,
  countOf,
  countsOnlyText,
  dayOf,
  featureName,
  inOrder,
  isOff,
  monthText,
  noRunsText,
  noTotalsText,
  noVerdictReasons,
  problemsOf,
  projectNames,
  readText,
  reportName,
  shownProjects,
  summaryOf,
  verdictOf,
  verdictsOf,
  versionsText,
  withRuns,
} from "./doing-model";
import { Chevron, Fold, Note } from "./parts";
import { Unreadable } from "./reads";
import { doingLink, workspaceLink } from "./route";
import "./doing.css";

type Names = ReadonlyMap<number, string>;
const nameIn = (names: Names, id: number): string => names.get(id) ?? "A project";

export interface DoingProps {
  readonly api: StudioBridge;
  /** The project the figures are for; null is all of them. */
  readonly project: number | null;
  readonly pollMs: number;
  readonly onProject: (project: number | null) => void;
  /** The palette's Refresh. */
  readonly refreshRef?: RefObject<(() => void) | null>;
  /** Told when the kernel stops or starts answering this page, so the palette's Refresh is off with the page's own. */
  readonly onOffline?: (offline: boolean) => void;
}

export function Doing({ api, project, pollMs, onProject, refreshRef, onOffline }: DoingProps) {
  const { read, reload } = usePolledRead<LoomwrightDoingResponse>(`doing:${project ?? "all"}`, () => readDoing(api, project), anyReading, pollMs);
  // Read again with the figures, so what is shown as sent is made from the ones on the page.
  const ask = usePolledRead<LoomwrightDoingAskResponse>(`doing-ask:${project ?? "all"}`, () => readDoingAsk(api, project), (a) => a.running !== null, pollMs);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState<Told | undefined>(undefined);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const view = read.lastOk;
  const { latest } = read;
  // When a report was read again, what the ask box would send is read again too.
  const readAt = view === undefined ? "" : view.projects.map((p) => p.reports.map((r) => `${r.read_at}${r.result}`).join()).join();
  const askAgain = useRef(ask.reload);
  askAgain.current = ask.reload;
  const seen = useRef("");
  useEffect(() => {
    if (seen.current !== "" && seen.current !== readAt) askAgain.current();
    if (readAt !== "") seen.current = readAt;
  }, [readAt]);
  const gone = latest?.kind === "refused" && latest.status === 404;
  const offline = latest?.kind === "unreachable";
  useEffect(() => {
    onOffline?.(offline);
  }, [onOffline, offline]);

  const refresh = async (): Promise<void> => {
    if (view === undefined || refreshing) return;
    setRefreshing(true);
    const asks = shownProjects(view).flatMap((p) => {
      const reports = DOING_REPORTS.filter((name) => p.reports.some((r) => r.report === name && r.declared));
      return p.problem !== null || reports.length === 0 ? [] : [{ id: p.workspace_id, reports }];
    });
    const replies = await Promise.all(asks.map(({ id, reports }) => refreshWorkspace(api, id, reports)));
    if (!mounted.current) return;
    setRefreshing(false);
    const told = replies.flatMap((reply) => (reply.kind === "ok" ? [] : [replyFailed(reply, { action: "Read a project again", request: "POST /loomwright/workspaces/:id/refresh", undone: "nothing was read", check: "Look at when it was last read before you press it again." })]));
    const first = told[0];
    setFailed(first === undefined || told.length === 1 ? first : { text: `For ${told.length} projects: ${first.text}`, report: first.report });
    reload();
    ask.reload();
  };
  useImperativeHandle(refreshRef, () => () => void refresh());

  const names = projectNames(view?.projects ?? []);
  let body: ReactNode;
  if (gone) {
    body = (
      <Note testId="doing-gone">
        That project is no longer saved in Studio.{" "}
        <a className="loomwright-link" href={doingLink()}>
          Show all projects
        </a>
      </Note>
    );
  } else if (view === undefined) {
    body =
      latest === undefined || latest.kind === "ok" ? (
        <Loading text="Reading the results…" testId="doing-loading">
          <SkeletonLines shape="cards" count={3} />
        </Loading>
      ) : (
        <Unreadable latest={latest} route="GET /loomwright/doing">{(why) => <Note testId="doing-unreadable">{`The results can't be read: ${why}.`}</Note>}</Unreadable>
      );
  } else if (view.projects.length === 0) {
    body = <Note testId="doing-empty">No saved projects yet, so there is nothing to show.</Note>;
  } else {
    body = <Results api={api} view={view} names={names} ask={ask} />;
  }

  return (
    <div className="doing" data-testid="doing">
      <header className="doing-head">
        <div>
          <nav aria-label="Loomwright">
            <a className="loomwright-link" href="#/loomwright">
              Loomwright
            </a>
          </nav>
          <h2 className="doing-title">How Loomwright is doing</h2>
        </div>
        <div className="doing-controls">
          <SelectField label="Project" labelHidden value={project === null || gone ? "" : String(project)} disabled={view === undefined && !gone} onChange={(e) => onProject(e.target.value === "" ? null : Number(e.target.value))} data-testid="doing-project">
            <option value="">All projects</option>
            {[...names].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </SelectField>
          <Button loading={refreshing || (view !== undefined && shownProjects(view).some((p) => p.reports.some((r) => r.running)))} disabled={view === undefined || view.projects.length === 0 || offline} onClick={() => void refresh()} data-testid="doing-refresh">
            Refresh
          </Button>
        </div>
      </header>
      {failed === undefined ? null : (
        <FailureLine report={failed.report}>
          <p className="loomwright-problem" role="alert" data-testid="doing-refresh-failed">
            {failed.text}
          </p>
        </FailureLine>
      )}
      {body}
    </div>
  );
}

function Results({ api, view, names, ask }: { readonly api: StudioBridge; readonly view: LoomwrightDoingResponse; readonly names: Names; readonly ask: PolledRead<LoomwrightDoingAskResponse> }) {
  const shown = shownProjects(view);
  const figures = ask.read.lastOk?.sends?.figures ?? [];
  const to = loomwrightProject(view.projects, view.workspace);
  const send: SendFeature = (f) => {
    const own = figures.filter((line) => line.feature === f.id).map((line) => line.text);
    return own.length === 0 ? null : <SendToProductOwner to={to} finding={`feature-${f.id}`} text={featureText(f, own)} about={featureName(f)} />;
  };
  return (
    <>
      <Problems shown={shown} names={names} />
      <Totals view={view} shown={shown} names={names} />
      <Steps />
      <div className="doing-main">
        <div className="doing-left">
          <Scorecard view={view} shown={shown} names={names} send={send} />
          <NotMeasured shown={shown} />
        </div>
        <aside className="doing-side" aria-label="Trials, a model's view and reviewers">
          <Trials />
          <DoingAsk api={api} project={view.workspace} projects={view.projects} ask={ask} />
          <Reviewers />
        </aside>
      </div>
      <Sources view={view} shown={shown} names={names} />
    </>
  );
}

/** Each project whose report failed keeps its own row, with the reason. */
function Problems({ shown, names }: { readonly shown: readonly LoomwrightDoingProject[]; readonly names: Names }) {
  const rows = shown.map((p) => ({ p, said: problemsOf(p) })).filter(({ said }) => said.length > 0);
  if (rows.length === 0) return null;
  return (
    <ul className="doing-problems" aria-label="Projects with a problem" data-testid="doing-problems">
      {rows.map(({ p, said }) => (
        <li key={p.workspace_id} data-id={p.workspace_id}>
          <strong>{nameIn(names, p.workspace_id)}</strong> <span>{said.join(" ")}</span>
        </li>
      ))}
    </ul>
  );
}

// ---- The top figures ----------------------------------------------------------------------------------------------------

function Figure({ label, big, rest, note, share, total, testId }: { readonly label: string; readonly big: string; readonly rest: string; readonly note: string; readonly share?: LoomwrightDoingShare; readonly total?: number; readonly testId: string }) {
  const part = (n: number): string => `${total === undefined || total === 0 ? 0 : Math.min(100, (n / total) * 100)}%`;
  return (
    <div className="doing-figure" role="group" aria-label={label} data-testid={testId}>
      <p className="doing-figure-line">
        <span>{label}</span>
        <span className="doing-figure-value">
          <strong>{big}</strong>
          {rest === "" ? null : ` ${rest}`}
        </span>
      </p>
      <div className="doing-bar doing-bar-wide" aria-hidden="true">
        {share === undefined ? null : (
          <>
            <span className="doing-bar-known" style={{ width: part(share.known) }} />
            <span className="doing-bar-yes" style={{ width: part(share.yes) }} />
          </>
        )}
      </div>
      <p className="loomwright-quiet">{note}</p>
    </div>
  );
}

const shareText = (s: LoomwrightDoingShare): string => (s.known === 0 ? "Not known" : `${s.yes} of ${s.known}`);
const LASTING = "No fix in 14 days";

function lastingNote(t: LoomwrightDoingTotals): string {
  const rest = t.runs - t.lasting.known - t.lasting_too_soon;
  const said = [t.lasting_too_soon === 0 ? null : `${t.lasting_too_soon} too new to say`, rest === 0 ? null : `${rest} not known or not merged`].filter((s) => s !== null);
  return said.length === 0 ? "Known for every run" : said.join(", ");
}

const missing = (n: number): string => (n === 0 ? "Known for every run" : `${n} not known`);

function Totals({ view, shown, names }: { readonly view: LoomwrightDoingResponse; readonly shown: readonly LoomwrightDoingProject[]; readonly names: Names }) {
  const have = withRuns(view.totals);
  const one = have.length === 1 ? have[0] : undefined;
  let content: ReactNode;
  if (have.length > 1) {
    content = (
      <>
        <table className="doing-table doing-totals-table" data-testid="doing-totals-apart">
          <caption className="loomwright-quiet">Shown apart: this report doesn't say which runs it counted, so adding projects could count a run twice.</caption>
          <thead>
            <tr>
              <th scope="col">Project</th>
              <th scope="col">Runs</th>
              <th scope="col">Merged</th>
              <th scope="col">Clean first time</th>
              <th scope="col">{LASTING}</th>
              <th scope="col">One review round or none</th>
              <th scope="col">Cost reported</th>
            </tr>
          </thead>
          <tbody>
            {have.map((t) => (
              <tr key={t.workspace_id}>
                <th scope="row">{nameIn(names, t.workspace_id)}</th>
                <td>{t.runs}</td>
                <td>{shareText(t.merged)}</td>
                <td>{shareText(t.clean)}</td>
                <td>{shareText(t.lasting)}</td>
                <td>{shareText(t.one_round)}</td>
                <td>{t.cost_known === 0 ? "Not reported" : `${t.cost_known} of ${t.runs}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </>
    );
  } else if (one === undefined) {
    const none = { big: "No data yet", rest: "", note: "" };
    content = (
      <>
        <div className="doing-figures" data-empty="true">
          <Figure label="Merged" {...none} testId="doing-merged" />
          <Figure label="Clean first time" {...none} testId="doing-clean" />
          <Figure label={LASTING} {...none} testId="doing-lasting" />
          <Figure label="Review rounds" {...none} testId="doing-rounds" />
        </div>
        <p className="loomwright-quiet" data-testid="doing-totals-none">
          {noTotalsText(shown, view.totals)}
        </p>
      </>
    );
  } else {
    const of = (s: LoomwrightDoingShare): { readonly big: string; readonly rest: string } => (s.known === 0 ? { big: "Not known", rest: "" } : { big: String(s.yes), rest: `of ${s.known} known` });
    content = (
      <>
        <div className="doing-figures">
          <Figure label="Merged" {...of(one.merged)} note={`${countOf(one.runs, "run", "runs")} in all, ${missing(one.runs - one.merged.known).toLowerCase()}`} share={one.merged} total={one.runs} testId="doing-merged" />
          <Figure label="Clean first time" {...of(one.clean)} note={missing(one.runs - one.clean.known)} share={one.clean} total={one.runs} testId="doing-clean" />
          <Figure label={LASTING} {...of(one.lasting)} note={lastingNote(one)} share={one.lasting} total={one.runs} testId="doing-lasting" />
          <Figure
            label="Review rounds"
            {...(one.one_round.known === 0 ? { big: "Not known", rest: "" } : { big: "1", rest: `or none, in ${one.one_round.yes} of ${countOf(one.one_round.known, "run", "runs")}` })}
            note={costKnownText(one)}
            share={one.one_round}
            total={one.one_round.known}
            testId="doing-rounds"
          />
        </div>
        {shown.length === 1 ? null : <p className="loomwright-quiet" data-testid="doing-totals-from">{`From ${nameIn(names, one.workspace_id)} only. No finished runs were read from the other ${shown.length === 2 ? "project" : `${shown.length - 1} projects`}.`}</p>}
      </>
    );
  }
  return (
    <section className="doing-totals" aria-label="Results of runs">
      {content}
    </section>
  );
}

// ---- The path of a run ------------------------------------------------------------------------------------------------------

const STEPS = ["Requirement", "Plan", "Plan review", "Build", "Checks", "Self-review", "PR review", "Merge"] as const;

function Steps() {
  const id = useId();
  return (
    <section className="doing-steps" aria-labelledby={id} data-testid="doing-steps">
      <div className="doing-section-head">
        <h3 id={id}>The path of a run</h3>
        <Badge>Not recorded yet</Badge>
        <p className="loomwright-quiet">Loomwright has no report on its steps yet, so there are no figures.</p>
      </div>
      <ol>
        {STEPS.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
    </section>
  );
}

// ---- The feature scorecard --------------------------------------------------------------------------------------------------

function CatchesCell({ said }: { readonly said: Catches }) {
  if (said.kind === "words") return <span className="loomwright-quiet">{said.text}</span>;
  return (
    <span className="doing-catches">
      <span className="doing-bar" aria-hidden="true">
        <span className="doing-bar-yes" style={{ width: `${said.ran === 0 ? 0 : Math.min(100, (said.caught / said.ran) * 100)}%` }} />
      </span>
      <span className="doing-number">{said.caught}</span>
    </span>
  );
}

function Verdicts({ feature, names }: { readonly feature: LoomwrightDoingFeature; readonly names: Names }) {
  const said = verdictsOf(feature);
  if (said.length === 0) return <span className="loomwright-quiet">Not given</span>;
  return (
    <>
      <ul className="doing-verdicts">
        {said.map((v) => (
          <li key={v.key}>
            <Badge tone={v.tone}>{v.text}</Badge>
            {said.length === 1 ? null : <span className="loomwright-quiet">{v.projects.length === 1 ? nameIn(names, v.projects[0] as number) : `${v.projects.length} projects`}</span>}
          </li>
        ))}
      </ul>
      {noVerdictReasons(feature).map((why) => (
        <p key={why} className="loomwright-quiet doing-why" data-testid="doing-why">
          {why}
        </p>
      ))}
    </>
  );
}

/** The "Send to product owner" of one feature, or nothing to send. */
type SendFeature = (feature: LoomwrightDoingFeature) => ReactNode;

function Scorecard({ view, shown, names, send }: { readonly send: SendFeature; readonly view: LoomwrightDoingResponse; readonly shown: readonly LoomwrightDoingProject[]; readonly names: Names }) {
  const id = useId();
  const features = inOrder(view.features);
  const older = countsOnlyText(shown);
  const apart = apartText(features);
  const never = shown.some((p) => p.reports.some((r) => r.report === "feature-scorecard" && r.result === "none" && r.declared));
  return (
    <section aria-labelledby={id} data-testid="doing-scorecard">
      <div className="doing-section-head">
        <h3 id={id}>Feature scorecard</h3>
        {features.length === 0 ? null : (
          <p className="loomwright-quiet" data-testid="doing-summary">
            {summaryOf(features)}
          </p>
        )}
      </div>
      {older === null ? null : <Note testId="doing-counts-only">{older}</Note>}
      {apart === null ? null : <Note testId="doing-apart">{apart}</Note>}
      {features.length === 0 ? (
        <Note testId="doing-no-features">{never ? "Not read yet. Refresh reads it." : "There is no scorecard to show."}</Note>
      ) : (
        <table className="doing-table doing-features">
          <thead>
            <tr>
              <th scope="col">Feature</th>
              <th scope="col" className="doing-number">
                Runs
              </th>
              <th scope="col">Catches</th>
              <th scope="col">Last used</th>
              <th scope="col">Verdict</th>
            </tr>
          </thead>
          <tbody>
            {features.map((f) => (
              <FeatureRows key={f.id} feature={f} names={names} send={send} />
            ))}
          </tbody>
        </table>
      )}
      {view.rules.map((rule) => (
        <p key={rule} className="loomwright-quiet doing-rule">
          {safe(rule)}
        </p>
      ))}
    </section>
  );
}

function FeatureRows({ feature, names, send }: { readonly send: SendFeature; readonly feature: LoomwrightDoingFeature; readonly names: Names }) {
  const [open, setOpen] = useKept(`doing:feature:${feature.id}`, false);
  const id = useId();
  const now = new Date();
  const all = feature.together;
  const off = isOff(feature.parts);
  const words = all === null ? "" : noRunsText(all.activity, off);
  const last = (iso: string | null): string => (iso === null ? "Not recorded" : dayOf(iso, now));
  return (
    <>
      <tr data-testid="doing-feature" data-id={feature.id}>
        <th scope="row">
          <button type="button" className="doing-feature-open" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
            <Chevron />
            <span>{featureName(feature)}</span>
          </button>
          {feature.about === null ? null : <span className="loomwright-quiet doing-about">{safe(feature.about)}</span>}
        </th>
        {all === null ? (
          <td colSpan={3} className="loomwright-quiet">
            Shown by project
          </td>
        ) : all.activity === "ran" ? (
          <>
            <td className="doing-number">{all.ran ?? "Not known"}</td>
            <td>
              <CatchesCell said={catchesOf(all.caught, all.ran, feature.parts.filter((p) => p.counted_in === null))} />
            </td>
            <td className="loomwright-quiet">{last(all.last_used)}</td>
          </>
        ) : (
          <>
            <td className="doing-number">{words}</td>
            <td className="loomwright-quiet">{words}</td>
            <td className="loomwright-quiet">{all.activity === "never_ran" ? "Never" : words}</td>
          </>
        )}
        <td>
          <Verdicts feature={feature} names={names} />
        </td>
      </tr>
      {all !== null
        ? null
        : feature.parts
            .filter((p) => p.counted_in === null && p.activity === "ran")
            .map((p) => (
              <tr key={p.workspace_id} className="doing-part" data-testid="doing-part" data-id={p.workspace_id}>
                <th scope="row">{nameIn(names, p.workspace_id)}</th>
                <td className="doing-number">{p.ran ?? "Not known"}</td>
                <td>
                  <CatchesCell said={catchesOf(p.caught, p.ran, [p])} />
                </td>
                <td className="loomwright-quiet">{last(p.last_used)}</td>
                <td />
              </tr>
            ))}
      <tr id={id} className="doing-more" hidden={!open}>
        <td colSpan={5}>{open ? (
          <>
            <FeatureMore feature={feature} names={names} />
            <p className="doing-feature-send">{send(feature)}</p>
          </>
        ) : null}</td>
      </tr>
    </>
  );
}

const STATES = { on: "On", off: "Switched off", unknown: "On or off: not known" } as const;

/** One feature's results in each project, and over time. */
function FeatureMore({ feature, names }: { readonly feature: LoomwrightDoingFeature; readonly names: Names }) {
  return (
    <ul className="doing-projects" aria-label={`${featureName(feature)} by project`} data-testid="doing-feature-more">
      {feature.parts.map((p) => (
        <li key={p.workspace_id}>
          <PartMore part={p} names={names} />
        </li>
      ))}
    </ul>
  );
}

function PartMore({ part, names }: { readonly part: LoomwrightDoingFeaturePart; readonly names: Names }) {
  const verdict = verdictOf(part);
  const off = part.state === "off";
  const caught = catchesOf(part.caught, part.ran, [part]);
  const facts: readonly (readonly [string, string])[] = [
    ["Now", part.state === null ? "Loomwright doesn't say" : `${STATES[part.state]}${part.state_reason === null ? "" : `. ${safe(part.state_reason)}`}`],
    ...(part.runs_when === null ? [] : [["When", safe(part.runs_when)] as const]),
    ["Runs", part.activity === "ran" && part.ran !== null ? (part.runs_on_record === null ? String(part.ran) : `${part.ran} of ${part.runs_on_record} on record`) : `${noRunsText(part.activity, off)}${part.problem === null ? "" : `. ${safe(part.problem)}`}`],
    ...(part.activity === "ran" ? ([["Catches", caught.kind === "words" ? caught.text : String(caught.caught)]] as const) : []),
    ["Cost", costText(part.cost)],
    ["Last used", part.last_used === null ? (part.activity === "never_ran" ? "Never" : "Not recorded") : dayOf(part.last_used, new Date())],
  ];
  return (
    <>
      <p className="doing-project-name">
        <strong>{nameIn(names, part.workspace_id)}</strong>
        {verdict === null ? null : <Badge tone={verdict.tone}>{verdict.text}</Badge>}
      </p>
      {part.counted_in === null ? null : <p className="loomwright-quiet">{`The same runs as ${nameIn(names, part.counted_in)}, so they are counted there.`}</p>}
      {part.verdict?.reason == null ? null : <p>{safe(part.verdict.reason)}</p>}
      <dl>
        {facts.map(([term, value]) => (
          <Fragment key={term}>
            <dt>{term}</dt>
            <dd>{value}</dd>
          </Fragment>
        ))}
      </dl>
      {part.months === null ? (
        <p className="loomwright-quiet">Results over time: not reported.</p>
      ) : part.months.length === 0 ? null : (
        <table className="doing-table doing-months">
          <caption>Over time</caption>
          <thead>
            <tr>
              <th scope="col">Month</th>
              <th scope="col" className="doing-number">
                Runs
              </th>
              <th scope="col">Catches</th>
            </tr>
          </thead>
          <tbody>
            {part.months.map((m) => (
              <tr key={m.month ?? "none"}>
                <th scope="row">{monthText(m.month)}</th>
                <td className="doing-number">{m.ran === null ? "Not known" : m.ran === 0 ? "Did not run" : m.ran}</td>
                <td>{m.ran === 0 ? null : <CatchesCell said={catchesOf(m.caught, m.ran, part.verdict?.value === null ? [part] : [])} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

// ---- What has no report yet ---------------------------------------------------------------------------------------------------

function Trials() {
  const id = useId();
  return (
    <section className="doing-card" aria-labelledby={id} data-testid="doing-trials">
      <div className="doing-section-head">
        <h3 id={id}>Trials</h3>
        <Badge>Not recorded yet</Badge>
      </div>
      <p className="loomwright-quiet">Loomwright has no report on trials yet. A trial will show its progress and counts here, never what it found.</p>
    </section>
  );
}

const REVIEWER_ROWS = ["Raised", "Held up", "Fixed", "Only this one"] as const;

function Reviewers() {
  const id = useId();
  return (
    <section className="doing-card" aria-labelledby={id} data-testid="doing-reviewers">
      <div className="doing-section-head">
        <h3 id={id}>Reviewers, side by side</h3>
        <Badge>Not recorded yet</Badge>
      </div>
      <table className="doing-table doing-reviewers">
        <thead>
          <tr>
            <td />
            <th scope="col">First</th>
            <th scope="col">Second</th>
          </tr>
        </thead>
        <tbody>
          {REVIEWER_ROWS.map((row) => (
            <tr key={row}>
              <th scope="row">{row}</th>
              <td>Not recorded</td>
              <td>Not recorded</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

const QUESTIONS = ["Does plan review catch real gaps?", "What did self-review miss?", "Why do PRs need more review?", "How does each AI do in each step?", "How often do runs stop to ask you?", "Do lessons stop repeat mistakes?"] as const;

function NotMeasured({ shown }: { readonly shown: readonly LoomwrightDoingProject[] }) {
  const id = useId();
  const reports = [...new Set(shown.flatMap((p) => p.new_reports))];
  const from = shown.find((p) => p.new_reports.length > 0);
  return (
    <section aria-labelledby={id} data-testid="doing-not-measured">
      <div className="doing-section-head">
        <h3 id={id}>Not measured yet</h3>
        <p className="loomwright-quiet">Each needs a record Loomwright doesn't keep yet</p>
      </div>
      <ul className="doing-questions">
        {QUESTIONS.map((q) => (
          <li key={q}>{q}</li>
        ))}
      </ul>
      {from === undefined ? null : (
        <Note testId="doing-new-reports">
          {`${versionsText([from.plugin_version])} also reports: ${reports.map(reportName).join(", ")}. This page can't show ${reports.length === 1 ? "it" : "them"} yet. `}
          <a className="loomwright-link" href={workspaceLink(from.workspace_id, "insights")}>
            Read {reports.length === 1 ? "it" : "them"} in Insights
          </a>
        </Note>
      )}
    </section>
  );
}

/** Which project's reports the figures are from, and when each was read. */
function Sources({ view, shown, names }: { readonly view: LoomwrightDoingResponse; readonly shown: readonly LoomwrightDoingProject[]; readonly names: Names }) {
  return (
    <Fold title="Where these figures are from" note={countOf(shown.length, "project", "projects")} testId="doing-sources">
      <ul className="doing-source-list">
        {shown.map((p) => {
          const notes = view.totals.find((t) => t.workspace_id === p.workspace_id)?.notes ?? [];
          return (
            <li key={p.workspace_id}>
              <p>
                <a className="loomwright-link" href={workspaceLink(p.workspace_id, "insights")}>
                  {nameIn(names, p.workspace_id)}
                </a>
                <span className="loomwright-quiet">{` ${versionsText([p.plugin_version])}. ${readText(p)}.`}</span>
              </p>
              {notes.length === 0 ? null : (
                <>
                  <p className="loomwright-quiet">What the report on runs says it could not see:</p>
                  <ul>
                    {notes.map((note) => (
                      <li key={note}>{safe(note)}</li>
                    ))}
                  </ul>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </Fold>
  );
}
