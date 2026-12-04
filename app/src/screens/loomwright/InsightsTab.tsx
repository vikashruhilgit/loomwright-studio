// The Loomwright screen's Insights tab (lc-3, AC2): the workspace's other project reports (feature scorecard,
// curation, loop evidence and any the contract adds), each with its state and its last good body as text, or one line
// saying this Loomwright has none. Which reports count is `insightReports`: scope `project` (or unspecified, null) and
// not already shown by Backlog or Cleanup. A body is untrusted data: indented text, never run or followed.
import { NoMatch, Note, ReportLine } from "./parts";
import { bodyText, insightReports, matchesSearch, reportAbsence, searchTerms } from "./model";
import type { TabProps } from "./ProjectTabs";

export function InsightsTab({ data, query = "" }: TabProps) {
  const all = insightReports(data.reports);
  if (all.length === 0) return <Note testId="loomwright-insights-none">This Loomwright declares no other project reports.</Note>;
  // lc-8: a search keeps the reports whose name, status or reason matches it.
  const terms = searchTerms(query);
  const reports = all.filter((r) => matchesSearch(terms, r.report, r.status, r.reason));
  if (reports.length === 0) return <NoMatch query={query} />;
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
