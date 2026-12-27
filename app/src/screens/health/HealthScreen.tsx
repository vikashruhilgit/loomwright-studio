// System health (D70), opened from the Dock's health glyph: the machine (the CPU in plain words, memory pressure, RAM and
// swap, disk free per volume), Loomwright's own lane-admission state, what Pause all and a Loomwright hold each
// pause, and the heaviest processes, each with its owner.
//
// The page reads; its actions live in `./HealthActions.tsx`, each asking the kernel, never acting itself. `GET /health` is read on mount and every `PAGE_POLL_MS`, one read at a time; the last good reading stays on
// screen through a failed read, marked with what failed, and is stamped with its age while the kernel takes a newer one. No threshold ships (invariant 1): the CPU dial's zones are the core count and Loomwright's own limits (D227). A
// process the kernel marks a leftover (a saved checkout's, worktree's or lane's, with no live session on its parent
// chain) is labelled so with the kernel's reason; everything else is report-only. Every string from the kernel is a
// React text child, never markup.
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import type { ApiResult, HealthFreshness, HealthHoldRun, HealthKillRecord, HealthProcess, HealthReading, HealthResponse, StudioBridge } from "../../api/contract";
import { DISK_HASH, DISK_TEST_IDS } from "./disk-model";
import { HoldControls, KillControl, Optimise, RecentKills } from "./HealthActions";
import { Gauge } from "./Gauge";
import { cpuGauge, memoryGauge, oldAge } from "./gauge-model";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { ClippedValue } from "../../components/CopyValue/CopyValue";
import { Icon } from "../../components/icons";
import { formatHomePath } from "../../shell/home-path";
import { useHomeDir } from "../../shell/useHomeDir";
import {
  HEALTH_TEST_IDS as IDS,
  HONEST_LIMITS,
  PROCESSES_ABOUT,
  PAGE_POLL_MS,
  PAUSE_ALL_TEXT,
  admissionText,
  cpuView,
  DISK_DETAILS_TEXT,
  diskGroupLine,
  diskGroups,
  diskWarningText,
  formatAge,
  freshnessText,
  formatMb,
  holdText,
  memoryView,
  ownerBadge,
  ownerText,
  processName,
  sourceText,
  swapView,
} from "./model";
import { LargeLoader } from "../../components/Loader/Loader";
import { useKept } from "../../shell/navigation";
import { PowerCard } from "../power/PowerCard";
import { PowerStrip } from "../power/PowerStrip";

type Problem = { readonly kind: "unreachable" } | { readonly kind: "unsupported" } | { readonly kind: "failed"; readonly text: string };

interface Read {
  readonly reading: HealthReading | undefined;
  readonly freshness: HealthFreshness | undefined;
  readonly kills: readonly HealthKillRecord[];
  readonly holds: readonly HealthHoldRun[];
  readonly problem: Problem | undefined;
  readonly busy: boolean;
  /** When the shown reading arrived (`Date.now()`, which counts time asleep), so its age still grows while the kernel can't be reached. */
  readonly readAt: number;
}

function problemOf(result: ApiResult<HealthResponse> | undefined): Problem | undefined {
  if (result === undefined) return { kind: "failed", text: "The window could not ask the kernel." };
  if (result.ok) return undefined;
  if (result.status === 0) return { kind: "unreachable" };
  if (result.status === 404) return { kind: "unsupported" };
  return { kind: "failed", text: `The kernel answered ${result.status}${"body" in result && typeof result.body?.message === "string" ? `: ${result.body.message}` : "."}` };
}

/**
 * Reads `GET /health` on mount and every `pollMs`, one request at a time: a poll that comes while a read is still out
 * waits for it rather than starting another, and every answer is kept. (The page used to start a new read each poll and
 * drop the older one's answer, so once a read took longer than the poll, which it does on a busy machine, no answer
 * was ever shown: the 2026-12-11 hang.) A refresh asked for during a read runs once that read is back.
 */
export function useHealthRead(api: StudioBridge, pollMs: number = PAGE_POLL_MS): Read & { readonly refetch: () => void } {
  const [read, setRead] = useState<Read>({ reading: undefined, freshness: undefined, kills: [], holds: [], problem: undefined, busy: true, readAt: 0 });
  const inFlight = useRef(false);
  const again = useRef(false);
  const alive = useRef(true);
  const refetch = useCallback(() => {
    if (inFlight.current) {
      again.current = true;
      return;
    }
    inFlight.current = true;
    setRead((r) => ({ ...r, busy: true }));
    void (async () => {
      let result: ApiResult<HealthResponse> | undefined;
      try {
        result = await api.request<HealthResponse>({ method: "GET", path: "/health" });
      } catch {
        result = undefined;
      }
      inFlight.current = false;
      if (!alive.current) return;
      const ok = result?.ok === true && typeof result.body?.health === "object" && result.body.health !== null ? result.body.health : undefined;
      const body = ok === undefined || result?.ok !== true ? undefined : result.body;
      setRead((r) => ({
        reading: ok ?? r.reading,
        freshness: body === undefined ? r.freshness : body.freshness,
        kills: body === undefined ? r.kills : Array.isArray(body.kills) ? body.kills : [],
        holds: body === undefined ? r.holds : Array.isArray(body.holds) ? body.holds : [],
        problem: ok === undefined ? problemOf(result) : undefined,
        busy: false,
        readAt: ok === undefined ? r.readAt : Date.now(),
      }));
      if (again.current) {
        again.current = false;
        refetch();
      }
    })();
  }, [api]);
  useEffect(() => {
    alive.current = true;
    refetch();
    const timer = setInterval(() => {
      // A poll while a read is out is not queued: the next tick asks again.
      if (!inFlight.current) refetch();
    }, pollMs);
    return () => {
      clearInterval(timer);
      alive.current = false;
    };
  }, [refetch, pollMs]);
  return { ...read, refetch };
}

function ProblemLine({ problem, held }: { readonly problem: Problem; readonly held: boolean }) {
  const text =
    problem.kind === "unreachable"
      ? "The kernel can't be reached."
      : problem.kind === "unsupported"
        ? "This kernel has no System health reading. Update Studio's kernel to see it."
        : problem.text;
  return (
    <p className="health-problem" role="alert" data-testid={IDS.problem}>
      {held ? `${text} The numbers below are the last ones read.` : text}
    </p>
  );
}

/** The About button beside a card's label (D139: the same toggle as a Loomwright setting's). */
function AboutToggle({ open, controls, onToggle, title, testId }: { readonly open: boolean; readonly controls: string; readonly onToggle: () => void; readonly title?: string; readonly testId: string }) {
  return (
    <button type="button" className="health-about-toggle" aria-expanded={open} aria-controls={controls} title={title} onClick={onToggle} data-testid={testId}>
      <svg className="health-about-glyph" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
        <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M12 11v5M12 8h.01" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
      About
    </button>
  );
}

/** One card: its label with About beside it (when it has one), the answer, then whatever explains it. */
function Stat({ label, value, about, testId, children }: { readonly label: string; readonly value: string; readonly about?: { readonly key: string; readonly testId: string; readonly lines: readonly string[] }; readonly testId: string; readonly children?: ReactNode }) {
  const [open, setOpen] = useKept(about?.key ?? `health:${testId}`, false);
  const aboutId = useId();
  return (
    <div className="health-stat" data-testid={testId}>
      <div className="health-stat-head">
        <p className="health-label">{label}</p>
        {about === undefined ? null : <AboutToggle open={open} controls={aboutId} onToggle={() => setOpen((o) => !o)} testId={about.testId} />}
      </div>
      <p className="health-value">{value}</p>
      {children}
      {about === undefined ? null : (
        <div id={aboutId} className="health-stat-about" hidden={!open}>
          {about.lines.map((line) => (
            <p key={line} className="health-text">
              {line}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

/** One dial with its words beside it (D227): the label with About, the answer, then the quiet lines. */
function DialCard({ label, value, about, testId, dial, children }: { readonly label: string; readonly value: string; readonly about: { readonly key: string; readonly testId: string; readonly lines: readonly string[] }; readonly testId: string; readonly dial: ReactNode; readonly children?: ReactNode }) {
  const [open, setOpen] = useKept(about.key, false);
  const aboutId = useId();
  return (
    <div className="health-stat health-dial" data-testid={testId}>
      {dial}
      <div className="health-dial-words">
        <div className="health-stat-head">
          <p className="health-label">{label}</p>
          <AboutToggle open={open} controls={aboutId} onToggle={() => setOpen((o) => !o)} testId={about.testId} />
        </div>
        <p className="health-dial-value">{value}</p>
        {children}
      </div>
      <div id={aboutId} className="health-stat-about" hidden={!open}>
        {about.lines.map((line) => (
          <p key={line} className="health-text">
            {line}
          </p>
        ))}
      </div>
    </div>
  );
}

/** Beside an old reading's grey dial: its age, and that a newer one is not here yet. */
function OldLine({ old }: { readonly old: string }) {
  return (
    <p className="health-detail">
      <strong className="health-old">{`Read ${old} ago.`}</strong> Studio has no newer reading yet. It will try again.
    </p>
  );
}

/** How busy the CPU is: the one-minute load on a dial whose limits are Loomwright's, and what that means in words. */
function CpuStat({ reading, old }: { readonly reading: HealthReading; readonly old: string | null }) {
  const view = cpuView(reading, old);
  return (
    <DialCard testId={IDS.load} label="CPU" value={view.value} about={{ key: "health:cpu-about", testId: IDS.loadAbout, lines: view.about }} dial={<Gauge gauge={cpuGauge(reading)} words={view.value} old={old} testId={IDS.loadGauge} />}>
      {old === null ? null : <OldLine old={old} />}
      {view.detail === null ? null : <p className="health-detail">{view.detail}</p>}
      {view.lanes === null ? null : (
        <p className="health-detail" data-testid={IDS.loadLanes}>
          {view.lanes}
        </p>
      )}
    </DialCard>
  );
}

/** GB used of the GB installed on a dial without zones, beside the system's own answer, which is what decides. */
function MemoryStat({ reading, old }: { readonly reading: HealthReading; readonly old: string | null }) {
  const view = memoryView(reading, old);
  return (
    <DialCard testId={IDS.memory} label="Memory" value={view.value} about={{ key: "health:memory-about", testId: IDS.memoryAbout, lines: view.about }} dial={<Gauge gauge={memoryGauge(reading, view.used_mb)} words={view.value} old={old} testId={IDS.memoryGauge} />}>
      {old === null ? null : <OldLine old={old} />}
      {view.detail === null ? null : <p className="health-detail">{view.detail}</p>}
      <p className="health-detail" data-testid={IDS.memoryMeans}>
        {view.means}
      </p>
    </DialCard>
  );
}

/**
 * Disk free (D133, D139): a card like CPU, Memory and Swap: the label, the figure, a plain-ink bar like Memory's and
 * one quiet line. Volumes that read the same numbers (one APFS container, "/" and its Data volume) are said once.
 * Beside the label, About opens what each volume holds in full and where a low-disk warning comes from (the same
 * toggle as a Loomwright setting's About), and Details opens the disk detail page.
 */
function DiskStat({ reading, home }: { readonly reading: HealthReading; readonly home: string | undefined }) {
  const [open, setOpen] = useKept("health:disk-about", false);
  const aboutId = useId();
  const groups = diskGroups(reading.disks);
  const head = groups[0];
  return (
    <div className="health-stat health-stat-disk" data-testid={IDS.disks}>
      <div className="health-stat-head">
        <p className="health-label">Disk free</p>
        <AboutToggle open={open} controls={aboutId} onToggle={() => setOpen((o) => !o)} title={DISK_DETAILS_TEXT} testId={IDS.diskAbout} />
        <a className="health-details-link" href={DISK_HASH} title={DISK_DETAILS_TEXT} data-testid={DISK_TEST_IDS.link}>
          Details
          <Icon name="back" className="health-glyph health-disk-link-glyph" />
        </a>
      </div>
      {head === undefined ? (
        <p className="health-detail">Not reported.</p>
      ) : (
        <>
          <p className="health-value">{`${formatMb(head.free_mb)} free`}</p>
          {head.total_mb <= 0 ? null : (
            <div className="health-bar" role="meter" aria-label={`Disk used on ${head.mounts.join(" and ")}`} aria-valuemin={0} aria-valuemax={head.total_mb} aria-valuenow={head.total_mb - head.free_mb} aria-valuetext={`${formatMb(head.free_mb)} free of ${formatMb(head.total_mb)}`}>
              <span className="health-bar-fill" style={{ width: `${Math.round(((head.total_mb - head.free_mb) / head.total_mb) * 1000) / 10}%` }} />
            </div>
          )}
          {groups.map((g, i) => (
            <p key={g.mounts.join(" ")} className="health-detail" data-testid={IDS.diskGroup}>
              {diskGroupLine(g, home, i > 0)}
            </p>
          ))}
        </>
      )}
      <div id={aboutId} className="health-stat-about" hidden={!open}>
        <p className="health-text">{`${DISK_DETAILS_TEXT} Details opens the disk detail page.`}</p>
        {reading.disks.length === 0 ? null : (
          <ul className="health-list">
            {reading.disks.map((d) => (
              <li key={d.mount} className="health-disk" data-testid={IDS.diskVolume}>
                <span className="health-num">{`${formatMb(d.free_mb)} free of ${formatMb(d.total_mb)}`}</span>
                <span className="health-detail">
                  {"on "}
                  <span className="health-mono health-disk-mount">{d.mount}</span>
                  {d.holds.length === 0 ? null : (
                    <>
                      {" · holds "}
                      <span className="health-mono health-disk-mount">{d.holds.map((h) => formatHomePath(h, home)).join(", ")}</span>
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="health-text" data-testid={IDS.diskWarning}>
          {diskWarningText(reading)}
        </p>
      </div>
    </div>
  );
}

function Machine({ api, reading, home, old }: { readonly api: StudioBridge; readonly reading: HealthReading; readonly home: string | undefined; readonly old: string | null }) {
  const warnings = reading.warnings;
  const swap = swapView(reading);
  return (
    <section className="health-section" aria-label="Machine" data-testid={IDS.machine}>
      {warnings.length === 0 ? null : (
        <ul className="health-warnings" data-testid={IDS.warnings} aria-label="Loomwright's warnings">
          {warnings.map((w) => (
            <li key={w}>
              <Badge tone="attention">Loomwright warns</Badge> <span className="health-text">{w}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="health-stats">
        <CpuStat reading={reading} old={old} />
        <MemoryStat reading={reading} old={old} />
        <div className="health-stack">
          <Stat testId={IDS.swap} label="Memory moved to disk" value={swap.value}>
            {swap.detail === null ? null : <p className="health-detail">{swap.detail}</p>}
          </Stat>
          <DiskStat reading={reading} home={home} />
        </div>
        <PowerCard api={api} />
      </div>
    </section>
  );
}

function PauseAndHold({ api, reading, holds, home, onDone }: { readonly api: StudioBridge; readonly reading: HealthReading; readonly holds: readonly HealthHoldRun[]; readonly home: string | undefined; readonly onDone: () => void }) {
  const admission = admissionText(reading);
  return (
    <section className="health-section" aria-label="Pausing and holding" data-testid={IDS.pause}>
      <h2 className="health-heading">Pausing and holding</h2>
      <dl className="health-facts">
        <dt>Pause all</dt>
        <dd className="health-text">{PAUSE_ALL_TEXT}</dd>
        <dt>Hold a run</dt>
        <dd>
          <p className="health-text">{holdText(reading)}</p>
          <HoldControls api={api} reading={reading} holds={holds} home={home} onDone={onDone} />
        </dd>
        {admission === null ? null : (
          <>
            <dt>New lanes</dt>
            <dd className="health-text" data-testid={IDS.admission}>
              {admission} <span className="health-detail">This is Loomwright's own behaviour, not a Studio setting.</span>
            </dd>
          </>
        )}
      </dl>
    </section>
  );
}

/** One process: its short name and PID, one owner badge, and its numbers; the full command, folder, owner and the
 *  kernel's reason sit behind the row's disclosure. Kill… stays on the row for a leftover. */
function ProcessRow({ api, p, home, onAsked }: { readonly api: StudioBridge; readonly p: HealthProcess; readonly home: string | undefined; readonly onAsked: () => void }) {
  const [open, setOpen] = useKept(`health:process:${p.pid}`, false);
  const detailsId = useId();
  const name = processName(p.command);
  return (
    <>
      <tr className="health-row" data-testid={IDS.processRow} data-pid={p.pid} data-owner={p.owner.kind} data-leftover={p.kill.offered ? "yes" : "no"} data-open={open ? "yes" : "no"}>
        <td className="health-proc">
          <button type="button" className="health-proc-toggle" aria-expanded={open} aria-controls={detailsId} title={p.command} onClick={() => setOpen((o) => !o)} data-testid={IDS.processToggle}>
            <Icon name="back" className="health-glyph health-proc-chevron" />
            <span className="health-proc-name">{name}</span>
          </button>
          <span className="health-proc-pid">{p.pid}</span>
        </td>
        <td className="health-owner-cell">
          <span className="health-owner" title={ownerText(p.owner)}>
            {ownerBadge(p.owner)}
          </span>
          {p.kill.offered ? <Badge tone="neutral">leftover</Badge> : null}
        </td>
        <td className="health-num">{`${p.cpu_pct.toFixed(1)}%`}</td>
        <td className="health-num">{formatMb(p.rss_mb)}</td>
        <td className="health-num health-age">{formatAge(p.age_s)}</td>
        <td className="health-act">{p.kill.offered ? <KillControl api={api} p={p} onAsked={onAsked} /> : null}</td>
      </tr>
      <tr className="health-row-details" id={detailsId} hidden={!open}>
        <td colSpan={6}>
          <dl className="health-facts health-facts-compact">
            <dt>Command</dt>
            <dd>
              <ClippedValue value={p.command} what="command" mono testId={IDS.processCommand} />
            </dd>
            <dt>PID</dt>
            <dd>
              <ClippedValue value={String(p.pid)} what="PID" mono />
            </dd>
            {p.cwd === null ? null : (
              <>
                <dt>Folder</dt>
                <dd>
                  <ClippedValue value={p.cwd} display={formatHomePath(p.cwd, home)} what="folder" mono />
                </dd>
              </>
            )}
            <dt>Owner</dt>
            <dd className="health-text">{ownerText(p.owner)}</dd>
            <dt>{p.kill.offered ? "Why Kill… is offered" : "What to do"}</dt>
            <dd className="health-text" data-testid={IDS.processWhy}>
              {p.kill.why}
            </dd>
          </dl>
        </td>
      </tr>
    </>
  );
}

function About({ label, children, testId }: { readonly label: string; readonly children: string; readonly testId?: string }) {
  return (
    <details className="health-about" data-testid={testId}>
      <summary>{label}</summary>
      <p className="health-text">{children}</p>
    </details>
  );
}

function Processes({ api, reading, home, onAsked }: { readonly api: StudioBridge; readonly reading: HealthReading; readonly home: string | undefined; readonly onAsked: () => void }) {
  return (
    <section className="health-section" aria-label="Processes" data-testid={IDS.processes}>
      <div className="health-section-head">
        <h2 className="health-heading">Heaviest processes</h2>
        <About label="About this list" testId={IDS.processesAbout}>
          {PROCESSES_ABOUT}
        </About>
      </div>
      {reading.processes_note === null ? null : <p className="health-detail">{reading.processes_note}</p>}
      {reading.processes.length === 0 ? null : (
        <table className="health-table">
          <thead>
            <tr>
              <th scope="col">Process</th>
              <th scope="col">Owner</th>
              <th scope="col" className="health-th-num">CPU</th>
              <th scope="col" className="health-th-num">Memory</th>
              <th scope="col" className="health-th-num">Age</th>
              <th scope="col">
                <span className="health-sr-only">Action</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {reading.processes.map((p) => (
              <ProcessRow key={`${p.pid}-${p.started_at}`} api={api} p={p} home={home} onAsked={onAsked} />
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

const TIME = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

export interface HealthScreenProps {
  readonly api: StudioBridge;
  readonly pollMs?: number;
}

export function HealthScreen({ api, pollMs }: HealthScreenProps) {
  const { reading, freshness, kills, holds, problem, busy, readAt, refetch } = useHealthRead(api, pollMs);
  const home = useHomeDir(api);
  return (
    <div className="health" data-testid={IDS.screen}>
      <div className="health-tbar">
        <p className="health-detail" data-testid={IDS.source}>
          {reading === undefined ? "" : `${sourceText(reading)} ${freshnessText(freshness, TIME.format(new Date(reading.at)))}`}
        </p>
        <span className="health-spacer" />
        <Button size="row" variant="secondary" loading={busy} onClick={refetch} data-testid={IDS.refresh}>
          Refresh
        </Button>
      </div>
      <PowerStrip api={api} />
      {problem === undefined ? null : <ProblemLine problem={problem} held={reading !== undefined} />}
      {reading === undefined && busy && problem === undefined ? <LargeLoader text="Reading the machine…" testId="health-loading" onRetry={refetch} /> : null}
      {reading === undefined ? null : (
        <div className="health-body">
          <Machine api={api} reading={reading} home={home} old={oldAge(freshness, problem !== undefined, problem === undefined ? 0 : (Date.now() - readAt) / 1000)} />
          <PauseAndHold api={api} reading={reading} holds={holds} home={home} onDone={refetch} />
          <Processes api={api} reading={reading} home={home} onAsked={refetch} />
          <RecentKills kills={kills} />
          <Optimise api={api} reading={reading} home={home} />
          <About label="About these numbers">{HONEST_LIMITS}</About>
        </div>
      )}
    </div>
  );
}
