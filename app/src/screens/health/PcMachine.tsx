// System health's machine on Windows (D238): "This PC" by Windows' figures, then "Studio's Linux", which the kernel runs
// in and reads itself. Two headed parts, so neither is ever taken for the other. Same cards and dials as the Mac's page.
import type { ReactNode } from "react";
import type { HealthComputer, HealthReading } from "../../api/contract";
import { Icon } from "../../components/icons";
import { DialCard, OldLine, Stat } from "./Cards";
import { DISK_HASH, DISK_TEST_IDS } from "./disk-model";
import { Gauge } from "./Gauge";
import { memoryGauge } from "./gauge-model";
import { DISK_DETAILS_TEXT, HEALTH_TEST_IDS as IDS, formatMb } from "./model";
import { LINUX_MEANS, NOT_GIVEN, NOT_KNOWN, PC_TEST_IDS as PC, type PcView, linuxDisk, linuxDiskView, linuxMemoryView, pcCpuView, pcMemoryView } from "./pc-model";

function PcDial({ label, view, old, testId, aboutId, gaugeId }: { readonly label: string; readonly view: PcView; readonly old: string | null; readonly testId: string; readonly aboutId: string; readonly gaugeId: string }) {
  return (
    <DialCard testId={testId} label={label} value={view.value} about={{ key: `health:${aboutId}`, testId: aboutId, lines: view.about }} dial={<Gauge gauge={view.gauge} words={view.value} old={old} testId={gaugeId} />}>
      {old === null || view.gauge.value === null ? null : <OldLine old={old} />}
      <p className="health-detail">{view.detail}</p>
    </DialCard>
  );
}

/** The PC's own disks: the first with its bar, any other on a line of its own. */
function PcDisks({ pc }: { readonly pc: HealthComputer | null }) {
  const [first, ...others] = pc?.disks ?? [];
  if (first === undefined) {
    return (
      <Stat testId={PC.disk} label="Disk free" value={NOT_KNOWN}>
        <p className="health-detail">{NOT_GIVEN}</p>
      </Stat>
    );
  }
  const used = Math.max(0, first.total_mb - first.free_mb);
  return (
    <Stat testId={PC.disk} label="Disk free" value={`${formatMb(first.free_mb)} free`}>
      {first.total_mb <= 0 ? null : (
        <div className="health-bar" role="meter" aria-label={`Disk used on ${first.name}`} aria-valuemin={0} aria-valuemax={first.total_mb} aria-valuenow={used} aria-valuetext={`${formatMb(first.free_mb)} free of ${formatMb(first.total_mb)}`}>
          <span className="health-bar-fill" style={{ width: `${Math.round((used / first.total_mb) * 1000) / 10}%` }} />
        </div>
      )}
      <p className="health-detail">{`of ${formatMb(first.total_mb)} on ${first.name}`}</p>
      {others.map((d) => (
        <p key={d.name} className="health-detail">
          {`${formatMb(d.free_mb)} free of ${formatMb(d.total_mb)} on ${d.name}`}
        </p>
      ))}
    </Stat>
  );
}

function LinuxMemory({ reading, old }: { readonly reading: HealthReading; readonly old: string | null }) {
  const view = linuxMemoryView(reading, old);
  return (
    <DialCard testId={IDS.memory} label="Memory" value={view.value} about={{ key: "health:memory-about", testId: IDS.memoryAbout, lines: view.about }} dial={<Gauge gauge={memoryGauge(reading, view.used_mb)} words={view.value} old={old} testId={IDS.memoryGauge} />}>
      {old === null ? null : <OldLine old={old} />}
      <p className="health-detail">{view.detail}</p>
      <p className="health-detail" data-testid={IDS.memoryMeans}>
        {view.means}
      </p>
    </DialCard>
  );
}

function LinuxDisk({ reading, home }: { readonly reading: HealthReading; readonly home: string | undefined }) {
  const view = linuxDiskView(linuxDisk(reading.disks, home), reading.computer ?? null);
  return (
    <div className="health-stat health-stat-disk" data-testid={PC.linuxDisk}>
      <div className="health-stat-head">
        <p className="health-label">Disk used</p>
        <a className="health-details-link" href={DISK_HASH} title={DISK_DETAILS_TEXT} data-testid={DISK_TEST_IDS.link}>
          Details
          <Icon name="back" className="health-glyph health-disk-link-glyph" />
        </a>
      </div>
      <p className="health-value">{view.value}</p>
      <p className="health-detail">{view.detail}</p>
    </div>
  );
}

/** `cpu`, `swap`, `power` and `warnings` are the page's own cards, as on the Mac. */
export function PcMachine({ reading, home, old, cpu, swap, power, warnings }: { readonly reading: HealthReading; readonly home: string | undefined; readonly old: string | null; readonly cpu: ReactNode; readonly swap: ReactNode; readonly power: ReactNode; readonly warnings: ReactNode }) {
  const pc = reading.computer ?? null;
  return (
    <>
      <section className="health-section" aria-label="This PC" data-testid={PC.pc}>
        <h2 className="health-heading">This PC</h2>
        <div className="health-stats">
          <PcDial label="CPU" view={pcCpuView(pc, old)} old={old} testId={PC.cpu} aboutId={PC.cpuAbout} gaugeId={PC.cpuGauge} />
          <PcDial label="Memory" view={pcMemoryView(pc, old)} old={old} testId={PC.memory} aboutId={PC.memoryAbout} gaugeId={PC.memoryGauge} />
          <div className="health-stack">
            <PcDisks pc={pc} />
          </div>
          {power}
        </div>
      </section>
      <section className="health-section" aria-label="Studio's Linux" data-testid={PC.linux}>
        <h2 className="health-heading">Studio's Linux</h2>
        <p className="health-detail">{LINUX_MEANS}</p>
        {warnings}
        <div className="health-stats">
          {cpu}
          <LinuxMemory reading={reading} old={old} />
          <div className="health-stack">
            {swap}
            <LinuxDisk reading={reading} home={home} />
          </div>
        </div>
      </section>
    </>
  );
}
