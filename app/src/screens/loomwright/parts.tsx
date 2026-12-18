// Small pieces the Loomwright screen's areas share (lc-3): a one-line note, a signal hit with its explain line and
// its link, and a report's status line. Every contract string renders as a React text child; the only link is
// `actionLink`'s Studio route, every part of it URL-encoded.
import type { ReactNode } from "react";
import type { LoomwrightReportState, LoomwrightSignalHit, LoomwrightSignalSeverity } from "../../api/contract";
import { Badge, type BadgeTone } from "../../components/Badge/Badge";
import { safe } from "../settings/model";
import { type ReportView, linkArgs, noMatchWords, reportView } from "./model";
import { actionLink } from "./route";

/** lc-8: the line a filtered list shows when nothing matches the search. */
export function NoMatch({ query }: { readonly query: string }) {
  return (
    <p className="loomwright-note" data-testid="loomwright-search-none">
      {noMatchWords(query)}
    </p>
  );
}

/** The disclosure mark on a group. It turns when the button is expanded. */
export function Chevron() {
  return (
    <svg className="loomwright-chevron" viewBox="0 0 24 24" aria-hidden="true">
      <path d="m9 6 6 6-6 6" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** A checklist row's mark (Setup's readiness checks, D61's Ready check): a tick when `state` is `ok`, else a notice. */
export function CheckMark({ state }: { readonly state: string }) {
  const ok = state === "ok";
  return (
    <svg className="loomwright-check-mark" data-state={state} viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      {ok ? <path d="m5 12.5 4.5 4.5L19 7" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /> : <path d="M12 8v5M12 16h.01" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />}
    </svg>
  );
}

/**
 * D130: a setting's or panel's explanation, shown on request. The state and the control stay in view; what a setting
 * is, what it is not and how it is kept sits behind this native disclosure (Enter or Space opens it, and it stays in
 * the reading order for a screen reader). Its text is unchanged, so nothing the owner could read before is lost.
 */
export function About({ label = "About this", testId, children }: { readonly label?: string; readonly testId?: string; readonly children: ReactNode }) {
  return (
    <details className="loomwright-about" data-testid={testId}>
      <summary>
        <svg className="loomwright-about-glyph" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
          <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M12 11v5M12 8h.01" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
        {label}
      </summary>
      <div className="loomwright-about-body">{children}</div>
    </details>
  );
}

/** One plain line: why an area has nothing to show, or a state. */
export function Note({ testId, children }: { readonly testId?: string; readonly children: string }) {
  return (
    <p className="loomwright-note" data-testid={testId}>
      {children}
    </p>
  );
}

const SEVERITY_TONE: Readonly<Record<LoomwrightSignalSeverity, BadgeTone>> = { blocked: "danger", attention: "attention", info: "neutral" };

/** The signal hits of one workspace: severity, its explain line (none when `explain` is null) and a link to the action in `resolve`. */
export function SignalList({ workspace, signals }: { readonly workspace: number; readonly signals: readonly LoomwrightSignalHit[] }) {
  if (signals.length === 0) return null;
  return (
    <ul className="loomwright-signals" aria-label="Signals">
      {signals.map((s) => {
        const target = s.resolve.action ?? s.resolve.command;
        return (
          <li key={s.id} className="loomwright-signal" data-testid="loomwright-signal" data-signal={s.id}>
            <Badge tone={SEVERITY_TONE[s.severity] ?? "neutral"}>{safe(s.severity)}</Badge>
            {s.explain === null ? null : (
              <span className="loomwright-signal-explain" data-testid="loomwright-explain">
                {safe(s.explain)}
              </span>
            )}
            {s.stale ? <span className="loomwright-quiet"> (on an earlier good result)</span> : null}
            {target === undefined ? null : (
              <a className="loomwright-link" href={actionLink(workspace, target, linkArgs(s.resolve.args))} data-testid="loomwright-signal-link">
                {`Open ${safe(target)}`}
              </a>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const VIEW_TONE: Readonly<Record<ReportView["kind"], string>> = { failed: "danger", running: "working", never: "quiet", ok: "plain" };

/**
 * One report's state in a line: its count of signals and age, "running", or its failure reason (never a 0). `label`
 * (D131, the overview card) opens the line with the report's plain name; the line under the kernel name is then its tooltip.
 */
export function ReportLine({ report, signals, label }: { readonly report: LoomwrightReportState; readonly signals: readonly LoomwrightSignalHit[]; readonly label?: string }) {
  const view = reportView(report, signals, label);
  return (
    <li className="loomwright-report" data-tone={VIEW_TONE[view.kind]} data-testid="loomwright-report" data-report={report.report} data-kind={view.kind} title={label === undefined ? undefined : reportView(report, signals).text}>
      {view.text}
    </li>
  );
}
