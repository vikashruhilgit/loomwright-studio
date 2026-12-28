// The System health reading (D70): one sample of the machine and what is using it, as `GET /health` answers it and
// the app's System health page and the Dock read it. Mechanism only (invariant 1): every field is a number or a fact,
// never a verdict. No threshold ships, so nothing here says "high" or "low"; Loomwright's own admission state is
// carried as Loomwright's (`admission`), labelled as its behaviour, never as Studio's judgement, and so are its
// warnings (`warnings`: D70 ruling 2's default low-disk warning is Loomwright's level, not one Studio ships).
//
// The module is a leaf other kernel parts build on (the Manager's watch switch, D70 part 3): import the reading through
// `./index.ts` only.

/** Where the numbers came from: Loomwright's `machine-health.sh --json`, or the kernel's own minimal reading. */
export type HealthSource = "loomwright" | "kernel";

/** The OS's own memory-pressure level (macOS `kern.memorystatus_vm_pressure_level`); null where the OS has none. */
export type MemoryPressure = "normal" | "warn" | "critical";

export interface LoadReading {
  readonly one: number;
  readonly five: number;
  readonly fifteen: number;
}

/** The memory in use (D227): apps + wired + compressed, the three parts Activity Monitor lists under Memory Used. */
export interface MemoryUse {
  readonly used_mb: number;
  readonly app_mb: number;
  readonly wired_mb: number;
  readonly compressed_mb: number;
}

export interface MemoryReading {
  readonly total_mb: number;
  /** The kernel's own read (`vm_stat`) whatever the source of the rest; null when it can't be read, and off macOS. */
  readonly use: MemoryUse | null;
  /** What the OS calls free. On macOS this is misleading (the page says so); pressure is the measure. */
  readonly free_mb: number | null;
  /** What the OS can hand out without swapping (Loomwright's `available_mb`, Linux `MemAvailable`); null when not
   *  reported. Never derived from `free_mb`: on macOS free memory is not available memory. */
  readonly available_mb: number | null;
  /** macOS compressor memory, as Loomwright reports it; null when not reported. */
  readonly compressed_mb: number | null;
  readonly pressure: MemoryPressure | null;
  readonly swap_used_mb: number | null;
  readonly swap_total_mb: number | null;
}

export interface DiskReading {
  /** The mount point. */
  readonly mount: string;
  /** Which of the read folders sit on it: `home`, `root`, `tmp`. */
  readonly holds: readonly string[];
  readonly free_mb: number;
  readonly total_mb: number;
  /**
   * What is used, by `df`'s own Used column. Linux only, and left out when not read. Never total less free: Linux keeps
   * a part of a disk back (5% as a rule), which is neither used nor free.
   */
  readonly used_mb?: number;
}

/**
 * Who a process belongs to. Attribution is by working directory and parent chain, so a process that changed directory
 * or runs elsewhere reads as `other` (an honest limit, said on the page).
 */
export type ProcessOwner =
  | { readonly kind: "studio_session"; readonly session_id: number; readonly agent: string | null }
  | { readonly kind: "lane"; readonly checkout: string; readonly run_id: string; readonly lane: string }
  | { readonly kind: "checkout"; readonly checkout: string; readonly worktree: string | null }
  | { readonly kind: "loomwright"; readonly detail: string }
  | { readonly kind: "host_session" }
  /** Studio itself: its kernel daemon, or the app and its Electron helpers. Never a leftover; quit Studio to stop it. */
  | { readonly kind: "studio"; readonly part: "kernel" | "app" }
  | { readonly kind: "other" };

/** Whether the kill card is offered for a process, and why (or why not), in words the page shows. */
export interface KillOffer {
  readonly offered: boolean;
  readonly why: string;
}

export interface ProcessReading {
  readonly pid: number;
  readonly ppid: number;
  /** ISO-8601, 1 s resolution: with `cmd_hash`, the identity a kill re-checks before it signals. */
  readonly started_at: string;
  readonly age_s: number;
  readonly cpu_pct: number;
  readonly rss_mb: number;
  /** The command line, cut at 200 characters. */
  readonly command: string;
  /** sha256 of the full command line, hex, first 16 characters. */
  readonly cmd_hash: string;
  readonly cwd: string | null;
  readonly owner: ProcessOwner;
  /** Whether a live host session (`claude`, or a Studio session's group) is on its parent chain. */
  readonly session_on_chain: boolean;
  readonly kill: KillOffer;
}

/** Loomwright's own lane-admission state (`machine-load.sh`), shown as a fact about Loomwright, never as Studio's verdict. */
export interface AdmissionReading {
  /** `ok`, `busy`, `overloaded` or `unknown`: the worse of the load and the memory pressure. At `overloaded` every new
   *  lane is held; at `busy` a new lane waits only when another started moments before (`automate-lanes.d/launch.sh`). */
  readonly state: string;
  readonly reason: string | null;
  /** The one-minute load Loomwright counts as busy, and as overloaded, on this machine; null when it gave none. */
  readonly busy_at: number | null;
  readonly overloaded_at: number | null;
}

/** What the active Loomwright offers this page. Each tool is found by its script in the active install, never guessed. */
export interface LoomwrightHealthCapability {
  readonly status: "ok" | "absent" | "error";
  readonly version: string | null;
  /** `scripts/machine-health.sh` is in the active install. */
  readonly machine_health: boolean;
  /** `scripts/automate-hold.sh` is in the active install. */
  readonly hold: boolean;
  readonly message: string | null;
}

/**
 * The whole computer, by its host's word, where the kernel sees only a part of it: on Windows the kernel runs in a Linux
 * with memory of its own. A figure the host does not know is null.
 */
export interface ComputerReading {
  /** When the host's figures came. */
  readonly at: string;
  /** How busy its processors are, 0 to 100. */
  readonly cpu_percent: number | null;
  readonly memory_total_mb: number;
  readonly memory_free_mb: number | null;
  /** The system's own word that memory is short. */
  readonly memory_low: boolean | null;
  readonly disks: readonly { readonly name: string; readonly free_mb: number; readonly total_mb: number }[];
}

export interface HealthReading {
  readonly schema_version: 1;
  readonly at: string;
  readonly source: HealthSource;
  /** Why the kernel's own reading was used although Loomwright declares its script (its run failed), or null. */
  readonly fallback_reason: string | null;
  readonly loomwright: LoomwrightHealthCapability;
  readonly load: LoadReading | null;
  readonly cpus: number;
  readonly memory: MemoryReading;
  readonly disks: readonly DiskReading[];
  /** The top processes by CPU and by RSS (each top `PROCESS_TOP_N`, merged), heaviest CPU first. Empty when `ps` failed. */
  readonly processes: readonly ProcessReading[];
  /** Why `processes` is empty or partial, or null. */
  readonly processes_note: string | null;
  readonly admission: AdmissionReading | null;
  /**
   * Loomwright's own warnings, as its `machine-health.sh --json` words them (for example `disk_low …`: D70 ruling 2,
   * low free disk warns by default at Loomwright's level). Studio ships no level of its own, so the kernel's own
   * reading always carries none.
   */
  readonly warnings: readonly string[];
  /** The whole computer, when the rest of this reading is not all of it; null when its figures are not known. Absent on the Mac. */
  readonly computer?: ComputerReading | null;
}

/** The Dock's one line: the machine's numbers, no verdict. */
export interface HealthSummary {
  readonly at: string;
  readonly load1: number | null;
  readonly cpus: number;
  readonly swap_used_mb: number | null;
  readonly pressure: MemoryPressure | null;
  /** Loomwright's warnings (`HealthReading.warnings`). */
  readonly warnings: readonly string[];
}
