// Small pieces the Loomwright screen's areas share (lc-3): a one-line note, a signal hit with its explain line and
// its link, and a report's status line. Every contract string renders as a React text child; the only link is
// `actionLink`'s Studio route, every part of it URL-encoded.
import { type ReactNode, useId } from "react";
import type { LoomwrightReportState, LoomwrightSignalHit, LoomwrightSignalSeverity } from "../../api/contract";
import { Badge, type BadgeTone } from "../../components/Badge/Badge";
import { safe } from "../settings/model";
import { type ReportView, linkArgs, noMatchWords, reportView } from "./model";
import { actionLink } from "./route";
import { Loading, LoadingLine, SkeletonLines, type SkeletonShape } from "../../components/Loader/Loader";
import { replyProblem } from "./cockpit-api";
import type { Reply } from "../schedules/model";
import { useKept } from "../../shell/navigation";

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
export function About({ label = "About", testId, children }: { readonly label?: string; readonly testId?: string; readonly children: ReactNode }) {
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

/** The info glyph About uses, drawn in the current colour. */
function AboutGlyph() {
  return (
    <svg className="loomwright-about-glyph" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M12 11v5M12 8h.01" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/**
 * D139: one setting as one row, the same on every Loomwright settings list (This machine, a project's Run settings).
 * Left: the title, with About beside it, and one short status line in plain words: what is in effect, where it comes
 * from (set or a default) and live facts, never the control's own value again. Right, in a column of one width on
 * every row: the control, then one action slot. The slot keeps its width when empty, so the controls line up, and its
 * button (Save, Turn on…) shows only while the control differs from what is stored. Anything else the row has to say
 * (a refusal, a confirm step, held lanes) spans the row below. About's text opens under the row, unchanged (D130),
 * from a button with `aria-expanded`, so it is reached by keyboard and read in order.
 */
export function SettingRow({
  title,
  testId,
  id,
  state,
  status,
  control,
  action,
  actionShown = false,
  about,
  data,
  children,
}: {
  readonly title: string;
  readonly testId: string;
  readonly id?: string;
  readonly state?: string;
  readonly status: ReactNode;
  readonly control?: ReactNode;
  readonly action?: ReactNode;
  /** Whether the action slot's button is shown: a change that can be saved, or a save in flight. It keeps its place either way. */
  readonly actionShown?: boolean;
  readonly about?: ReactNode;
  /** More `data-*` attributes on the row, for what tests and styles read (the stored value, its source). */
  readonly data?: Readonly<Record<`data-${string}`, string | undefined>>;
  readonly children?: ReactNode;
}) {
  const [open, setOpen] = useKept(`about:${testId ?? title}`, false);
  const aboutId = useId();
  return (
    <section id={id} className="loomwright-setting" aria-label={title} data-testid={testId} data-state={state} {...data}>
      <div className="loomwright-setting-text">
        <div className="loomwright-setting-head">
          <h3 className="loomwright-setting-title">{title}</h3>
          {about === undefined ? null : (
            <button type="button" className="loomwright-about-toggle" aria-expanded={open} aria-controls={aboutId} onClick={() => setOpen((o) => !o)} data-testid={`${testId}-about`}>
              <AboutGlyph />
              About
            </button>
          )}
        </div>
        {status}
      </div>
      <div className="loomwright-setting-control">{control}</div>
      <div className="loomwright-setting-action" data-shown={actionShown ? "true" : "false"}>
        {action}
      </div>
      {children}
      {about === undefined ? null : (
        <div id={aboutId} className="loomwright-about-body loomwright-setting-about" hidden={!open}>
          {about}
        </div>
      )}
    </section>
  );
}

/** D139: a titled block on the same surface as a `SettingList`, for what is not one row (a checklist, a list). */
export function SettingPanel({ title, note, testId, children }: { readonly title: string; readonly note?: string; readonly testId?: string; readonly children: ReactNode }) {
  const headId = useId();
  return (
    <section className="loomwright-machine" aria-labelledby={headId} data-testid={testId}>
      <header className="loomwright-machine-head">
        <h2 id={headId} className="loomwright-label">
          {title}
        </h2>
        {note === undefined ? null : <span className="loomwright-quiet">{note}</span>}
      </header>
      <div className="loomwright-panel-body">{children}</div>
    </section>
  );
}

/** D139: a titled list of setting rows on one surface: "This machine" on the overview, "This project" in Run settings. */
export function SettingList({ title, note, testId, children }: { readonly title: string; readonly note?: string; readonly testId: string; readonly children: ReactNode }) {
  const headId = useId();
  return (
    <section className="loomwright-machine" aria-labelledby={headId} data-testid={testId}>
      <header className="loomwright-machine-head">
        <h2 id={headId} className="loomwright-label">
          {title}
        </h2>
        {note === undefined ? null : <span className="loomwright-quiet">{note}</span>}
      </header>
      <div className="loomwright-machine-list">{children}</div>
    </section>
  );
}

/** One plain line: why an area has nothing to show, or a state. */
export function Note({ testId, children }: { readonly testId?: string | undefined; readonly children: string }) {
  return (
    <p className="loomwright-note" data-testid={testId}>
      {children}
    </p>
  );
}

export interface ReadNoteProps {
  readonly testId?: string;
  /** The read's newest answer; none yet is loading. */
  readonly latest: Reply<unknown> | undefined;
  /** What is being read: "Reading the run queue…". */
  readonly reading: string;
  /** What a failure says, before its reason: "The run queue can't be read". */
  readonly failed: string;
  readonly route: string;
  /** A section's skeleton. Without it the note is one line. */
  readonly shape?: SkeletonShape;
  readonly count?: number;
  readonly onRetry?: () => void;
}

/** Where a read's content will land while there is none: loading until an answer, then why there is nothing. */
export function ReadNote({ testId, latest, reading, failed, route, shape, count, onRetry }: ReadNoteProps) {
  if (latest !== undefined && latest.kind !== "ok") return <Note testId={testId}>{`${failed}: ${replyProblem(route, latest)}.`}</Note>;
  if (shape === undefined) return <LoadingLine text={reading} testId={testId} onRetry={onRetry} className="loomwright-note" />;
  return (
    <Loading text={reading} testId={testId} onRetry={onRetry}>
      <SkeletonLines shape={shape} count={count} />
    </Loading>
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
