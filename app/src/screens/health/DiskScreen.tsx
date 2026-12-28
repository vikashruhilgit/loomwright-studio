// The disk detail page (D133), under System health (`#/health/disk`): what is taking space, what kind of data each
// thing is, why it is or isn't safe to clean, and the named cleanups. The page reads `GET /health/disk` (served at
// once; the kernel measures only the cheap sections by itself) and re-reads every `DISK_POLL_MS` while a section is
// being measured or a clean runs. Measure asks for a fresh scan of one section.
//
// A cleanup is never one click. "Clean…" opens an inline confirmation in place (no modal: nothing else on the page is
// locked) that shows the exact command, everything it removes, its size, its cost, whether it can be undone, and its
// D71 no-loss check. A clean no check can prove loses nothing is shown report only, with no Clean…. "Ask for approval" only asks the kernel for an approval card (`POST
// /health/disk/clean`); nothing is removed until the owner approves that card, and the kernel checks again before it
// runs. Nothing is ever selected for the owner. Every string from the kernel is a React text child, never markup.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiResult, DiskAction, DiskCleanRecord, DiskCleanResponse, DiskResponse, DiskRow, DiskSection, HealthReading, HealthResponse, StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { ClippedValue } from "../../components/CopyValue/CopyValue";
import { formatHomePath } from "../../shell/home-path";
import { useHomeDir } from "../../shell/useHomeDir";
import { DISK_LIMITS, DISK_POLL_MS, DISK_TEST_IDS as IDS, KIND_WORDS, SAFETY_WORDS, UNMEASURED_TEXT, cleanOutcomeText, safetyTone, stampText } from "./disk-model";
import { formatMb } from "./model";
import { Loading, SkeletonLines } from "../../components/Loader/Loader";
import { FailureText } from "../../components/Failure/Failure";
import { platform } from "../../platform/platform";
import type { Failure } from "../../components/Failure/failure-model";
import { failed } from "../../components/Failure/failure-log";

async function ask<T>(api: StudioBridge, req: Parameters<StudioBridge["request"]>[0]): Promise<ApiResult<T> | undefined> {
  try {
    return await api.request<T>(req);
  } catch {
    return undefined;
  }
}

function messageOf(result: ApiResult<unknown> | undefined, fallback: string): string {
  if (result === undefined) return "The window could not ask the kernel.";
  if (result.ok) return fallback;
  if (result.status === 0) return "The kernel can't be reached.";
  if (result.status === 404) return "This kernel has no disk page. Update Studio's kernel to see it.";
  const body = "body" in result ? (result.body as { message?: unknown } | undefined) : undefined;
  return typeof body?.message === "string" ? body.message : `The kernel answered ${result.status}.`;
}

interface DiskRead {
  readonly data: DiskResponse | undefined;
  readonly problem: string | undefined;
  readonly refetch: () => void;
}

/** Reads `GET /health/disk` once, and again every `pollMs` while something is being measured or a clean runs. */
export function useDiskRead(api: StudioBridge, pollMs: number = DISK_POLL_MS): DiskRead {
  const [data, setData] = useState<DiskResponse | undefined>(undefined);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const alive = useRef(true);
  const inFlight = useRef(false);
  const refetch = useCallback(() => {
    if (inFlight.current) return;
    inFlight.current = true;
    void (async () => {
      const result = await ask<DiskResponse>(api, { method: "GET", path: "/health/disk" });
      inFlight.current = false;
      if (!alive.current) return;
      if (result?.ok === true && Array.isArray(result.body?.sections)) {
        setData(result.body);
        setProblem(undefined);
      } else setProblem(messageOf(result, "The kernel gave no disk reading."));
    })();
  }, [api]);
  useEffect(() => {
    alive.current = true;
    refetch();
    return () => {
      alive.current = false;
    };
  }, [refetch]);
  const busy = data !== undefined && (data.measuring.length > 0 || data.cleans.some((c) => c.outcome === null && c.status !== "pending" && c.status !== "denied"));
  useEffect(() => {
    // The first read starts the cheap scans, so it always reads once more.
    if (data !== undefined && !busy) return;
    const timer = setInterval(refetch, pollMs);
    return () => clearInterval(timer);
  }, [busy, data, pollMs, refetch]);
  return { data, problem, refetch };
}

type ConfirmState = { readonly kind: "closed" } | { readonly kind: "open" } | { readonly kind: "asking" } | { readonly kind: "card"; readonly id: number; readonly deduped: boolean } | { readonly kind: "refused"; readonly failure: Failure };

/** One cleanup: its facts, and "Clean…" that opens the confirmation in place. */
function ActionItem({ api, action, home, onAsked }: { readonly api: StudioBridge; readonly action: DiskAction; readonly home: string | undefined; readonly onAsked: () => void }) {
  const [state, setState] = useState<ConfirmState>({ kind: "closed" });
  const send = (): void => {
    setState({ kind: "asking" });
    void (async () => {
      const result = await ask<DiskCleanResponse>(api, { method: "POST", path: "/health/disk/clean", body: { action: action.id } });
      if (result?.ok === true && typeof result.body?.approval_id === "number") setState({ kind: "card", id: result.body.approval_id, deduped: result.body.deduped });
      else setState({ kind: "refused", failure: failed(result, { action: "Ask for a disk cleanup", request: "POST /health/disk/clean", undone: "nothing was asked", check: "Look in Approvals for its card before you press it again." }) });
      onAsked();
    })();
  };
  const open = state.kind === "open" || state.kind === "asking";
  const confirmId = `disk-confirm-${action.id.replace(/[^a-z0-9-]/gi, "-")}`;
  return (
    <li className="disk-action" data-testid={IDS.action} data-action={action.id} data-safety={action.safety} data-offered={action.offered ? "yes" : "no"}>
      <div className="disk-action-head">
        <span className="disk-action-title">{action.title}</span>
        <Badge tone={safetyTone(action.safety)}>{SAFETY_WORDS[action.safety]}</Badge>
        <span className="disk-size">{action.frees_mb === null ? "size unknown" : `frees about ${formatMb(action.frees_mb)}`}</span>
        <span className="health-spacer" />
        {!action.offered ? (
          <span className="disk-report-only" data-testid={IDS.reportOnly}>
            Report only
          </span>
        ) : state.kind === "card" ? null : (
          <Button
            size="row"
            variant="secondary"
            onClick={() => {
              setState(open ? { kind: "closed" } : { kind: "open" });
            }}
            aria-expanded={open}
            aria-controls={confirmId}
            data-testid={IDS.clean}
          >
            {open ? "Close" : "Clean…"}
          </Button>
        )}
      </div>
      <code className="disk-command">{action.command}</code>
      <p className="health-detail">{`${action.costs} ${action.undo}`}</p>
      {action.offered ? null : (
        <p className="health-detail" data-testid={IDS.check}>
          {action.check}
        </p>
      )}
      {open ? (
        <div className="disk-confirm" id={confirmId} role="group" aria-label={`Confirm: ${action.title}`} data-testid={IDS.confirm}>
          <p className="disk-confirm-lead">Studio will ask for an approval card. Nothing is removed until you approve it, and the kernel checks again first.</p>
          <dl className="disk-facts">
            <dt>Runs</dt>
            <dd>
              <code className="disk-command">{action.command}</code>
            </dd>
            <dt>Frees</dt>
            <dd className="health-num">{action.frees_mb === null ? "unknown" : `about ${formatMb(action.frees_mb)}`}</dd>
            <dt>Removes</dt>
            <dd>
              {action.removes.length === 0 ? (
                <span>Everything the command names; Docker lists nothing item by item.</span>
              ) : (
                <ul className="disk-removes">
                  {action.removes.slice(0, 30).map((r) => (
                    <li key={r} className="health-mono">
                      {formatHomePath(r, home)}
                    </li>
                  ))}
                  {action.removes.length > 30 ? <li>{`… and ${action.removes.length - 30} more (all on the card)`}</li> : null}
                </ul>
              )}
            </dd>
            <dt>Costs</dt>
            <dd>{action.costs}</dd>
            <dt>Undo</dt>
            <dd>{action.undo}</dd>
            <dt>Check</dt>
            <dd data-testid={IDS.check}>{action.check}</dd>
          </dl>
          <div className="disk-confirm-buttons">
            <Button size="row" variant="primary" loading={state.kind === "asking"} onClick={send} data-testid={IDS.confirmAsk}>
              Ask for approval
            </Button>
            <Button size="row" variant="ghost" onClick={() => setState({ kind: "closed" })} data-testid={IDS.confirmCancel}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
      {state.kind === "card" ? (
        <p className="health-detail" role="status" data-testid={IDS.asked}>
          {"Card "}
          <a href={`#/approvals/${state.id}`}>{`#${state.id}`}</a>
          {state.deduped ? " was already waiting in Approvals. Nothing is removed until you approve it." : " is waiting in Approvals. Nothing is removed until you approve it."}
        </p>
      ) : null}
      {state.kind === "refused" ? <FailureText failure={state.failure} className="disk-refused" testId={IDS.refused} /> : null}
    </li>
  );
}

function Row({ row, home, actionTitle }: { readonly row: DiskRow; readonly home: string | undefined; readonly actionTitle: string | undefined }) {
  return (
    <li className="disk-row" data-testid={IDS.row} data-id={row.id} data-kind={row.kind} data-action={row.action ?? "none"}>
      <div className="disk-row-main">
        <span className="disk-row-what">{row.what}</span>
        <span className="disk-kind">{KIND_WORDS[row.kind]}</span>
        <span className="health-spacer" />
        <span className="disk-size">{row.size_mb === null ? "not measured" : formatMb(row.size_mb)}</span>
      </div>
      {row.path === null ? null : <ClippedValue value={row.path} display={formatHomePath(row.path, home)} what="path" mono className="health-detail" />}
      <p className="disk-why">{row.why}</p>
      {row.facts.length === 0 ? null : (
        <ul className="disk-row-facts">
          {row.facts.slice(0, 12).map((f, i) => (
            <li key={i}>{f}</li>
          ))}
          {row.facts.length > 12 ? <li>{`… and ${row.facts.length - 12} more`}</li> : null}
        </ul>
      )}
      <p className="health-detail">
        {row.action !== null && actionTitle !== undefined ? `Cleaned by “${actionTitle}” below.` : row.link !== null ? null : "Report only: Studio doesn't clean it."}
        {row.link === null ? null : <a href={row.link.href}>{row.link.label}</a>}
      </p>
    </li>
  );
}

/** A section's rows: Downloads' rows carry their own Trash move; the others name their cleanup below. */
function SectionBlock({ api, section, measuring, nowMs, home, onMeasure, onAsked }: { readonly api: StudioBridge; readonly section: DiskSection; readonly measuring: boolean; readonly nowMs: number; readonly home: string | undefined; readonly onMeasure: () => void; readonly onAsked: () => void }) {
  const actions = new Map(section.actions.map((a) => [a.id, a]));
  const perRow = section.id === "downloads";
  const unmeasured = section.state === "unmeasured";
  return (
    <section className="disk-section" aria-labelledby={`disk-h-${section.id}`} data-testid={IDS.section} data-section={section.id} data-state={section.state}>
      <header className="disk-section-head">
        <h2 className="health-heading" id={`disk-h-${section.id}`}>
          {section.title}
        </h2>
        {section.state === "ok" ? <span className="disk-total">{formatMb(section.total_mb)}</span> : null}
        <span className="health-spacer" />
        <span className="health-detail" data-testid={IDS.stamp}>
          {stampText(section, nowMs, measuring)}
        </span>
        <Button size="row" variant="secondary" loading={measuring} disabled={measuring} onClick={onMeasure} data-testid={IDS.measure} aria-label={`${unmeasured ? "Measure" : "Measure again"}: ${section.title}`}>
          {unmeasured ? "Measure" : "Measure again"}
        </Button>
      </header>
      {unmeasured && !measuring ? <p className="health-detail">{UNMEASURED_TEXT[section.id]}</p> : null}
      {section.note === null ? null : (
        <p className={section.state === "ok" ? "health-detail" : "disk-note"} data-testid={IDS.note}>
          {section.note}
        </p>
      )}
      {section.state === "ok" && section.rows.length === 0 ? <p className="health-detail">Nothing here takes space.</p> : null}
      {section.rows.length === 0 ? null : (
        <ul className="disk-rows">
          {section.rows.map((r) => {
            const a = r.action === null ? undefined : actions.get(r.action);
            return perRow ? (
              <li key={r.id} className="disk-row-wrap">
                <ul className="disk-plain">
                  <Row row={r} home={home} actionTitle={undefined} />
                </ul>
                {a === undefined ? null : (
                  <ul className="disk-actions disk-actions-inline">
                    <ActionItem api={api} action={a} home={home} onAsked={onAsked} />
                  </ul>
                )}
              </li>
            ) : (
              <Row key={r.id} row={r} home={home} actionTitle={a?.title} />
            );
          })}
        </ul>
      )}
      {perRow || section.actions.length === 0 ? null : (
        <div className="disk-actions-block">
          <h3 className="health-label">Cleanups</h3>
          <ul className="disk-actions">
            {section.actions.map((a) => (
              <ActionItem key={a.id} api={api} action={a} home={home} onAsked={onAsked} />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function Cleans({ cleans }: { readonly cleans: readonly DiskCleanRecord[] }) {
  if (cleans.length === 0) return null;
  return (
    <section className="disk-section" aria-labelledby="disk-h-cleans" data-testid={IDS.cleans}>
      <h2 className="health-heading" id="disk-h-cleans">
        Cleanups asked for
      </h2>
      <ul className="health-list">
        {cleans.map((c) => (
          <li key={c.approval_id} className="health-kill-row" data-testid={IDS.cleanRow} data-outcome={c.outcome ?? c.status}>
            <a href={`#/approvals/${c.approval_id}`}>{`Card #${c.approval_id}`}</a>
            <span className="health-owner">{c.title}</span>
            <span className="health-detail disk-clean-text">{cleanOutcomeText(c)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The volume that holds the home folder, from the System health reading: the bar the sections are read against. */
function useHomeVolume(api: StudioBridge): HealthReading["disks"][number] | undefined {
  const [disk, setDisk] = useState<HealthReading["disks"][number] | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    void (async () => {
      const r = await ask<HealthResponse>(api, { method: "GET", path: "/health" });
      if (!alive || r?.ok !== true) return;
      const disks = r.body?.health?.disks ?? [];
      setDisk(disks.find((d) => d.holds.includes("home")) ?? disks[0]);
    })();
    return () => {
      alive = false;
    };
  }, [api]);
  return disk;
}

/** Used against total, and how much of the used space the measured sections account for: plain ink, no verdict. */
function Composition({ disk, sections }: { readonly disk: HealthReading["disks"][number] | undefined; readonly sections: readonly DiskSection[] }) {
  if (disk === undefined || disk.total_mb <= 0) return null;
  // Studio's Linux has a disk that grows on the PC's own (D238): its free space says nothing, so used is shown, by Linux's own count.
  const linux = platform() === "windows";
  if (linux && disk.used_mb == null) return null;
  const used = linux ? (disk.used_mb as number) : Math.max(0, disk.total_mb - disk.free_mb);
  const whole = linux ? Math.max(1, used) : disk.total_mb;
  const measured = sections.filter((s) => s.state === "ok" && s.total_mb > 0);
  const pct = (mb: number): number => Math.round((Math.min(mb, whole) / whole) * 1000) / 10;
  return (
    <div className="disk-composition" data-testid={IDS.composition}>
      <p className="disk-headline">
        {linux ? (
          <>
            <span className="health-num">{formatMb(used)}</span> used by Studio's Linux
          </>
        ) : (
          <>
            <span className="health-num">{formatMb(disk.free_mb)}</span> free of <span className="health-num">{formatMb(disk.total_mb)}</span>
            <span className="health-detail disk-volume">{`on ${disk.mount}`}</span>
          </>
        )}
      </p>
      <div className="disk-bar" role="img" aria-label={`${formatMb(used)} used${linux ? "" : ` of ${formatMb(disk.total_mb)}`}; the measured sections below account for ${formatMb(measured.reduce((s, x) => s + x.total_mb, 0))}`}>
        {measured.map((s, i) => (
          <span key={s.id} className="disk-bar-part" data-step={i % 5} style={{ width: `${pct(s.total_mb)}%` }} title={`${s.title}: ${formatMb(s.total_mb)}`} />
        ))}
        <span className="disk-bar-rest" style={{ width: `${Math.max(0, pct(used) - pct(measured.reduce((s, x) => s + x.total_mb, 0)))}%` }} />
      </div>
      <ul className="disk-legend">
        {measured.map((s, i) => (
          <li key={s.id}>
            <span className="disk-swatch" data-step={i % 5} aria-hidden="true" />
            {`${s.title} ${formatMb(s.total_mb)}`}
          </li>
        ))}
        <li>
          <span className="disk-swatch disk-swatch-rest" aria-hidden="true" />
          {measured.length === 0 ? `${formatMb(used)} used, nothing measured yet` : "the rest of the used space"}
        </li>
      </ul>
    </div>
  );
}

export interface DiskScreenProps {
  readonly api: StudioBridge;
  readonly pollMs?: number;
  /** The clock (tests). */
  readonly now?: () => number;
}

export function DiskScreen({ api, pollMs, now = Date.now }: DiskScreenProps) {
  const { data, problem, refetch } = useDiskRead(api, pollMs);
  const home = useHomeDir(api);
  const disk = useHomeVolume(api);
  const [measureProblem, setMeasureProblem] = useState<Failure | undefined>(undefined);
  const measure = (section: DiskSection["id"]): void => {
    void (async () => {
      const r = await ask(api, { method: "POST", path: "/health/disk/measure", body: { section } });
      setMeasureProblem(r?.ok === true ? undefined : failed(r, { action: "Measure the disk", request: "POST /health/disk/measure", undone: "nothing was measured", check: "Look at when it was last measured before you press it again." }));
      refetch();
    })();
  };
  const nowMs = now();
  return (
    <div className="health disk" data-testid={IDS.screen}>
      <nav className="health-tbar disk-trail" aria-label="Breadcrumb">
        <a className="disk-back" href="#/health" data-testid={IDS.back}>
          System health
        </a>
        <span aria-hidden="true">/</span>
        <span aria-current="page">Disk</span>
      </nav>
      {problem === undefined ? null : (
        <p className="health-problem" role="alert" data-testid={IDS.problem}>
          {data === undefined ? problem : `${problem} The sections below are the last ones read.`}
        </p>
      )}
      <FailureText failure={measureProblem} className="health-problem" />
      <div className="health-body">
        <Composition disk={disk} sections={data?.sections ?? []} />
        {data === undefined && problem === undefined ? (
          <Loading text="Reading what the kernel last measured…" onRetry={refetch}>
            <SkeletonLines shape="cards" count={3} />
          </Loading>
        ) : null}
        {data?.sections.map((s) => (
          <SectionBlock key={s.id} api={api} section={s} measuring={data.measuring.includes(s.id)} nowMs={nowMs} home={home} onMeasure={() => measure(s.id)} onAsked={refetch} />
        ))}
        {data === undefined ? null : <Cleans cleans={data.cleans} />}
        <p className="health-detail health-limits">{DISK_LIMITS}</p>
      </div>
    </div>
  );
}
