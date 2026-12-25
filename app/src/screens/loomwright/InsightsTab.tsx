// The Loomwright screen's Insights tab: the project's other reports, each as a reading a person can use.
// Backlog and Cleanup already show their own reports. A body is untrusted data: the reading is text, and the
// report's own text stays available and is never run or followed. A shape this screen does not know stays as that text.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { LoomwrightReportState, LoomwrightSignalHit } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { safe } from "../settings/model";
import { ActionCard } from "./ActionCard";
import { ManagerAnswers } from "./ManagerAnswers";
import { NoMatch, Note, ReportLine, SignalList } from "./parts";
import {
  bodyText,
  caughtChart,
  caughtNothing,
  curationCardLines,
  curationChart,
  curationFigures,
  insightBrief,
  insightOmitted,
  insightReports,
  insightStatus,
  loopChart,
  loopFigures,
  machineFigures,
  matchesSearch,
  readCuration,
  readLoopEvidence,
  readMachineLoad,
  readScorecard,
  readableName,
  reportAbsence,
  scorecardChart,
  scorecardFigures,
  searchTerms,
  type ChartRow,
  type CurationView,
  type DashFigure,
  type LoopView,
  type ScorecardView,
  uncheckedVersion,
  uncheckedWords,
} from "./model";
import type { TabProps } from "./ProjectTabs";
import { useKept } from "../../shell/navigation";

const NONE = "This Loomwright declares no other project reports. Backlog and Cleanup already have their own tabs; this one is for any other report about the project.";
const INTRO = "The numbers below are counts from this project's readings. They do not change anything.";

function haystack(name: string, body: unknown): string {
  const brief = insightBrief(name);
  const parts = [brief.title, brief.about];
  if (name === "feature-scorecard") {
    const view = readScorecard(body);
    if (view.kind === "ok") parts.push(view.summary, view.since ?? "", view.error ?? "", ...view.needsEmitter, ...view.unregistered, ...view.features.flatMap((f) => [f.id, f.label, f.words, f.detail]));
  } else if (name === "curation-status") {
    const view = readCuration(body);
    if (view.kind === "ok") parts.push(view.notice ?? "", ...view.commands.flatMap((c) => [c.name, c.about, ...curationCardLines(c.lines)]));
  } else if (name === "loop-evidence") {
    const view = readLoopEvidence(body);
    if (view.kind === "ok") parts.push(...view.eras, ...view.runs, view.trend ?? "", view.rubric ?? "", ...view.notes);
  } else if (name === "machine-load") {
    const view = readMachineLoad(body);
    if (view.kind === "ok") parts.push(...machineLines(view).lines);
  }
  return parts.join(" ");
}

/** The sentences the This Mac card prints, so search matches the words on the card. */
function machineLines(view: Extract<ReturnType<typeof readMachineLoad>, { kind: "ok" }>): { readonly processors: string | null; readonly lines: readonly string[] } {
  const processors = view.cpus === null ? null : view.perCpu === null ? `${view.cpus} processors.` : `${view.perCpu} per processor, across ${view.cpus}.`;
  return {
    processors,
    lines: [
      view.headline,
      ...(view.bar === null ? [] : ["Load, against the overloaded line", view.bar.label, view.bar.text]),
      ...(view.load === null ? [] : [`Load average ${view.load}.`]),
      ...(processors === null ? [] : [processors]),
      `Memory ${view.memory.toLowerCase()}.`,
    ],
  };
}

/** The Loomwright commands Insights runs from the page: each learns from this project's history and writes only what is approved. */
export const INSIGHT_COMMANDS = ["dreaming", "pr-postmortem"] as const;

const INSIGHT_COMMAND_ABOUT: Readonly<Record<(typeof INSIGHT_COMMANDS)[number], string>> = Object.freeze({
  dreaming: "Reads past sessions and proposes lessons and house rules; it writes only the items you accept.",
  "pr-postmortem": "Reads one merged PR's review rounds and says what caused each; give the PR's number or URL as its args.",
});

/**
 * The Insights tab's Run area: `/dreaming` and `/pr-postmortem` as the Actions tab's own cards (`ActionCard`), so each
 * runs through the cockpit's one start path in the mode the owner set: Manual answers a step, Ask opens an approval
 * card, Auto starts it. Nothing here is a second way in. A command this Loomwright doesn't list says so.
 */
export function InsightActions({ api, workspace, data, pollMs, reload }: Pick<TabProps, "api" | "workspace" | "data" | "pollMs" | "reload">) {
  return (
    <section className="loomwright-insight-actions" aria-label="Learn from this project" data-testid="loomwright-insight-actions">
      <h3 className="loomwright-row-name">Learn from this project</h3>
      <div className="loomwright-actions-list">
        {INSIGHT_COMMANDS.map((name) => {
          const entry = data.actions.find((a) => a.name === name);
          if (entry === undefined) {
            return (
              <p key={name} className="loomwright-quiet" data-testid="loomwright-insight-action-missing" data-action={name}>
                {`This Loomwright lists no ${name} command, so Studio can't run it here. ${INSIGHT_COMMAND_ABOUT[name]}`}
              </p>
            );
          }
          return <ActionCard key={name} api={api} workspace={workspace} entry={entry} pollMs={pollMs} onChanged={reload} />;
        })}
      </div>
    </section>
  );
}

export function InsightsTab({ api, data, workspace, pollMs, reload, query = "" }: TabProps) {
  const all = insightReports(data.reports);
  const actions = <InsightActions api={api} workspace={workspace} data={data} pollMs={pollMs} reload={reload} />;
  // D203: what the Manager decided, moved here from Settings: a record to read, not something to set.
  const answers = <ManagerAnswers key={workspace} api={api} workspace={workspace} pollMs={pollMs} query={query} />;
  const unchecked = uncheckedVersion(data);
  const terms = searchTerms(query);
  const reports = all.filter((report) => {
    const body = Object.prototype.hasOwnProperty.call(data.bodies, report.report) ? data.bodies[report.report] : undefined;
    return matchesSearch(terms, report.report, report.status, report.reason, haystack(report.report, body));
  });
  const omitted = terms.length === 0 ? insightOmitted(data.reports) : null;
  const [full, setFull] = useKept(`insights:${workspace}:full`, false);
  const openRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const skipFocus = useRef(true);

  useEffect(() => {
    if (skipFocus.current) {
      skipFocus.current = false;
      return;
    }
    (full ? closeRef : openRef).current?.focus();
  }, [full]);

  useEffect(() => {
    if (!full) return;
    const root = document.getElementById("root");
    if (root) root.inert = true;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setFull(false);
    };
    document.addEventListener("keydown", onKey);
    return () => {
      if (root) root.inert = false;
      document.removeEventListener("keydown", onKey);
    };
  }, [full]);

  if (all.length === 0) {
    return (
      <div className="loomwright-area" data-testid="loomwright-insights">
        {answers}
        {actions}
        <Note testId="loomwright-insights-none">{unchecked === null ? NONE : `${uncheckedWords(unchecked)} so it doesn't read this project's other reports.`}</Note>
      </div>
    );
  }
  const figures = reports.flatMap((report) => dashFigures(report.report, bodyOf(data.bodies, report.report)));
  const content = (
    <>
      {reports.length === 0 ? <NoMatch query={query} /> : null}
      {figures.length === 0 ? null : (
        <div className="loomwright-figures" data-testid="loomwright-figures">
          {figures.map((figure) => (
            <p key={figure.id} className="loomwright-figure" data-testid={`loomwright-figure-${figure.id}`}>
              <span className="loomwright-figure-value">{figure.value}</span>
              <span className="loomwright-figure-label">{figure.label}</span>
            </p>
          ))}
        </div>
      )}
      {reports.length === 0 ? null : (
        <div className="loomwright-dashboard">
          {reports.map((report) => {
            const body = bodyOf(data.bodies, report.report);
            return <InsightSection key={report.report} workspace={workspace} report={report} signals={data.signals} body={body} />;
          })}
        </div>
      )}
      {omitted === null ? null : <p className="loomwright-quiet">{omitted}</p>}
    </>
  );
  const bar = (
    <div className="loomwright-dash-bar">
      <p className="loomwright-insight-about">{INTRO}</p>
      {full ? (
        <Button ref={closeRef} variant="secondary" kbd="esc" aria-keyshortcuts="Escape" onClick={() => setFull(false)} data-testid="loomwright-insights-exit">
          Leave full screen
        </Button>
      ) : (
        <Button ref={openRef} variant="secondary" onClick={() => setFull(true)} data-testid="loomwright-insights-full">
          Full screen
        </Button>
      )}
    </div>
  );
  return (
    <div className="loomwright-area" data-testid="loomwright-insights">
      {full ? null : answers}
      {full ? null : actions}
      {full ? null : bar}
      {full ? null : content}
      {full
        ? createPortal(
            <div className="loomwright-dashboard-full" role="region" aria-label="Insights full screen" data-testid="loomwright-insights-fullscreen">
              {bar}
              {content}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

function bodyOf(bodies: Readonly<Record<string, unknown>>, name: string): unknown {
  return Object.prototype.hasOwnProperty.call(bodies, name) ? bodies[name] : undefined;
}

function dashFigures(name: string, body: unknown): DashFigure[] {
  if (name === "feature-scorecard") {
    const view = readScorecard(body);
    return view.kind === "ok" ? scorecardFigures(view.features) : [];
  }
  if (name === "curation-status") {
    const view = readCuration(body);
    return view.kind === "ok" ? curationFigures(view.commands) : [];
  }
  if (name === "loop-evidence") {
    const view = readLoopEvidence(body);
    return view.kind === "ok" ? loopFigures(view.funnel) : [];
  }
  if (name === "machine-load") {
    const view = readMachineLoad(body);
    return view.kind === "ok" ? machineFigures(view) : [];
  }
  return [];
}

function Bars({ title, rows, testId }: { readonly title: string; readonly rows: readonly ChartRow[]; readonly testId: string }) {
  if (rows.length === 0) return null;
  return (
    <figure className="loomwright-chart" data-testid={testId}>
      <figcaption>{title}</figcaption>
      <ul aria-label={rows.map((row) => `${row.label} ${row.text}`).join(", ")}>
        {rows.map((row, index) => (
          <li key={`${row.label}-${index}`}>
            <span className="loomwright-chart-head">
              <span className="loomwright-chart-label">{row.label}</span>
              <span className="loomwright-chart-value">{row.text}</span>
            </span>
            <span className="loomwright-chart-track">
              <span className="loomwright-chart-fill" style={{ width: `${row.max === 0 || row.value === 0 ? 0 : Math.min(100, Math.max(8, Math.round((row.value / row.max) * 100)))}%` }} />
            </span>
          </li>
        ))}
      </ul>
    </figure>
  );
}

function InsightSection({ workspace, report, signals, body }: { readonly workspace: number; readonly report: LoomwrightReportState; readonly signals: readonly LoomwrightSignalHit[]; readonly body: unknown }) {
  const brief = insightBrief(report.report);
  const headingId = `insight-${report.report}`;
  const absence = reportAbsence(report, body, report.report);
  return (
    <section className="loomwright-insight" aria-labelledby={headingId} data-testid="loomwright-insight" data-report={report.report}>
      <div className="loomwright-bar">
        <h3 id={headingId} className="loomwright-row-name">
          {brief.title}
        </h3>
        <ul className="loomwright-reports" aria-label={brief.title}>
          <ReportLine report={report} signals={signals} />
        </ul>
      </div>
      <p className="loomwright-insight-about" data-testid="loomwright-insight-about">
        {brief.about}
      </p>
      <p className="loomwright-quiet" data-testid="loomwright-insight-status">
        {insightStatus(report)}
      </p>
      <SignalList workspace={workspace} signals={signals.filter((s) => s.report === report.report)} />
      {absence !== null ? <Note>{absence}</Note> : <InsightBody name={report.report} body={body} />}
    </section>
  );
}

function InsightBody({ name, body }: { readonly name: string; readonly body: unknown }) {
  if (name === "feature-scorecard") return <ScorecardBody body={body} name={name} />;
  if (name === "curation-status") return <CurationBody body={body} name={name} />;
  if (name === "loop-evidence") return <LoopBody body={body} name={name} />;
  if (name === "machine-load") return <MachineBody body={body} name={name} />;
  return <ReportSource name={name} body={body} open />;
}

function ScorecardBody({ body, name }: { readonly body: unknown; readonly name: string }) {
  const view: ScorecardView = readScorecard(body);
  if (view.kind !== "ok") return <UnknownShape name={name} body={body} />;
  const suggestions = scorecardChart(view.features);
  const caught = caughtChart(view.features);
  return (
    <>
      <Bars title="By suggestion" rows={suggestions} testId="loomwright-chart-checks" />
      <Bars title="Caught something" rows={caught} testId="loomwright-chart-caught" />
      {caughtNothing(view.features) === 0 ? null : (
        <p className="loomwright-quiet">{`${caughtNothing(view.features)} ${caughtNothing(view.features) === 1 ? "check caught" : "checks caught"} nothing.`}</p>
      )}
      <p className="loomwright-label" data-testid="loomwright-scorecard-summary">
        {view.summary}
      </p>
      {view.since === null ? null : <p className="loomwright-quiet">{`Counted from ${view.since}.`}</p>}
      {view.error === null ? null : <p className="loomwright-problem">{view.error}</p>}
      {view.features.length === 0 ? null : (
        <details className="loomwright-source">
          <summary>{`${view.features.length} ${view.features.length === 1 ? "check" : "checks"}`}</summary>
        <ul className="loomwright-items">
          {view.features.map((feature, index) => (
            <li key={`${feature.id}-${index}`} className="loomwright-item" data-testid="loomwright-scorecard-feature" data-id={feature.id}>
              <span className="loomwright-mono">{feature.id}</span>
              <Badge tone="neutral">{feature.label}</Badge>
              <span className="loomwright-item-evidence">{feature.words}</span>
              {feature.detail === "" ? null : <span className="loomwright-item-evidence loomwright-quiet">{feature.detail}</span>}
            </li>
          ))}
        </ul>
        </details>
      )}
      {view.needsEmitter.length === 0 ? null : <p className="loomwright-quiet">{`No record yet for ${view.needsEmitter.map(readableName).join(", ")}.`}</p>}
      {view.unregistered.length === 0 ? null : <p className="loomwright-quiet">{`Result fields not on this scorecard: ${view.unregistered.join(", ")}.`}</p>}
      <ReportSource name={name} body={body} open={false} />
    </>
  );
}

function CurationBody({ body, name }: { readonly body: unknown; readonly name: string }) {
  const view: CurationView = readCuration(body);
  if (view.kind !== "ok") return <UnknownShape name={name} body={body} />;
  return (
    <>
      <Bars title="Waiting, against the ready line" rows={curationChart(view.commands)} testId="loomwright-chart-waiting" />
      {view.notice === null ? null : <p className="loomwright-quiet">{view.notice}</p>}
      {view.commands.length === 0 ? <Note>This reading names no commands.</Note> : null}
      <ul className="loomwright-items">
        {view.commands.map((command) => (
          <li key={command.name} className="loomwright-item" data-testid="loomwright-curation-command">
            <span className="loomwright-strong">{command.name}</span>
            {command.about === "" ? null : <span className="loomwright-item-evidence">{command.about}</span>}
            {curationCardLines(command.lines).map((line, index) => (
              <span key={`${index}-${line}`} className="loomwright-item-evidence loomwright-quiet">
                {line}
              </span>
            ))}
          </li>
        ))}
      </ul>
      <ReportSource name={name} body={body} open={false} />
    </>
  );
}

function LoopBody({ body, name }: { readonly body: unknown; readonly name: string }) {
  const view: LoopView = readLoopEvidence(body);
  if (view.kind !== "ok") return <UnknownShape name={name} body={body} />;
  return (
    <>
      {view.funnel === null ? <p className="loomwright-quiet">This reading has no counts to chart.</p> : <Bars title="From runs to ones that stayed" rows={loopChart(view.funnel)} testId="loomwright-chart-funnel" />}
      {view.eras.length === 0 ? null : (
        <ul className="loomwright-items" aria-label="Eras">
          {view.eras.map((line) => (
            <li key={line} className="loomwright-item" data-testid="loomwright-loop-era">
              <span className="loomwright-item-evidence">{line}</span>
            </li>
          ))}
        </ul>
      )}
      {view.trend === null ? null : <p>{view.trend}</p>}
      {view.rubric === null ? null : <p>{view.rubric}</p>}
      {view.inputsFine ? <p className="loomwright-quiet">The inputs this reading uses were all present.</p> : null}
      {view.notes.length === 0 ? null : (
        <>
          <p className="loomwright-label">What this reading could not see</p>
          <ul className="loomwright-items">
            {view.notes.map((note) => (
              <li key={note} className="loomwright-item">
                <span className="loomwright-item-evidence">{note}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {view.runs.length === 0 ? null : (
        <details className="loomwright-source">
          <summary>{`${view.runs.length} ${view.runs.length === 1 ? "run" : "runs"}`}</summary>
          <ul className="loomwright-items">
            {view.runs.map((line) => (
              <li key={line} className="loomwright-item" data-testid="loomwright-loop-run">
                <span className="loomwright-item-evidence">{line}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <ReportSource name={name} body={body} open={false} />
    </>
  );
}

function MachineBody({ body, name }: { readonly body: unknown; readonly name: string }) {
  const view = readMachineLoad(body);
  if (view.kind !== "ok") return <UnknownShape name={name} body={body} />;
  const { processors } = machineLines(view);
  return (
    <>
      <p className="loomwright-figure-value" data-testid="loomwright-machine-state">
        {view.headline}
      </p>
      {view.bar === null ? null : <Bars title="Load, against the overloaded line" rows={[view.bar]} testId="loomwright-chart-load" />}
      {view.load === null ? null : <p>{`Load average ${view.load}.`}</p>}
      {processors === null ? null : <p className="loomwright-quiet">{processors}</p>}
      <p className="loomwright-quiet">{`Memory ${view.memory.toLowerCase()}.`}</p>
      <ReportSource name={name} body={body} open={false} />
    </>
  );
}

function UnknownShape({ name, body }: { readonly name: string; readonly body: unknown }) {
  return (
    <>
      <Note>This report's shape is not one this screen can read, so its own text is below.</Note>
      <ReportSource name={name} body={body} open />
    </>
  );
}

function ReportSource({ name, body, open }: { readonly name: string; readonly body: unknown; readonly open: boolean }) {
  const [shown, setShown] = useState(open);
  return (
    <details className="loomwright-source" open={shown} onToggle={(event) => setShown(event.currentTarget.open)}>
      <summary>Report text</summary>
      <p className="loomwright-quiet">Shown as text and never followed.</p>
      <pre className="loomwright-body" tabIndex={0} role="region" aria-label={`${safe(name)} output`}>
        {bodyText(body)}
      </pre>
    </details>
  );
}
