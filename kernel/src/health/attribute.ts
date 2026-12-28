// Who owns a process, and whether the kill card may be offered for it (D70). Pure: it takes the process table, the
// working directories read for the top processes, the owner's saved checkouts and Studio's live sessions, and returns
// one `ProcessReading` per chosen pid. Nothing here signals.
//
// The rule (D70 "Kills", janitor's not-the-plugin's rule): a process whose working directory is in a saved checkout,
// one of its `.claude/worktrees/*`, or its lanes folder (`<checkout>-lanes/<run>/<lane>`), with NO live host session
// on its parent chain, is a leftover the owner may kill by card. Every other process, including the owner's own apps
// and anything a live session still owns, is report-only. A Studio session is stopped through its session; a lane
// through Loomwright's `lane-remove --stop`.
import { createHash } from "node:crypto";
import { sep } from "node:path";
import { computer } from "../host/current.js";
import type { PsRow } from "./parse.js";
import type { KillOffer, ProcessOwner, ProcessReading } from "./types.js";

/** A Studio session the kernel started and still runs: its process group. */
export interface LiveStudioSession {
  readonly session_id: number;
  readonly agent: string | null;
  readonly pgid: number;
}

export interface AttributionInput {
  /** The whole table: parent chains are walked through it. */
  readonly table: readonly PsRow[];
  /** The pids to read, in the order they are answered. */
  readonly pids: readonly number[];
  readonly cwds: ReadonlyMap<number, string>;
  /** The owner's saved checkouts, absolute. */
  readonly checkouts: readonly string[];
  readonly sessions: readonly LiveStudioSession[];
  readonly nowMs: number;
  /** How the kernel knows Studio's own processes; absent, only the app bundle's path is recognised. */
  readonly studio?: StudioSelf;
}

/** What the kernel knows about Studio itself: its own pid, and the data dir whose `app/<version>/dist/daemon.js` it runs from. */
export interface StudioSelf {
  readonly selfPid: number;
  readonly dataDir: string;
}

/** The app's bundle name (`productName` in app/package.json), and its Electron helpers inside it. */
const STUDIO_APP = /\/Loomwright Studio\.app\/Contents\/(MacOS\/Loomwright Studio(\s|$)|Frameworks\/Loomwright Studio Helper[^/]*\.app\/Contents\/MacOS\/)/;

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether a process is Studio itself (live case 2026-12-17: its kernel and app helpers read "Not Studio's or
 * Loomwright's"). The kernel: the reading kernel's own pid, or a node running `<dataDir>/app/<version>/dist/daemon.js`
 * (the launchd copy). The app: a program inside `Loomwright Studio.app`. A dev kernel built in a checkout is not it.
 */
/** Why Studio's own process is never offered a kill. */
export function studioKillWhy(part: "kernel" | "app"): string {
  return part === "kernel" ? "Studio's own kernel: never killed from here. Quit Studio from its menu to stop it." : "Part of the Studio app: never killed from here. Quit Studio to stop it.";
}

export function studioPartOf(pid: number, args: string, studio: StudioSelf | undefined): "kernel" | "app" | null {
  if (studio !== undefined) {
    if (pid === studio.selfPid) return "kernel";
    const root = studio.dataDir.replace(/\/+$/, "");
    if (new RegExp(`(^|\\s)${escapeRe(root)}/app/[^/\\s]+/dist/daemon\\.js(\\s|$)`).test(args)) return "kernel";
  }
  return STUDIO_APP.test(args) ? "app" : null;
}

/** The longest command kept. */
export const COMMAND_MAX = 200;

/** How many parents are walked before the chain is read as ended (a cycle in a racing table can't loop). */
const CHAIN_MAX = 64;

export function commandHash(args: string): string {
  return createHash("sha256").update(args).digest("hex").slice(0, 16);
}

/**
 * Whether a command line is a Claude Code session: a path segment `claude` ending a word (`…/MacOS/claude --…`,
 * `node /usr/local/bin/claude`, a bare `claude -p`), or the native CLI's versioned binary (`…/claude/versions/<v>`).
 * `args` can't be split on spaces (the desktop app's binary lives under `Application Support`), so this matches
 * anywhere in the line. A false match only makes a process report-only, the safe side.
 */
export function isHostSessionCommand(args: string): boolean {
  return /(^|\/)claude(\s|$)/.test(args) || /\/claude\/versions\/[^/\s]+(\s|$)/.test(args);
}

/**
 * The stricter test for labelling a process itself a Claude Code session: its program (the line's start, a path that
 * may hold spaces, up to the first ` -` flag or the end) is `claude`, or `node …/claude`. A shell whose script merely
 * mentions claude is not one.
 */
export function isHostSessionProgram(args: string): boolean {
  const program = /^(.*?)(?=\s+-|$)/.exec(args)?.[1] ?? args;
  return /(^|\/)claude$/.test(program) || /\/claude\/versions\/[^/\s]+$/.test(program) || /^\S*\/?node\s+\S*\/claude(\s|$)/.test(args);
}

function under(path: string, root: string): boolean {
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
}

/** The owner a working directory gives: a lane, a checkout or one of its worktrees, or none. */
export function ownerOfCwd(cwd: string, checkouts: readonly string[]): ProcessOwner | undefined {
  // The longest checkout first, so a checkout nested in another is matched as itself.
  for (const checkout of [...checkouts].sort((a, b) => b.length - a.length)) {
    const lanes = `${checkout}-lanes`;
    if (under(cwd, lanes)) {
      const [run, lane] = cwd.slice(lanes.length + 1).split(sep);
      if (run !== undefined && run !== "" && lane !== undefined && lane !== "") return { kind: "lane", checkout, run_id: run, lane };
      return { kind: "checkout", checkout, worktree: null };
    }
    if (!under(cwd, checkout)) continue;
    const worktrees = `${checkout}${sep}.claude${sep}worktrees`;
    if (under(cwd, worktrees)) {
      const name = cwd.slice(worktrees.length + 1).split(sep)[0];
      return { kind: "checkout", checkout, worktree: name === undefined || name === "" ? null : `${worktrees}${sep}${name}` };
    }
    return { kind: "checkout", checkout, worktree: null };
  }
  return undefined;
}

/** Why a process that is neither Studio's nor Loomwright's has no kill. Windows' Task Manager doesn't list Linux's. */
export const NOT_OURS = (): string => `Not Studio's or Loomwright's: report only. Close it in its own app${computer() === "mac" ? " or in Activity Monitor" : ""}.`;

function killOffer(owner: ProcessOwner, sessionOnChain: boolean): KillOffer {
  switch (owner.kind) {
    case "studio_session":
      return { offered: false, why: `Studio session ${owner.session_id}'s process: stop it from that session.` };
    case "host_session":
      return { offered: false, why: "A Claude Code session: report only. Close it in its own window." };
    case "studio":
      return { offered: false, why: studioKillWhy(owner.part) };
    case "loomwright":
      return { offered: false, why: "Loomwright's: stop it through Loomwright (Cleanup in the project's Settings, or lane-remove --stop for a lane)." };
    case "other":
      return { offered: false, why: NOT_OURS() };
    case "lane":
      return sessionOnChain
        ? { offered: false, why: `Lane ${owner.lane}'s live session owns it: Loomwright stops a lane (lane-remove --stop).` }
        : { offered: true, why: `No live session on its parent chain: a leftover in lane ${owner.lane} of ${owner.run_id}.` };
    case "checkout":
      return sessionOnChain
        ? { offered: false, why: "A live session on its parent chain still owns it: report only." }
        : { offered: true, why: `No live session on its parent chain: a leftover in ${owner.worktree ?? owner.checkout}.` };
  }
}

export function attributeProcesses(input: AttributionInput): ProcessReading[] {
  const byPid = new Map<number, PsRow>();
  for (const row of input.table) byPid.set(row.pid, row);
  const sessionByPgid = new Map<number, LiveStudioSession>();
  for (const s of input.sessions) sessionByPgid.set(s.pgid, s);

  const chain = (row: PsRow): { readonly session: LiveStudioSession | undefined; readonly host: boolean } => {
    let current: PsRow | undefined = row;
    for (let i = 0; i < CHAIN_MAX && current !== undefined; i += 1) {
      const studio = sessionByPgid.get(current.pgid);
      if (studio !== undefined) return { session: studio, host: true };
      if (isHostSessionCommand(current.args)) return { session: undefined, host: true };
      if (current.ppid <= 1 || current.ppid === current.pid) break;
      current = byPid.get(current.ppid);
    }
    return { session: undefined, host: false };
  };

  const out: ProcessReading[] = [];
  for (const pid of input.pids) {
    const row = byPid.get(pid);
    if (row === undefined) continue;
    const cwd = input.cwds.get(pid) ?? null;
    const { session, host } = chain(row);
    let owner: ProcessOwner;
    const part = studioPartOf(row.pid, row.args, input.studio);
    if (part !== null) owner = { kind: "studio", part };
    else if (session !== undefined) owner = { kind: "studio_session", session_id: session.session_id, agent: session.agent };
    else owner = (cwd === null ? undefined : ownerOfCwd(cwd, input.checkouts)) ?? (isHostSessionProgram(row.args) ? { kind: "host_session" } : { kind: "other" });
    out.push({
      pid: row.pid,
      ppid: row.ppid,
      started_at: new Date(row.startedAtMs).toISOString(),
      age_s: Math.max(0, Math.round((input.nowMs - row.startedAtMs) / 1000)),
      cpu_pct: row.cpu_pct,
      rss_mb: Math.round(row.rss_kb / 1024),
      command: row.args.slice(0, COMMAND_MAX),
      cmd_hash: commandHash(row.args),
      cwd,
      owner,
      session_on_chain: host,
      kill: killOffer(owner, host),
    });
  }
  return out;
}

/** The top `n` by CPU and the top `n` by RSS, merged, heaviest CPU first. The kernel's own `ps` is left out. */
export function topPids(table: readonly PsRow[], n: number, exclude: ReadonlySet<number> = new Set()): number[] {
  const rows = table.filter((r) => !exclude.has(r.pid));
  const byCpu = [...rows].sort((a, b) => b.cpu_pct - a.cpu_pct || b.rss_kb - a.rss_kb).slice(0, n);
  const byRss = [...rows].sort((a, b) => b.rss_kb - a.rss_kb).slice(0, n);
  const chosen = new Map<number, PsRow>();
  for (const r of [...byCpu, ...byRss]) chosen.set(r.pid, r);
  return [...chosen.values()].sort((a, b) => b.cpu_pct - a.cpu_pct || b.rss_kb - a.rss_kb).map((r) => r.pid);
}
