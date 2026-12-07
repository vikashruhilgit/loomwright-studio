// The Loomwright screen's Insights tab: the project's other reports, each as a reading a person can use.
// Backlog and Cleanup already show their own reports. A body is untrusted data: the reading is text, and the
// report's own text stays available and is never run or followed. A shape this screen does not know stays as that text.
import { useState } from "react";
import type { LoomwrightReportState, LoomwrightSignalHit } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { safe } from "../settings/model";
import { NoMatch, Note, SignalList } from "./parts";
import {
  bodyText,
  insightBrief,
  insightOmitted,
  insightReports,
  insightStatus,
  matchesSearch,
  readCuration,
  readLoopEvidence,
  readScorecard,
  reportAbsence,
  searchTerms,
  type CurationView,
  type LoopView,
  type ScorecardView,
} from "./model";
import type { TabProps } from "./ProjectTabs";

const NONE = "This Loomwright declares no other project reports. Backlog and Cleanup already have their own tabs; this one is for any other report about the project.";
const INTRO = "Readings of this project. They describe what is already on disk. They do not run or change anything.";

function haystack(name: string, body: unknown): string {
  const brief = insightBrief(name);
  const parts = [brief.title, brief.about];
  if (name === "feature-scorecard") {
    const view = readScorecard(body);
    if (view.kind === "ok") parts.push(view.summary, view.since ?? "", view.error ?? "", ...view.needsEmitter, ...view.unregistered, ...view.features.flatMap((f) => [f.id, f.label, f.words, f.detail]));
  } else if (name === "curation-status") {
    const view = readCuration(body);
    if (view.kind === "ok") parts.push(view.notice ?? "", ...view.commands.flatMap((c) => [c.name, c.about, ...c.lines]));
  } else if (name === "loop-evidence") {
    const view = readLoopEvidence(body);
    if (view.kind === "ok") parts.push(...view.eras, ...view.runs, view.trend ?? "", view.rubric ?? "", ...view.notes);
  }
  return parts.join(" ");
}

export function InsightsTab({ data, workspace, query = "" }: TabProps) {
  const all = insightReports(data.reports);
  if (all.length === 0) return <Note testId="loomwright-insights-none">{NONE}</Note>;
  const terms = searchTerms(query);
  const reports = all.filter((report) => {
    const body = Object.prototype.hasOwnProperty.call(data.bodies, report.report) ? data.bodies[report.report] : undefined;
    return matchesSearch(terms, report.report, report.status, report.reason, haystack(report.report, body));
  });
  const omitted = terms.length === 0 ? insightOmitted(data.reports) : null;
  return (
    <div className="loomwright-area" data-testid="loomwright-insights">
      <p className="loomwright-insight-about">{INTRO}</p>
      {reports.length === 0 ? <NoMatch query={query} /> : null}
      {reports.map((report) => {
        const body = Object.prototype.hasOwnProperty.call(data.bodies, report.report) ? data.bodies[report.report] : undefined;
        return <InsightSection key={report.report} workspace={workspace} report={report} signals={data.signals} body={body} />;
      })}
      {omitted === null ? null : <p className="loomwright-quiet">{omitted}</p>}
    </div>
  );
}

function InsightSection({ workspace, report, signals, body }: { readonly workspace: number; readonly report: LoomwrightReportState; readonly signals: readonly LoomwrightSignalHit[]; readonly body: unknown }) {
  const brief = insightBrief(report.report);
  const headingId = `insight-${report.report}`;
  const absence = reportAbsence(report, body, report.report);
  return (
    <section className="loomwright-insight" aria-labelledby={headingId} data-testid="loomwright-insight" data-report={report.report}>
      <h3 id={headingId} className="loomwright-row-name">
        {brief.title}
      </h3>
      <p className="loomwright-insight-about">{brief.about}</p>
      <p className="loomwright-quiet" data-testid="loomwright-insight-status">
        {`${insightStatus(report)} Report: ${safe(report.report)}.`}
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
  return <ReportSource name={name} body={body} open />;
}

function ScorecardBody({ body, name }: { readonly body: unknown; readonly name: string }) {
  const view: ScorecardView = readScorecard(body);
  if (view.kind !== "ok") return <UnknownShape name={name} body={body} />;
  return (
    <>
      <p className="loomwright-label" data-testid="loomwright-scorecard-summary">
        {view.summary}
      </p>
      {view.since === null ? null : <p className="loomwright-quiet">{`Counted from ${view.since}.`}</p>}
      {view.error === null ? null : <p className="loomwright-problem">{view.error}</p>}
      {view.features.length === 0 ? null : (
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
      )}
      {view.needsEmitter.length === 0 ? null : <p className="loomwright-quiet">{`No record writer yet: ${view.needsEmitter.join(", ")}.`}</p>}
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
      {view.notice === null ? null : <p className="loomwright-quiet">{view.notice}</p>}
      {view.commands.length === 0 ? <Note>This reading names no commands.</Note> : null}
      <ul className="loomwright-items">
        {view.commands.map((command) => (
          <li key={command.name} className="loomwright-item" data-testid="loomwright-curation-command">
            <span className="loomwright-strong">{command.name}</span>
            {command.about === "" ? null : <span className="loomwright-item-evidence">{command.about}</span>}
            {command.lines.map((line, index) => (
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
