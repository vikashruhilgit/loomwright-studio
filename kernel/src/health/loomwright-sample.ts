// Loomwright's `machine-health.sh --json` (D70's one read-only sample), read into the page's shape. The contract is
// Loomwright's MACHINE_HEALTH_JSON v1 (`docs/result-schemas/machine-health-json.md` in Loomwright: `load{load1,load5,
// load15}`, `top{by_cpu[],by_rss[]}`, `orphans[]`, `cpu_pct`, owners `host_session:<pid>` …), not yet released on
// 2026-12-10. The reader gates on `schema_version` 1, still accepts the D70 draft's spellings, and refuses (falls back
// to the kernel's own reading, saying why) when the core numbers are missing. It never guesses a number.
//
// A process's identity (start time, command hash) is the kernel's own `ps` read whenever the kernel has the pid, so the
// guarded kill's re-check (`./kill.ts`), which re-reads `ps`, compares like with like.
//
// Studio adds only what Loomwright can't know (D70): its own sessions. A process Loomwright calls `host_session` or
// `other` whose parent chain holds a Studio session's group reads as that session. A kill is offered only when
// Loomwright says `checkout_orphan` AND the kernel's own parent-chain read finds no live session: both must agree.
import { type LiveStudioSession, COMMAND_MAX, commandHash, isHostSessionCommand, ownerOfCwd, studioKillWhy, studioPartOf } from "./attribute.js";
import { parseLstart } from "./parse.js";
import type { PsRow } from "./parse.js";
import type { HealthContext, HealthDeps } from "./sample.js";
import { MACHINE_HEALTH_TIMEOUT_MS, readProcessTable } from "./sample.js";
import type { AdmissionReading, DiskReading, HealthReading, KillOffer, LoadReading, MemoryPressure, MemoryReading, ProcessOwner, ProcessReading } from "./types.js";

type Obj = Readonly<Record<string, unknown>>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function num(o: unknown, ...keys: string[]): number | null {
  if (!isObj(o)) return null;
  for (const k of keys) {
    const v = o[k];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  }
  return null;
}

function str(o: unknown, ...keys: string[]): string | null {
  if (!isObj(o)) return null;
  for (const k of keys) {
    const v = o[k];
    if (typeof v === "string" && v !== "") return v;
  }
  return null;
}

function readLoad(j: Obj): LoadReading | null {
  const l = j.load;
  if (Array.isArray(l) && l.length >= 3 && l.slice(0, 3).every((n) => typeof n === "number")) return { one: l[0] as number, five: l[1] as number, fifteen: l[2] as number };
  const src = isObj(l) ? l : j;
  const one = num(src, "1", "one", "load1");
  const five = num(src, "5", "five", "load5");
  const fifteen = num(src, "15", "fifteen", "load15");
  return one === null || five === null || fifteen === null ? null : { one, five, fifteen };
}

function readPressure(v: string | null): MemoryPressure | null {
  if (v === null) return null;
  if (v === "normal" || v === "ok") return "normal";
  if (v === "warn" || v === "busy") return "warn";
  if (v === "critical" || v === "overloaded") return "critical";
  return null;
}

function readMemory(j: Obj, fallbackTotalMb: number): Omit<MemoryReading, "use"> {
  const m = isObj(j.memory) ? j.memory : {};
  return {
    total_mb: num(m, "total_mb") ?? fallbackTotalMb,
    free_mb: num(m, "free_mb", "free"),
    available_mb: num(m, "available_mb"),
    compressed_mb: num(m, "compressed_mb"),
    pressure: readPressure(str(m, "pressure", "mem_pressure", "pressure_level")),
    swap_used_mb: num(m, "swap_used_mb"),
    swap_total_mb: num(m, "swap_total_mb"),
  };
}

function readDisks(j: Obj): DiskReading[] {
  if (!Array.isArray(j.disks)) return [];
  const out: DiskReading[] = [];
  for (const d of j.disks) {
    const mount = str(d, "mount", "mounted_on", "volume", "path");
    const free = num(d, "free_mb") ?? (num(d, "free_kb") === null ? null : Math.round((num(d, "free_kb") as number) / 1024));
    const total = num(d, "total_mb") ?? (num(d, "total_kb") === null ? null : Math.round((num(d, "total_kb") as number) / 1024));
    if (mount === null || free === null || total === null) continue;
    const listed = isObj(d) ? (Array.isArray(d.paths) ? d.paths : Array.isArray(d.holds) ? d.holds : typeof d.for === "string" ? [d.for] : []) : [];
    const holds = listed.filter((h): h is string => typeof h === "string");
    const seen = out.find((x) => x.mount === mount);
    if (seen === undefined) out.push({ mount, holds, free_mb: free, total_mb: total });
  }
  return out;
}

/** Loomwright's `owner` string (`lane:<run>/<L>`, `registered:<kind>`, `ci_slot`, `checkout_orphan:<path>`, `host_session:<pid>`, `other`). */
function readOwner(raw: string | null, cwd: string | null, checkouts: readonly string[]): { owner: ProcessOwner; orphan: boolean } {
  const s = raw ?? "other";
  const lane = /^lane:([^/]+)\/(.+)$/.exec(s);
  if (lane !== null) {
    const fromCwd = cwd === null ? undefined : ownerOfCwd(cwd, checkouts);
    return { owner: { kind: "lane", checkout: fromCwd?.kind === "lane" || fromCwd?.kind === "checkout" ? fromCwd.checkout : "", run_id: lane[1] as string, lane: lane[2] as string }, orphan: false };
  }
  if (s.startsWith("checkout_orphan:")) {
    const path = s.slice("checkout_orphan:".length);
    const fromCwd = ownerOfCwd(cwd ?? path, checkouts);
    return { owner: fromCwd ?? { kind: "checkout", checkout: path, worktree: null }, orphan: true };
  }
  if (s.startsWith("registered:")) return { owner: { kind: "loomwright", detail: s }, orphan: false };
  if (s === "ci_slot") return { owner: { kind: "loomwright", detail: "CI slot" }, orphan: false };
  if (s === "host_session" || s.startsWith("host_session:")) return { owner: { kind: "host_session" }, orphan: false };
  return { owner: { kind: "other" }, orphan: false };
}

function topRows(j: Obj): readonly unknown[] {
  if (Array.isArray(j.top)) return j.top;
  if (isObj(j.top)) {
    const t = j.top;
    return [
      ...(Array.isArray(t.by_cpu) ? t.by_cpu : []),
      ...(Array.isArray(t.by_rss) ? t.by_rss : []),
      ...(Array.isArray(t.cpu) ? t.cpu : []),
      ...(Array.isArray(t.rss) ? t.rss : []),
      // Loomwright's leftovers, listed even when they are not among the heaviest.
      ...(Array.isArray(j.orphans) ? j.orphans : []),
    ];
  }
  return Array.isArray(j.orphans) ? j.orphans : [];
}

function startedAt(row: unknown): number | null {
  const lstart = str(row, "lstart");
  if (lstart === null) return null;
  return parseLstart(lstart) ?? (Number.isFinite(Date.parse(lstart)) ? Date.parse(lstart) : null);
}

function readProcesses(j: Obj, table: readonly PsRow[], ctx: HealthContext, nowMs: number): ProcessReading[] {
  const byPid = new Map<number, PsRow>(table.map((r) => [r.pid, r]));
  const sessionByPgid = new Map<number, LiveStudioSession>(ctx.sessions.map((s) => [s.pgid, s]));
  const chain = (pid: number): { session: LiveStudioSession | undefined; host: boolean } => {
    let cur = byPid.get(pid);
    for (let i = 0; i < 64 && cur !== undefined; i += 1) {
      const s = sessionByPgid.get(cur.pgid);
      if (s !== undefined) return { session: s, host: true };
      if (isHostSessionCommand(cur.args)) return { session: undefined, host: true };
      if (cur.ppid <= 1) break;
      cur = byPid.get(cur.ppid);
    }
    return { session: undefined, host: false };
  };
  const seen = new Set<number>();
  const out: ProcessReading[] = [];
  for (const row of topRows(j)) {
    const pid = num(row, "pid");
    if (pid === null || seen.has(pid)) continue;
    seen.add(pid);
    // The kernel's own ps row is the identity whenever it has the pid: the kill's re-check re-reads ps, so a hash or start
    // time Loomwright computed another way would read as "changed" and refuse every kill.
    const mine = byPid.get(pid);
    const etime = num(row, "etime_s");
    const started = mine?.startedAtMs ?? startedAt(row) ?? (etime === null ? null : nowMs - etime * 1000);
    const fullCommand = mine?.args ?? str(row, "command", "args", "cmd") ?? "";
    const cwd = str(row, "cwd");
    const read = readOwner(str(row, "owner"), cwd, ctx.checkouts);
    const ours = table.length === 0 ? { session: undefined, host: true } : chain(pid);
    const part = studioPartOf(pid, fullCommand, ctx.studio);
    const owner: ProcessOwner = part !== null ? { kind: "studio", part } : ours.session !== undefined ? { kind: "studio_session", session_id: ours.session.session_id, agent: ours.session.agent } : read.owner;
    // Offered only when the kernel's own ps has the pid too: the kill's re-check needs that same read. Never for Studio itself.
    const offered = part === null && read.orphan && mine !== undefined && !ours.host && started !== null;
    const kill: KillOffer = owner.kind === "studio"
      ? { offered: false, why: studioKillWhy(owner.part) }
      : offered
      ? { offered: true, why: `No live session on its parent chain (Loomwright's checkout_orphan, re-read by the kernel): a leftover in ${owner.kind === "checkout" ? (owner.worktree ?? owner.checkout) : owner.kind === "lane" ? `lane ${owner.lane}` : "a checkout"}.` }
      : owner.kind === "studio_session"
        ? { offered: false, why: `Studio session ${owner.session_id}'s process: stop it from that session.` }
        : read.orphan
          ? { offered: false, why: table.length === 0 ? "The kernel could not read the process table to re-check its parent chain: report only." : "A live session on its parent chain still owns it: report only." }
          : { offered: false, why: owner.kind === "other" ? "Not Studio's or Loomwright's: report only. Close it in its own app or in Activity Monitor." : owner.kind === "lane" ? `Lane ${owner.lane}'s process: Loomwright stops a lane (lane-remove --stop).` : owner.kind === "loomwright" ? "Loomwright's: stop it through Loomwright." : "A Claude Code session: report only." };
    out.push({
      pid,
      ppid: mine?.ppid ?? num(row, "ppid") ?? 0,
      started_at: started === null ? "" : new Date(started).toISOString(),
      age_s: started === null ? 0 : Math.max(0, Math.round((nowMs - started) / 1000)),
      cpu_pct: num(row, "cpu_pct", "%cpu", "pcpu", "cpu") ?? 0,
      rss_mb: num(row, "rss_mb") ?? 0,
      command: fullCommand.slice(0, COMMAND_MAX),
      cmd_hash: mine === undefined ? (str(row, "cmd_hash") ?? commandHash(fullCommand)) : commandHash(fullCommand),
      cwd,
      owner,
      session_on_chain: ours.host,
      kill,
    });
  }
  return out.sort((a, b) => b.cpu_pct - a.cpu_pct || b.rss_mb - a.rss_mb);
}

/** `machine-load.sh --json`'s object, whether read on its own or inside `machine-health.sh`'s answer. */
export function parseAdmission(m: unknown): AdmissionReading | null {
  const state = str(m, "state");
  if (state === null) return null;
  const busy = num(m, "busy_at");
  const over = num(m, "overloaded_at");
  return { state, reason: busy !== null && over !== null ? `its defaults: busy at load ${busy}, overloaded at ${over}` : null, busy_at: busy, overloaded_at: over };
}

/** At most this many of Loomwright's warnings are carried, each clipped: they are shown as text, never as markup. */
export const WARNINGS_MAX = 8;

function readWarnings(j: Obj): string[] {
  const raw = Array.isArray(j.warnings) ? j.warnings : isObj(j.machine) && Array.isArray(j.machine.warnings) ? j.machine.warnings : [];
  return raw
    .filter((w): w is string => typeof w === "string" && w.trim() !== "")
    .slice(0, WARNINGS_MAX)
    .map((w) => w.trim().slice(0, 200));
}

export type LoomwrightMachine =
  | { readonly ok: true; readonly reading: Omit<HealthReading, "schema_version" | "at" | "source" | "fallback_reason" | "loomwright" | "memory"> & { readonly memory: Omit<MemoryReading, "use"> } }
  | { readonly ok: false; readonly reason: string };

/** Parse one `machine-health.sh --json` answer. Exported for the tests. */
export function parseLoomwrightMachine(stdout: string, table: readonly PsRow[], ctx: HealthContext, nowMs: number, fallbackTotalMb: number): LoomwrightMachine {
  let j: unknown;
  try {
    j = JSON.parse(stdout);
  } catch {
    return { ok: false, reason: "Loomwright's machine-health.sh printed no JSON." };
  }
  if (!isObj(j)) return { ok: false, reason: "Loomwright's machine-health.sh printed no JSON object." };
  const version = num(j, "schema_version");
  if (version !== null && version !== 1) return { ok: false, reason: `Loomwright's machine-health.sh answers schema ${version}; this Studio reads schema 1.` };
  const load = readLoad(j);
  const cpus = num(j, "cpus") ?? num(j.load, "cpus");
  if (load === null || cpus === null) return { ok: false, reason: "Loomwright's machine-health.sh answer has no load or CPU count this Studio reads." };
  return {
    ok: true,
    reading: {
      load,
      cpus,
      memory: readMemory(j, fallbackTotalMb),
      disks: readDisks(j),
      processes: ctx.withoutProcesses === true ? [] : readProcesses(j, table, ctx, nowMs),
      processes_note: ctx.withoutProcesses !== true && table.length === 0 ? "The kernel could not read the process table, so Studio's sessions are not marked and no kill is offered." : null,
      admission: parseAdmission(isObj(j.machine) ? j.machine : j.admission),
      warnings: readWarnings(j),
    },
  };
}

export async function readLoomwrightMachine(deps: HealthDeps, ctx: HealthContext, script: string): Promise<LoomwrightMachine> {
  const [run, table] = await Promise.all([deps.exec("/bin/bash", [script, "--json"], { timeoutMs: MACHINE_HEALTH_TIMEOUT_MS }), ctx.withoutProcesses === true ? Promise.resolve({ table: [] as PsRow[], note: null }) : readProcessTable(deps)]);
  if (run.stdout.trim() === "") return { ok: false, reason: `Loomwright's machine-health.sh gave no answer${run.message === "" ? "" : `: ${run.message.slice(0, 200)}`}.` };
  return parseLoomwrightMachine(run.stdout, table.table, ctx, deps.now().getTime(), Math.round(deps.os.totalmem() / 1048576));
}
