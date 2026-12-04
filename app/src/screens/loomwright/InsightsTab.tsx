// The Loomwright screen's Insights tab (lc-3, AC2): the workspace's other reports (feature scorecard, curation, loop
// evidence and any the contract adds), each with its state and its last good body as text, or one line saying this
// Loomwright has none. The kernel's reads do not carry a report's `scope`, so "other" is every report the install
// declares that Backlog and Cleanup do not already show. A body is untrusted data: indented text, never run or
// followed.
import { Note, ReportLine } from "./parts";
import { TAB_REPORTS, bodyText, reportAbsence } from "./model";
import type { TabProps } from "./ProjectTabs";

export function InsightsTab({ data }: TabProps) {
  const reports = data.reports.filter((r) => r.declared && !TAB_REPORTS.has(r.report));
  if (reports.length === 0) return <Note testId="loomwright-insights-none">This Loomwright declares no other reports.</Note>;
  return (
    <div className="loomwright-area" data-testid="loomwright-insights">
      {reports.map((report) => {
        const body = Object.prototype.hasOwnProperty.call(data.bodies, report.report) ? data.bodies[report.report] : undefined;
        const absence = reportAbsence(report, body, report.report);
        return (
          <section key={report.report} className="loomwright-group" aria-label={report.report} data-testid="loomwright-insight" data-report={report.report}>
            <ul className="loomwright-reports">
              <ReportLine report={report} signals={data.signals} />
            </ul>
            {absence !== null ? <Note>{absence}</Note> : <pre className="loomwright-body">{bodyText(body)}</pre>}
          </section>
        );
      })}
    </div>
  );
}
