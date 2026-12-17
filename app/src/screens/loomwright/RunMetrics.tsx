// D121: how fast one `/automate` run goes, on its page in the Automate runs tab. The kernel computes every figure
// (`kernel/src/automate/run-metrics.ts`) from the run's files and what Studio recorded; this shows each one with its
// source and time window, or the kernel's reason when the records can't carry it. Nothing here computes, judges or
// sets a target (invariant 1): the words are the kernel's, shown as data.
import type { LoomwrightRunMetric, LoomwrightRunMetricKey } from "../../api/contract";
import { safe } from "../settings/model";
import { readRunMetrics, replyProblem, usePolledRead } from "./cockpit-api";
import { timeText } from "./model";
import type { TabProps } from "./ProjectTabs";
import { Note } from "./parts";

/** The figures change slowly: read once a minute while the page is open. */
export const RUN_METRICS_POLL_MS = 60_000;

/** Each figure's name on the page, in the kernel's order. */
export const RUN_METRIC_LABELS: Readonly<Record<LoomwrightRunMetricKey, string>> = Object.freeze({
  items_per_day: "Items per day",
  hours_per_item: "Hours per item",
  first_pass_waves: "Wave builds passed first time",
  first_pass_lanes: "Lane PRs passed first time",
  owner_minutes_per_item: "Owner minutes per item",
  tokens_per_item: "Tokens per item",
  idle_slot_hours: "Idle lane slots",
});

/** A figure's time window in words, or `null` when it has none. */
export function windowText(m: LoomwrightRunMetric): string | null {
  return m.window === null ? null : `${timeText(m.window.from)} to ${timeText(m.window.to)}`;
}

/** What the page says for one figure: the figure, or why there is none. */
export function figureText(m: LoomwrightRunMetric): string {
  if (m.state === "ok") return safe(m.text);
  return `${m.state === "not_applicable" ? "Doesn't apply" : "Not enough data"}: ${safe(m.reason)}.`;
}

function MetricRow({ metric }: { readonly metric: LoomwrightRunMetric }) {
  const window = windowText(metric);
  return (
    <li className="loomwright-item" data-testid="loomwright-run-metric" data-key={metric.key} data-state={metric.state}>
      <span className="loomwright-label">{RUN_METRIC_LABELS[metric.key] ?? safe(metric.key)}</span>
      <span data-testid="loomwright-run-metric-figure">{` ${figureText(metric)}`}</span>
      {metric.state === "ok" && metric.notes.length > 0 ? <span className="loomwright-quiet">{` ${metric.notes.map((n) => safe(n)).join(" ")}`}</span> : null}
      <span className="loomwright-quiet" data-testid="loomwright-run-metric-source">
        {` From ${safe(metric.source)}${window === null ? "" : `, ${window}`}.`}
      </span>
    </li>
  );
}

/** The run's speed figures (D121), read when the owner opens the run. */
export function RunMetrics({ api, workspace, runId }: { readonly api: TabProps["api"]; readonly workspace: number; readonly runId: string }) {
  const { read } = usePolledRead(`metrics:${workspace}:${runId}`, () => readRunMetrics(api, workspace, runId), () => false, RUN_METRICS_POLL_MS, RUN_METRICS_POLL_MS);
  const body = read.lastOk;
  return (
    <>
      <h4 className="loomwright-label">How fast this run goes</h4>
      {body === undefined ? (
        <Note testId="loomwright-run-metrics-state">
          {read.latest === undefined
            ? "Reading this run's figures…"
            : read.latest.kind === "ok"
              ? ""
              : `This run's figures can't be read: ${replyProblem("GET /loomwright/workspaces/:id/automate-runs/:run_id/metrics", read.latest)}.`}
        </Note>
      ) : (
        <ul className="loomwright-items" aria-label={`How fast ${safe(runId)} goes`} data-testid="loomwright-run-metrics">
          {body.metrics.map((m) => (
            <MetricRow key={m.key} metric={m} />
          ))}
        </ul>
      )}
    </>
  );
}
