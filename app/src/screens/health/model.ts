// System health (D70): the words and numbers the page and the Dock show. Pure. No threshold ships (invariant 1), so
// nothing here judges a number "high" or colours it: the page shows raw numbers, the OS's own memory-pressure word as
// the OS's, and Loomwright's admission state as Loomwright's behaviour.
import type { HealthFreshness, HealthProcessOwner, HealthReading, HealthSummary, HealthKillRecord } from "../../api/contract";

export const HEALTH_TEST_IDS = {
  screen: "health-screen",
  source: "health-source",
  machine: "health-machine",
  load: "health-load",
  memory: "health-memory",
  memoryBar: "health-memory-bar",
  swap: "health-swap",
  warnings: "health-warnings",
  diskWarning: "health-disk-warning",
  diskAbout: "health-disk-about",
  diskGroup: "health-disk-group",
  diskVolume: "health-disk-volume",
  disks: "health-disks",
  admission: "health-admission",
  pause: "health-pause",
  processes: "health-processes",
  processRow: "health-process",
  processCommand: "health-process-command",
  processToggle: "health-process-toggle",
  processWhy: "health-process-why",
  processesAbout: "health-processes-about",
  problem: "health-problem",
  refresh: "health-refresh",
  kill: "health-kill",
  killAsked: "health-kill-asked",
  kills: "health-kills",
  killRow: "health-kill-row",
  optimise: "health-optimise",
  leftovers: "health-leftovers",
  measure: "health-measure",
  storageRow: "health-storage-row",
  holds: "health-holds",
  holdRow: "health-hold-row",
  holdButton: "health-hold-button",
} as const;

/** How often the open page reads again. The kernel shares one sample for 4 s, so this never samples twice. */
export const PAGE_POLL_MS = 5_000;

/** How often the Dock reads the summary for its tooltip. */
export const DOCK_POLL_MS = 15_000;

/** A size in MB as people say it: `512 MB`, `2.8 GB`, `1.2 TB`. */
export function formatMb(mb: number): string {
  if (!Number.isFinite(mb)) return "—";
  if (mb < 1024) return `${Math.round(mb)} MB`;
  const gb = mb / 1024;
  if (gb < 1024) return `${gb < 100 ? Math.round(gb * 10) / 10 : Math.round(gb)} GB`;
  return `${Math.round((gb / 1024) * 10) / 10} TB`;
}

/** A load figure: one decimal below 10, whole above (`5.9`, `44`). */
export function formatLoad(n: number): string {
  return n < 10 ? String(Math.round(n * 10) / 10) : String(Math.round(n));
}

/** An age in seconds, as its two largest units: `40 s`, `12 min`, `21 h`, `3 d 4 h`. */
export function formatAge(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 === 0 || h >= 10 ? `${h} h` : `${h} h ${m % 60} min`;
  const d = Math.floor(h / 24);
  return h % 24 === 0 ? `${d} d` : `${d} d ${h % 24} h`;
}

/** The Dock's machine words: `load 44/12, swap 2.8 GB`. Numbers only, never a verdict. */
export function dockMachineText(summary: HealthSummary | undefined): string | null {
  if (summary === undefined) return null;
  const parts: string[] = [];
  if (summary.load1 !== null) parts.push(`load ${formatLoad(summary.load1)}/${summary.cpus}`);
  if (summary.swap_used_mb !== null) parts.push(`swap ${formatMb(summary.swap_used_mb)}`);
  const warned = summary.warnings;
  if (warned.length > 0) parts.push(`Loomwright warns: ${warned.join("; ")}`);
  return parts.length === 0 ? null : parts.join(", ");
}

/** The Dock glyph's tooltip: the kernel word, then the machine's numbers when read. */
export function dockHealthTip(word: string, summary: HealthSummary | undefined): string {
  const machine = dockMachineText(summary);
  return machine === null ? `System health · ${word}` : `System health · ${word} · ${machine}`;
}

const lastSegment = (path: string): string => path.split("/").filter((p) => p !== "").pop() ?? path;

/** Who a process belongs to, in a few words. */
export function ownerText(owner: HealthProcessOwner): string {
  switch (owner.kind) {
    case "studio_session":
      return owner.agent === null ? `Studio session ${owner.session_id}` : `Studio session ${owner.session_id} (${owner.agent})`;
    case "lane":
      return `Lane ${owner.lane} of ${owner.run_id}`;
    case "checkout":
      return owner.worktree === null ? `Checkout ${lastSegment(owner.checkout)}` : `Worktree ${lastSegment(owner.worktree)} in ${lastSegment(owner.checkout)}`;
    case "loomwright":
      return `Loomwright (${owner.detail})`;
    case "host_session":
      return "Claude Code session";
    case "studio":
      return owner.part === "kernel" ? "Studio's own kernel" : "The Studio app";
    case "other":
      return "Not Studio's or Loomwright's";
  }
}

/** The owner as one short badge word or two; `ownerText` is the full line, shown in the row's details. */
export function ownerBadge(owner: HealthProcessOwner): string {
  switch (owner.kind) {
    case "studio_session":
      return `Session ${owner.session_id}`;
    case "lane":
      return `Lane ${owner.lane}`;
    case "checkout":
      return owner.worktree === null ? `Checkout ${lastSegment(owner.checkout)}` : `Worktree ${lastSegment(owner.worktree)}`;
    case "loomwright":
      return "Loomwright";
    case "host_session":
      return "Claude Code";
    case "studio":
      return owner.part === "kernel" ? "Studio kernel" : "Studio app";
    case "other":
      return "Other";
  }
}

const INTERPRETERS = /^(node|python\d*(\.\d+)?|ruby|bash|zsh|sh|deno|bun|perl|java)$/;

/**
 * A process's short name, from its command line: a macOS app's executable (`Xcode`, `Loomwright Studio Helper
 * (Renderer)`), an interpreter with its script (`node daemon.js`), or the program's file name (`claude`). The full line
 * stays one click away; this is only what the table leads with.
 */
export function processName(command: string): string {
  const app = /\.app\/Contents\/MacOS\/(.+?)(?=\s+-|$)/.exec(command);
  if (app?.[1] !== undefined) return app[1];
  const words = command.trim().split(/\s+/);
  const base = (w: string): string => w.split("/").filter((p) => p !== "").pop() ?? w;
  const program = base(words[0] ?? command);
  if (INTERPRETERS.test(program)) {
    const script = words.slice(1).find((w) => !w.startsWith("-"));
    if (script !== undefined) return `${program} ${base(script)}`;
  }
  return program === "" ? command : program;
}

/**
 * When the shown reading was taken (D70). The kernel serves its last good reading at once while it takes a newer one,
 * so a busy machine shows numbers stamped with their age, never an endless "Reading the machine…".
 */
export function freshnessText(freshness: HealthFreshness | undefined, clock: string): string {
  if (freshness === undefined) return `Read at ${clock}.`;
  const when = freshness.age_s < 2 ? `Read just now (${clock})` : `Read ${formatAge(freshness.age_s)} ago (${clock})`;
  const note = freshness.note === null ? "" : ` The newest read failed, so these are the last good numbers: ${freshness.note}`;
  return `${when}${freshness.refreshing ? ", refreshing…" : "."}${note}`;
}

/** Where the numbers came from. */
export function sourceText(reading: HealthReading): string {
  const lw = reading.loomwright;
  if (reading.source === "loomwright") return `Read by Loomwright ${lw.version ?? ""}'s machine-health.sh, plus Studio's own sessions.`.replace("  ", " ");
  if (reading.fallback_reason !== null) return `The kernel's own reading. ${reading.fallback_reason}`;
  if (lw.status === "ok") return `The kernel's own reading: Loomwright ${lw.version ?? ""} has no machine-health.sh.`.replace("  ", " ");
  return "The kernel's own reading: no Loomwright install was found.";
}

/** Where a low-disk warning comes from: Loomwright's level (D70 ruling 2), never one Studio ships. */
export function diskWarningText(reading: HealthReading): string {
  if (reading.source === "loomwright") return "A low-disk warning is Loomwright's, at its own level; it shows here when Loomwright raises one.";
  return "A low-disk warning comes from Loomwright's machine-health.sh, which this install doesn't have: Studio shows the numbers only.";
}

/** D139: the Details link's one-line description, said in the Disk card's info and its tooltip. */
export const DISK_DETAILS_TEXT = "What is using the space, and what is safe to clean.";

/** A volume by a short name: the APFS Data volume as "Data volume", anything else by its mount. */
export function volumeName(mount: string): string {
  return mount === "/System/Volumes/Data" ? "Data volume" : mount;
}

/** One folder a volume holds, in a few words: the kernel's labels (home, tmp, root) or Loomwright's paths. */
export function folderWords(folder: string, home: string | undefined): string {
  const root = home?.replace(/\/+$/, "");
  if (folder === "home" || (root !== undefined && root !== "" && folder.replace(/\/+$/, "") === root)) return "your home";
  if (folder === "tmp" || /^\/(private\/)?tmp(\/|$)/.test(folder) || /^\/(private\/)?var\/folders\//.test(folder)) return "temp files";
  if (folder === "root" || folder === "/") return "the system";
  return folder;
}

/** Volumes that read the same free and total (one APFS container), said once, in the reading's order. */
export interface DiskGroup {
  readonly free_mb: number;
  readonly total_mb: number;
  readonly mounts: readonly string[];
  readonly holds: readonly string[];
}

export function diskGroups(disks: HealthReading["disks"]): DiskGroup[] {
  const groups: { free_mb: number; total_mb: number; mounts: string[]; holds: string[] }[] = [];
  for (const d of disks) {
    const g = groups.find((x) => x.free_mb === d.free_mb && x.total_mb === d.total_mb);
    if (g === undefined) groups.push({ free_mb: d.free_mb, total_mb: d.total_mb, mounts: [d.mount], holds: [...d.holds] });
    else {
      g.mounts.push(d.mount);
      for (const h of d.holds) if (!g.holds.includes(h)) g.holds.push(h);
    }
  }
  return groups;
}

/** A group's line under the figure: its total, its volumes by short name, and what it holds in a few words. */
export function diskGroupLine(g: DiskGroup, home: string | undefined, withFree: boolean): string {
  const names = g.mounts.map(volumeName);
  const words: string[] = [];
  for (const h of g.holds) {
    const w = folderWords(h, home);
    if (w !== "the system" && !words.includes(w)) words.push(w);
  }
  const head = withFree ? `${formatMb(g.free_mb)} free of ${formatMb(g.total_mb)}` : `of ${formatMb(g.total_mb)}`;
  return `${head} · ${names.join(" and ")}${words.length === 0 ? "" : ` · ${words.join(" and ")}`}`;
}

/** The OS's memory-pressure word, said as the OS's. */
export function pressureText(reading: HealthReading): string {
  const p = reading.memory.pressure;
  return p === null ? "Memory pressure: not reported on this OS" : `Memory pressure (the OS's own level): ${p}`;
}

/** The Memory card: used of total, the pressure level and the figures behind it, and the bar's fill. */
export interface MemoryView {
  readonly value: string;
  readonly detail: string;
  /** Used MB for the bar, or null when Loomwright (or the OS) gives no available figure: then no bar is drawn. */
  readonly used_mb: number | null;
}

/** Used = total − available. Without an available figure, used is "not reported": free memory is not available
 *  memory on macOS (the compressor and file cache count as used there), so it is never guessed from `free_mb`. */
export function memoryView(reading: HealthReading): MemoryView {
  const m = reading.memory;
  const available = typeof m.available_mb === "number" && Number.isFinite(m.available_mb) ? m.available_mb : null;
  const compressed = typeof m.compressed_mb === "number" && Number.isFinite(m.compressed_mb) ? m.compressed_mb : null;
  if (available === null) {
    const parts = ["Used: not reported", pressureText(reading)];
    if (compressed !== null) parts.push(`${formatMb(compressed)} compressed`);
    return { value: `${formatMb(m.total_mb)} RAM`, detail: parts.join(" · "), used_mb: null };
  }
  const used = Math.min(m.total_mb, Math.max(0, m.total_mb - available));
  const parts = [pressureText(reading), `${formatMb(available)} available`];
  if (compressed !== null) parts.push(`${formatMb(compressed)} compressed`);
  return { value: `${formatMb(used)} of ${formatMb(m.total_mb)} used`, detail: parts.join(" · "), used_mb: used };
}

/** Loomwright's lane-admission state, as Loomwright's behaviour, never Studio's verdict. */
export function admissionText(reading: HealthReading): string | null {
  const a = reading.admission;
  if (a === null) return null;
  const why = a.reason === null ? "" : ` (${a.reason})`;
  if (a.state === "ok") return `Loomwright admits new lanes: ok${why}.`;
  if (a.state === "unknown") return `Loomwright can't read the machine's load, so it treats it as ok${why}.`;
  return `Loomwright is holding new lanes: ${a.state}${why}.`;
}

/** What the Dock's Pause all does, beside what a Loomwright hold does (D70: the page says which pauses what). */
export const PAUSE_ALL_TEXT = "Pause all (in the bottom bar) pauses Studio's own sessions: no trigger fires and no kernel session starts. It does not touch Loomwright's lanes, which run outside the kernel.";

export function holdText(reading: HealthReading): string {
  const lw = reading.loomwright;
  if (lw.status !== "ok") return "Hold run pauses Loomwright's lanes. No Loomwright install was found, so there is nothing to hold.";
  if (!lw.hold) return `Hold run pauses Loomwright's lanes. Loomwright ${lw.version ?? ""} has no automate-hold.sh, so Studio can't hold a run yet; it appears here once the installed Loomwright has it.`.replace("  ", " ");
  return "Hold run pauses a Loomwright run's lanes through Loomwright's automate-hold.sh: nothing new starts in a held run, and running steps finish. Release lets it go on.";
}

/** What the process list is, said once behind "About this list". */
export const PROCESSES_ABOUT =
  "The top processes by CPU and by memory. A leftover is a process in one of your saved checkouts, their worktrees or lanes with no live session on its parent chain: Kill… asks for an approval card naming it. Everything else is report-only. Open a row for its full command, folder, owner, and what to do about it.";

export const HONEST_LIMITS =
  "Load is a one-minute average and lags a burst. Owners are read by working directory and parent chain, so a process that changed directory reads as not Studio's. Only the heaviest processes by CPU and by memory are listed. On macOS, free memory is misleading: the OS's pressure level is the measure.";

/** What became of a kill card: the kernel's own words once settled, else where it stands. */
export function killOutcomeText(k: HealthKillRecord): string {
  if (k.text !== null) return k.text;
  if (k.status === "pending") return "Waiting for your approval.";
  return "Approved: the kernel re-checks the process before it signals.";
}

/** Who may clear a storage row. */
export function storageActionText(action: "report" | "janitor"): string {
  return action === "janitor" ? "Loomwright's janitor, on the rows you tick" : "Report only: Studio doesn't clear it";
}
