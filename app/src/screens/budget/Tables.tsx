// The overview's sections (phase 7 item 07), built to the mockup's `budgetScreen`: tokens counted per
// day, by agent and by playbook against their limits, the three latest audit events, and the
// inspector (the subscription cap, today's total).
//
// Rows are keyed by their day, agent id, playbook slug or event id and have fixed heights, so a live
// refetch that changes a figure changes text inside a row and moves nothing. The first row of each
// table is the one tab stop; J and K move between the rest (`BudgetScreen.tsx`'s key handler).
// Every name, slug and payload string is untrusted: a React text child, never markup.
import { useState } from "react";
import type { BudgetCapState, BudgetLimitUsage, BudgetStartReasonWindow, BudgetUsageCapState, PlaybookListing, RosterEntry } from "../../api/contract";
import { Avatar } from "../../components/Avatar/Avatar";
import type { AvatarState } from "../../components/Avatar/Avatar";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { formatEstimate } from "../../components/formatEstimate";
import {
  BUDGET_TEST_IDS as IDS,
  busiestMeterLabel,
  busiestShare,
  capMeterLabel,
  formatTokens,
  limitFigure,
  agentName,
  playbookName,
  resetLabel,
  sessionsLabel,
  utilizationPercent,
  whenText,
  windowLabel,
} from "./model";
import type { AuditRow, DayFigure, ReasonWindowId } from "./model";
import { overheadPercent, reasonRowsInOrder, startReasonLabel } from "./model";
import { capAccountLabel, capNote, capWindowView, extraWindows, paceLine, paceText, readingAge, splitAccounts, windowTime } from "./cap";
import type { UsageCapEntry } from "./cap";
import { LimitCell, Meter, PaceMeter } from "./parts";
import { ClippedValue } from "../../components/CopyValue/CopyValue";
import { Loading, SkeletonLines } from "../../components/Loader/Loader";
import { FailureLine } from "../../components/Failure/Failure";
import { type FailedReply, ReadFailure } from "../../components/Failure/ReadFailure";
import type { FailureReport } from "../../components/Failure/failure-model";

const rowTab = (first: boolean): number => (first ? 0 : -1);

export function DayTable({ days }: { readonly days: readonly DayFigure[] }) {
  const busiest = Math.max(0, ...days.map((d) => d.counted));
  return (
    <section className="budget-blk" aria-labelledby="budget-day-h" id="budget-tokens">
      <div className="budget-sech">
        <h2 className="budget-label" id="budget-day-h" tabIndex={-1}>
          Tokens counted per day
        </h2>
        <span className="budget-cap">Limits are per agent and per playbook, below.</span>
      </div>
      <table className="budget-table budget-day" data-testid={IDS.dayTable} data-nav-group="days">
        <caption className="budget-sr-only">Tokens counted per day</caption>
        <colgroup>
          <col className="budget-c-day" />
          <col />
          <col className="budget-c-cache" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">Counted tokens</th>
            <th scope="col">Cache reads (not counted)</th>
          </tr>
        </thead>
        <tbody>
          {days.map((d, index) => (
            <tr key={d.day} data-testid={IDS.dayRow} data-day={d.day} data-today={d.today ? "true" : undefined} data-nav-row="" tabIndex={rowTab(index === 0)}>
              <td>{d.label}</td>
              <td>
                <span className="budget-tn">
                  <b>{formatTokens(d.counted)}</b>
                </span>
                <Meter percent={busiestShare(d.counted, busiest)} label={busiestMeterLabel(busiestShare(d.counted, busiest))} />
              </td>
              <td className="budget-tn budget-dim">{formatTokens(d.cacheReads)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/**
 * D160: "Where the tokens went": counted tokens by why each session started, today or this week, work first and the
 * kernel's overhead (wakes, Manager checks, messages) apart below it. Tokens lead; dollars appear only as the one
 * "≈ at API rates" estimate per row (D24).
 */
export function ReasonTable({ windows }: { readonly windows: { readonly today: BudgetStartReasonWindow; readonly week: BudgetStartReasonWindow } }) {
  const [shown, setShown] = useState<ReasonWindowId>("today");
  const w = windows[shown];
  const rows = reasonRowsInOrder(w.rows);
  const busiest = Math.max(0, ...rows.map((r) => r.counted_tokens));
  const share = overheadPercent(w.overhead_tokens, w.counted_tokens);
  const firstOverhead = rows.findIndex((r) => r.overhead);
  return (
    <section className="budget-blk" aria-labelledby="budget-reason-h" id="budget-reasons">
      <div className="budget-sech">
        <h2 className="budget-label" id="budget-reason-h" tabIndex={-1}>
          Where the tokens went
        </h2>
        <span className="budget-spacer" />
        <div className="budget-seg" role="group" aria-label="Window" data-testid={IDS.reasonWindow}>
          {(["today", "week"] as const).map((id) => (
            <Button key={id} size="row" variant={shown === id ? "secondary" : "ghost"} aria-pressed={shown === id} onClick={() => setShown(id)} data-window={id}>
              {id === "today" ? "Today" : "This week"}
            </Button>
          ))}
        </div>
      </div>
      <p className="budget-cap" data-testid={IDS.reasonOverhead}>
        {w.counted_tokens === 0
          ? "No tokens counted in this window yet."
          : `Overhead (wakes, Manager checks, messages): ${formatTokens(w.overhead_tokens)} tokens, ${share}% of ${formatTokens(w.counted_tokens)}.`}
      </p>
      {rows.length === 0 ? null : (
        <table className="budget-table budget-day" data-testid={IDS.reasonTable} data-nav-group="reasons">
          <caption className="budget-sr-only">Counted tokens by why each session started</caption>
          <colgroup>
            <col className="budget-c-day" />
            <col />
            <col className="budget-c-name" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Why it started</th>
              <th scope="col">Counted tokens</th>
              <th scope="col">Sessions · estimate</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, index) => {
              const label = startReasonLabel(r.reason);
              const pct = busiestShare(r.counted_tokens, busiest);
              const estimate = r.cost_estimate_usd === null ? null : formatEstimate(r.cost_estimate_usd);
              return (
                <tr
                  key={r.reason}
                  data-testid={IDS.reasonRow}
                  data-reason={r.reason}
                  data-overhead={r.overhead ? "true" : undefined}
                  data-first-overhead={index === firstOverhead ? "true" : undefined}
                  data-nav-row=""
                  tabIndex={rowTab(index === 0)}
                  title={label.note}
                >
                  <td>
                    <span className="budget-clip">{label.name}</span>
                    {r.overhead ? <span className="budget-cap"> overhead</span> : null}
                  </td>
                  <td>
                    <span className="budget-tn">
                      <b>{formatTokens(r.counted_tokens)}</b>
                    </span>
                    <Meter percent={pct} label={busiestMeterLabel(pct)} />
                  </td>
                  <td className="budget-tn budget-dim">
                    {`${formatTokens(r.sessions)} ${r.sessions === 1 ? "session" : "sessions"}`}
                    {estimate === null ? null : <span className="budget-cap budget-reason-est">{estimate}</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}

function avatarState(limit: BudgetLimitUsage, atLimit: boolean): AvatarState {
  if (atLimit) return "waiting";
  return limit.sessions_running > 0 ? "working" : "idle";
}

export function AgentTable({ limits, roster }: { readonly limits: readonly BudgetLimitUsage[]; readonly roster: readonly RosterEntry[] | undefined }) {
  return (
    <section className="budget-blk" aria-labelledby="budget-agent-h">
      <div className="budget-sech">
        <h2 className="budget-label" id="budget-agent-h">
          By agent · today
        </h2>
        <span className="budget-cap">Daily token limit and sessions at once</span>
      </div>
      <table className="budget-table budget-agents" data-testid={IDS.agentTable} data-nav-group="agents">
        <caption className="budget-sr-only">Tokens today by agent</caption>
        <colgroup>
          <col className="budget-c-name" />
          <col />
          <col className="budget-c-sessions" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">Agent</th>
            <th scope="col">Tokens against its daily limit</th>
            <th scope="col">Sessions at once</th>
          </tr>
        </thead>
        <tbody>
          {limits.map((l, index) => {
            const figure = limitFigure(l.tokens_today, l.tokens_per_day, l.goes_on === true);
            const entry = roster?.find((a) => a.id === l.id);
            const name = agentName(l.id, roster);
            return (
              <tr key={l.id} data-testid={IDS.agentRow} data-agent={l.id} data-waiting={figure.atLimit ? "true" : undefined} data-nav-row="" tabIndex={rowTab(index === 0)}>
                <td>
                  <span className="budget-by">
                    <Avatar agent={{ id: l.id, name, shape: entry?.avatar.shape, hue: entry?.avatar.hue }} state={avatarState(l, figure.atLimit)} size={20} />
                    <span className="budget-clip" data-testid={IDS.agentName}>
                      {name}
                    </span>
                  </span>
                </td>
                <td>
                  <LimitCell figure={figure} testId={IDS.agentLimit} />
                </td>
                <td className="budget-tn" data-testid={IDS.agentSessions}>
                  {sessionsLabel(l.sessions_running, l.sessions_at_once)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

export function PlaybookTable({
  limits,
  playbooks,
  roster,
}: {
  readonly limits: readonly BudgetLimitUsage[];
  readonly playbooks: readonly PlaybookListing[] | undefined;
  readonly roster: readonly RosterEntry[] | undefined;
}) {
  return (
    <section className="budget-blk" aria-labelledby="budget-playbook-h">
      <div className="budget-sech">
        <h2 className="budget-label" id="budget-playbook-h">
          By playbook · today
        </h2>
        <span className="budget-cap">Daily token limit</span>
      </div>
      <table className="budget-table budget-playbooks" data-testid={IDS.playbookTable} data-nav-group="playbooks">
        <caption className="budget-sr-only">Tokens today by playbook</caption>
        <thead>
          <tr>
            <th scope="col">Playbook</th>
            <th scope="col">Tokens against its daily limit</th>
          </tr>
        </thead>
        <tbody>
          {limits.map((l, index) => {
            const listing = playbooks?.find((p) => p.slug === l.id);
            const owner = listing === undefined ? "" : agentName(listing.owning_agent, roster);
            const off = listing !== undefined && listing.status !== "enabled";
            return (
              <tr key={l.id} data-testid={IDS.playbookRow} data-playbook={l.id} data-nav-row="" tabIndex={rowTab(index === 0)}>
                <td>
                  <b className="budget-clip" title={playbookName(l.id, playbooks)}>
                    {playbookName(l.id, playbooks)}
                  </b>
                  <span className="budget-cap budget-clip">{`${owner}${off ? (owner === "" ? "off" : " · off") : ""}`}</span>
                </td>
                <td>
                  <LimitCell figure={limitFigure(l.tokens_today, l.tokens_per_day, l.goes_on === true)} testId={IDS.playbookLimit} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

/** "Latest in the audit log": the newest events as the mockup's `evc` cards, and the way into the full log. */
export function Latest({
  rows,
  loading,
  failed,
  onRetry,
  offline,
  now,
  onOpen,
}: {
  readonly rows: readonly AuditRow[];
  readonly loading: boolean;
  readonly offline: boolean;
  readonly now: Date;
  /** The first read was refused: there is nothing to wait for. */
  readonly failed: FailedReply | undefined;
  readonly onRetry: () => void;
  readonly onOpen: () => void;
}) {
  return (
    <section className="budget-blk" aria-labelledby="budget-latest-h" data-testid={IDS.latest}>
      <div className="budget-sech">
        <h2 className="budget-label" id="budget-latest-h">
          Latest in the audit log
        </h2>
        <span className="budget-spacer" />
        <Button size="row" variant="ghost" disabled={offline} title={offline ? "Needs the kernel" : undefined} onClick={onOpen} data-opener="latest" data-testid={IDS.openLog}>
          Open the full log
        </Button>
      </div>
      {rows.length === 0 ? (
        loading && !offline && failed === undefined ? (
          <Loading text="Loading the latest events…" onRetry={onRetry}>
            <SkeletonLines count={3} />
          </Loading>
        ) : (
          <>
            {loading && !offline && failed !== undefined ? (
              <ReadFailure latest={failed} step={{ action: "Read the latest events", request: "GET /audit" }}>{(why) => <p className="budget-cap budget-latest-note">{`The latest events can't be read: ${why}.`}</p>}</ReadFailure>
            ) : (
              <p className="budget-cap budget-latest-note">{loading ? "The latest events need the kernel." : "Nothing has been written to the log yet."}</p>
            )}
          </>
        )
      ) : (
        <ul className="budget-evs" aria-labelledby="budget-latest-h" data-nav-group="latest">
          {rows.map((r, index) => (
            <li key={r.id} className="budget-evc" data-testid={IDS.latestCard} data-id={r.id} data-nav-row="" tabIndex={rowTab(index === 0)}>
              <div className="budget-evc-top">
                <b className="budget-mono budget-clip" title={r.kind}>
                  {r.kind}
                </b>
                <span className="budget-clip" title={r.actor}>
                  {r.actor}
                </span>
                <time className="budget-tn budget-cap" dateTime={r.at}>
                  {whenText(r.at, now)}
                </time>
              </div>
              <ClippedValue value={r.summary} what="event" tabbable={false} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** D143: when an account was last read: its newest window's `updated_at`, or its event windows' `read_at`. */
export function lastRead(entry: UsageCapEntry): string | null {
  const times = [...entry.limits.map((w) => w.updated_at), entry.windows?.read_at].filter((t): t is string => typeof t === "string" && Number.isFinite(Date.parse(t)));
  return times.length === 0 ? null : times.reduce((a, b) => (a > b ? a : b));
}

/** One account's windows: each row the kernel keeps, then any window its newest event named with no row of its own. */
/** D166: the providers whose usage limit a Read now can refresh (the kernel's `CAP_PROVIDERS`). */
const READABLE_PROVIDERS: readonly string[] = ["cli-login", "subscription-token"];

/** One account's Read now: in flight, and what the kernel answered. */
export interface CapReadState {
  readonly busy: boolean;
  readonly note: string | null;
  /** The read's session while it runs, when the account was last read before it, and how long its end is waited for (ms since 1970). */
  readonly session?: number;
  readonly before?: string | null;
  readonly until?: number;
  /** The read didn't start: the actual error. */
  readonly report?: FailureReport;
}

interface CapReadProps {
  /** Read the account of `provider` now (D166). */
  readonly onReadNow?: (provider: string) => void;
  /** Each account's read, by provider. */
  readonly reads?: Readonly<Record<string, CapReadState>>;
}

function CapAccount({ entry, statusCap, lastKnown, now, onReadNow, reads }: { readonly entry: UsageCapEntry; readonly statusCap: BudgetCapState | undefined; readonly lastKnown: boolean; readonly now: Date } & CapReadProps) {
  const read = lastRead(entry);
  const age = read === null ? null : readingAge(read, now);
  const readable = onReadNow !== undefined && READABLE_PROVIDERS.includes(entry.provider);
  const mine = reads?.[entry.provider];
  return (
    <div className="budget-blk" data-testid={IDS.capAccount} data-provider={entry.provider}>
      <div className="budget-cap-read">
        <span className="budget-cap" data-testid={IDS.capReadAt}>
          {`${capAccountLabel(entry, statusCap)}${read === null ? "" : ` · read ${resetLabel(read, now)}${age === null ? "" : ` (${age})`}`}${lastKnown ? " · last known" : ""}`}
        </span>
        {readable ? (
          <Button size="row" variant="secondary" disabled={mine?.busy === true} onClick={() => onReadNow(entry.provider)} data-testid={IDS.capReadNow}>
            Read now
          </Button>
        ) : null}
      </div>
      {/* D166: a reading only Studio's own sessions update; the owner's use of the login elsewhere is not in it. */}
      {readable && age !== null ? (
        <span className="budget-cap" data-testid={IDS.capStaleNote}>
          Only Studio's sessions on this login update this reading, so use elsewhere (Claude Code, claude.ai) since then isn't in it. Read now spends one short turn of it.
        </span>
      ) : null}
      {readable && mine !== undefined && mine.note !== null ? (
        <FailureLine report={mine.report}>
          <span className="budget-cap" role="status" data-testid={IDS.capReadNote}>
            {mine.note}
          </span>
        </FailureLine>
      ) : null}
      {entry.limits.map((w) => {
        const view = capWindowView(w, now);
        const pace = view.stale ? null : paceText(w, now);
        const time = view.stale ? null : windowTime(w, now);
        return (
          <div key={w.rate_limit_type} className="budget-blk budget-window" data-testid={IDS.capWindow} data-window={w.rate_limit_type} data-stale={view.stale ? "true" : undefined}>
            <div className="budget-sech">
              <b>{windowLabel(w.rate_limit_type)}</b>
              <span className="budget-spacer" />
              <span data-testid={IDS.capStatus}>
                <Badge tone={view.status.tone}>{view.status.label}</Badge>
              </span>
              {view.stale ? (
                <span data-testid={IDS.capStale}>
                  <Badge tone="neutral">ended</Badge>
                </span>
              ) : null}
            </div>
            {view.percent === null ? null : <PaceMeter percent={view.percent} time={time} label={capMeterLabel(w.rate_limit_type, view.percent, time?.percent)} />}
            <span className="budget-cap budget-tn" data-testid={IDS.capText}>
              {pace === null ? view.caption : `${view.caption} · ${pace}`}
            </span>
            {time === null || view.percent === null ? null : (
              <span className="budget-cap" data-testid={IDS.capPace}>
                {paceLine(w.rate_limit_type, view.percent, time.percent)}
              </span>
            )}
          </div>
        );
      })}
      {extraWindows(entry, now).map((w) => {
        const percent = utilizationPercent(w.utilization);
        const pace = paceText(w, now);
        const time = windowTime(w, now);
        const parts = [percent === null ? "no figure in the last reading" : `${percent}% used`, w.resets_at === null ? null : `resets ${resetLabel(w.resets_at, now)}`, pace].filter((p): p is string => p !== null);
        return (
          <div key={`extra:${w.rate_limit_type}`} className="budget-blk budget-window" data-testid={IDS.capWindow} data-window={w.rate_limit_type} data-extra="true">
            <div className="budget-sech">
              <b>{windowLabel(w.rate_limit_type)}</b>
            </div>
            {percent === null ? null : <PaceMeter percent={percent} time={time} label={capMeterLabel(w.rate_limit_type, percent, time?.percent)} />}
            <span className="budget-cap budget-tn" data-testid={IDS.capText}>
              {parts.join(" · ")}
            </span>
            {time === null || percent === null ? null : (
              <span className="budget-cap" data-testid={IDS.capPace}>
                {paceLine(w.rate_limit_type, percent, time.percent)}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** The inspector: the subscription cap with each window's reset, and today's total with its one estimate. */
export function Inspector({
  cap,
  statusCap,
  todayTokens,
  todayCost,
  todayCacheReads,
  lastKnown,
  now,
  onReadNow,
  reads,
}: CapReadProps & {
  readonly cap: BudgetUsageCapState;
  readonly statusCap: BudgetCapState | undefined;
  readonly todayTokens: number;
  readonly todayCost: number | null;
  readonly todayCacheReads: number;
  readonly lastKnown: boolean;
  readonly now: Date;
}) {
  const estimate = todayCost === null ? null : formatEstimate(todayCost);
  const split = splitAccounts(cap);
  const olderCount = split.older.reduce((n, e) => n + e.limits.length, 0);
  return (
    <aside className="budget-inspector" aria-label="Cap and estimate">
      <section className="budget-blk" aria-labelledby="budget-cap-h" data-testid={IDS.cap} id="budget-limits">
        <div className="budget-sech">
          <h2 className="budget-label" id="budget-cap-h" tabIndex={-1}>
            Usage limits
          </h2>
        </div>
        {split.live.map((entry) => (
          <CapAccount key={`${entry.provider}:${entry.account}`} entry={entry} statusCap={statusCap} lastKnown={lastKnown} now={now} onReadNow={onReadNow} reads={reads} />
        ))}
        <span className="budget-cap">{capNote(cap, now)}</span>
        {split.older.length === 0 ? null : (
          <details className="budget-older" data-testid={IDS.capOlder}>
            <summary className="budget-cap">{`Older readings (${olderCount}) · ${split.older.map((e) => capAccountLabel(e, statusCap)).join(", ")}, not in use`}</summary>
            {split.older.map((entry) => (
              <CapAccount key={`${entry.provider}:${entry.account}`} entry={entry} statusCap={statusCap} lastKnown={lastKnown} now={now} />
            ))}
          </details>
        )}
      </section>
      <section className="budget-blk" aria-labelledby="budget-now-h" data-testid={IDS.today} id="budget-spend">
        <h2 className="budget-label" id="budget-now-h" tabIndex={-1}>
          Today
        </h2>
        <div className="budget-tn" data-testid={IDS.todayTokens}>
          <b>{formatTokens(todayTokens)}</b> tokens counted
        </div>
        {estimate === null ? null : (
          <span className="budget-cap" data-testid={IDS.todayEstimate}>
            {`${estimate}. An estimate from list prices, not a bill.`}
          </span>
        )}
        <span className="budget-cap">{`Cache reads (${formatTokens(todayCacheReads)}) are shown, never counted. A limit counts input, output and cache-write tokens.`}</span>
      </section>
    </aside>
  );
}
