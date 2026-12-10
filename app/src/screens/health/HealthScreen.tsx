// System health (D70), opened from the Dock's health glyph: the machine (load against cores, memory pressure, RAM and
// swap, disk free per volume), Loomwright's own lane-admission state, what Pause all and a Loomwright hold each
// pause, and the heaviest processes, each with its owner.
//
// Read-only. `GET /health` is read on mount and every `PAGE_POLL_MS`; the last good reading stays on screen through a
// failed read, marked with what failed. No threshold ships (invariant 1): numbers show with no warning colour. A
// process the kernel marks a leftover (a saved checkout's, worktree's or lane's, with no live session on its parent
// chain) is labelled so with the kernel's reason; everything else is report-only. Every string from the kernel is a
// React text child, never markup.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiResult, HealthProcess, HealthReading, HealthResponse, StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { formatHomePath } from "../../shell/home-path";
import { useHomeDir } from "../../shell/useHomeDir";
import {
  HEALTH_TEST_IDS as IDS,
  HONEST_LIMITS,
  PAGE_POLL_MS,
  PAUSE_ALL_TEXT,
  admissionText,
  diskWarningText,
  formatAge,
  formatLoad,
  formatMb,
  holdText,
  ownerText,
  pressureText,
  sourceText,
} from "./model";

type Problem = { readonly kind: "unreachable" } | { readonly kind: "unsupported" } | { readonly kind: "failed"; readonly text: string };

interface Read {
  readonly reading: HealthReading | undefined;
  readonly problem: Problem | undefined;
  readonly busy: boolean;
}

function problemOf(result: ApiResult<HealthResponse> | undefined): Problem | undefined {
  if (result === undefined) return { kind: "failed", text: "The window could not ask the kernel." };
  if (result.ok) return undefined;
  if (result.status === 0) return { kind: "unreachable" };
  if (result.status === 404) return { kind: "unsupported" };
  return { kind: "failed", text: `The kernel answered ${result.status}${"body" in result && typeof result.body?.message === "string" ? `: ${result.body.message}` : "."}` };
}

export function useHealthRead(api: StudioBridge, pollMs: number = PAGE_POLL_MS): Read & { readonly refetch: () => void } {
  const [read, setRead] = useState<Read>({ reading: undefined, problem: undefined, busy: true });
  const generation = useRef(0);
  const refetch = useCallback(() => {
    generation.current += 1;
    const mine = generation.current;
    setRead((r) => ({ ...r, busy: true }));
    void (async () => {
      let result: ApiResult<HealthResponse> | undefined;
      try {
        result = await api.request<HealthResponse>({ method: "GET", path: "/health" });
      } catch {
        result = undefined;
      }
      if (generation.current !== mine) return;
      const ok = result?.ok === true && typeof result.body?.health === "object" && result.body.health !== null ? result.body.health : undefined;
      setRead((r) => ({ reading: ok ?? r.reading, problem: ok === undefined ? problemOf(result) : undefined, busy: false }));
    })();
  }, [api]);
  useEffect(() => {
    refetch();
    const timer = setInterval(refetch, pollMs);
    return () => {
      clearInterval(timer);
      generation.current += 1;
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

function Stat({ label, value, detail, testId }: { readonly label: string; readonly value: string; readonly detail?: string; readonly testId: string }) {
  return (
    <div className="health-stat" data-testid={testId}>
      <p className="health-label">{label}</p>
      <p className="health-value">{value}</p>
      {detail === undefined ? null : <p className="health-detail">{detail}</p>}
    </div>
  );
}

function Machine({ reading }: { readonly reading: HealthReading }) {
  const { load, cpus, memory } = reading;
  const warnings = reading.warnings ?? [];
  const swap = memory.swap_used_mb === null ? "not reported" : memory.swap_total_mb === null ? formatMb(memory.swap_used_mb) : `${formatMb(memory.swap_used_mb)} of ${formatMb(memory.swap_total_mb)}`;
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
        <Stat
          testId={IDS.load}
          label="CPU load"
          value={load === null ? "not reported" : `${formatLoad(load.one)} on ${cpus} cores`}
          detail={load === null ? `${cpus} cores` : `1, 5, 15 min: ${formatLoad(load.one)} · ${formatLoad(load.five)} · ${formatLoad(load.fifteen)}`}
        />
        <Stat testId={IDS.memory} label="Memory" value={`${formatMb(memory.total_mb)} RAM`} detail={pressureText(reading)} />
        <Stat testId={IDS.swap} label="Swap used" value={swap} />
      </div>
      <div className="health-disks" data-testid={IDS.disks}>
        <p className="health-label">Disk free</p>
        {reading.disks.length === 0 ? (
          <p className="health-detail">Not reported.</p>
        ) : (
          <ul className="health-list">
            {reading.disks.map((d) => (
              <li key={d.mount} className="health-disk">
                <span className="health-mono">{d.mount}</span>
                <span className="health-num">{`${formatMb(d.free_mb)} free of ${formatMb(d.total_mb)}`}</span>
                {d.holds.length === 0 ? null : <span className="health-detail">{`holds ${d.holds.join(", ")}`}</span>}
              </li>
            ))}
          </ul>
        )}
        <p className="health-detail" data-testid={IDS.diskWarning}>
          {diskWarningText(reading)}
        </p>
      </div>
    </section>
  );
}

function PauseAndHold({ reading }: { readonly reading: HealthReading }) {
  const admission = admissionText(reading);
  return (
    <section className="health-section" aria-label="Pausing and holding" data-testid={IDS.pause}>
      <h2 className="health-heading">Pausing and holding</h2>
      <p className="health-text">{PAUSE_ALL_TEXT}</p>
      <p className="health-text">{holdText(reading)}</p>
      {admission === null ? null : (
        <p className="health-text" data-testid={IDS.admission}>
          {admission} <span className="health-detail">This is Loomwright's own behaviour, not a Studio setting.</span>
        </p>
      )}
    </section>
  );
}

function ProcessRow({ p, home }: { readonly p: HealthProcess; readonly home: string | undefined }) {
  return (
    <tr className="health-row" data-testid={IDS.processRow} data-pid={p.pid} data-owner={p.owner.kind} data-leftover={p.kill.offered ? "yes" : "no"}>
      <td className="health-num">{p.pid}</td>
      <td className="health-cmd">
        <span className="health-mono health-clip" title={p.command}>
          {p.command}
        </span>
        {p.cwd === null ? null : (
          <span className="health-detail health-clip" title={p.cwd}>
            {formatHomePath(p.cwd, home)}
          </span>
        )}
      </td>
      <td>
        <span className="health-owner">{ownerText(p.owner)}</span>
        {p.kill.offered ? <Badge tone="neutral">leftover</Badge> : null}
        <span className="health-detail">{p.kill.why}</span>
      </td>
      <td className="health-num">{formatAge(p.age_s)}</td>
      <td className="health-num">{`${p.cpu_pct.toFixed(1)}%`}</td>
      <td className="health-num">{formatMb(p.rss_mb)}</td>
    </tr>
  );
}

function Processes({ reading, home }: { readonly reading: HealthReading; readonly home: string | undefined }) {
  return (
    <section className="health-section" aria-label="Processes" data-testid={IDS.processes}>
      <h2 className="health-heading">Heaviest processes</h2>
      <p className="health-detail">
        The top processes by CPU and by memory. A leftover is a process in one of your saved checkouts, their worktrees or lanes with no live session on its parent chain. Everything else is report-only.
      </p>
      {reading.processes_note === null ? null : <p className="health-detail">{reading.processes_note}</p>}
      {reading.processes.length === 0 ? null : (
        <table className="health-table">
          <thead>
            <tr>
              <th scope="col">PID</th>
              <th scope="col">Command</th>
              <th scope="col">Owner</th>
              <th scope="col">Age</th>
              <th scope="col">CPU</th>
              <th scope="col">Memory</th>
            </tr>
          </thead>
          <tbody>
            {reading.processes.map((p) => (
              <ProcessRow key={`${p.pid}-${p.started_at}`} p={p} home={home} />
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
  const { reading, problem, busy, refetch } = useHealthRead(api, pollMs);
  const home = useHomeDir(api);
  return (
    <div className="health" data-testid={IDS.screen}>
      <div className="health-tbar">
        <p className="health-detail" data-testid={IDS.source}>
          {reading === undefined ? (busy ? "Reading the machine…" : "") : `${sourceText(reading)} Read at ${TIME.format(new Date(reading.at))}.`}
        </p>
        <span className="health-spacer" />
        <Button size="row" variant="secondary" loading={busy} onClick={refetch} data-testid={IDS.refresh}>
          Refresh
        </Button>
      </div>
      {problem === undefined ? null : <ProblemLine problem={problem} held={reading !== undefined} />}
      {reading === undefined ? null : (
        <div className="health-body">
          <Machine reading={reading} />
          <PauseAndHold reading={reading} />
          <Processes reading={reading} home={home} />
          <p className="health-detail health-limits">{HONEST_LIMITS}</p>
        </div>
      )}
    </div>
  );
}
