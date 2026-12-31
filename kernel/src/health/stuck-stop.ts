// Whether the owner may be offered to stop a process that looks stuck (D227 part 5, D318). `./groups.ts` says that it looks
// stuck. This file looks closer at that one process and at everything above and below it, and gives the first reason not
// to offer it. Whatever can't be read is a reason too: when in doubt there is no button. Nothing here signals.
//
// It is asked three times: for the page, when the owner asks for the card, and after their yes (`./kill.ts`).
import { join, sep } from "node:path";
import { workHome } from "../sessions/work-user.js";
import { commandHash, isHostSessionCommand, studioPartOf } from "./attribute.js";
import { isStarter } from "./groups.js";
import { parseLstart } from "./parse.js";
import type { PsRow } from "./parse.js";
import { lsofPath } from "./sample.js";
import type { HealthContext, HealthDeps } from "./sample.js";
import type { KillOffer } from "./types.js";

/** More programs than this above and below it, and Studio doesn't look through them all. */
export const FAMILY_MAX = 40;
/** `lstart` has whole seconds, and Linux works it out again at each read. */
const START_SLACK_MS = 1_000;

export const sameStart = (aMs: number, bMs: number): boolean => Math.abs(aMs - bMs) <= START_SLACK_MS;

/** What `ps` says of one process beyond the table. */
export interface PsCloser {
  readonly uid: number;
  readonly ruid: number;
  /** A terminal holds it. */
  readonly tty: boolean;
  readonly startedAtMs: number;
  readonly cmd_hash: string;
}

const CLOSER = /^\s*(\d+)\s+(-?\d+)\s+(-?\d+)\s+(\S+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.*)$/;

export function parsePsCloser(text: string): Map<number, PsCloser> {
  const out = new Map<number, PsCloser>();
  for (const line of text.split("\n")) {
    const m = CLOSER.exec(line);
    const startedAtMs = m === null ? undefined : parseLstart(m[5] as string);
    if (m === null || startedAtMs === undefined) continue;
    out.set(Number(m[1]), { uid: Number(m[2]), ruid: Number(m[3]), tty: !/^\?+$|^-$/.test(m[4] as string), startedAtMs, cmd_hash: commandHash((m[6] as string).trimEnd()) });
  }
  return out;
}

export async function psCloser(deps: HealthDeps, pids: readonly number[]): Promise<Map<number, PsCloser>> {
  if (pids.length === 0) return new Map();
  return parsePsCloser((await deps.exec("/bin/ps", ["-o", "pid=,uid=,ruid=,tty=,lstart=,args=", "-p", pids.join(",")])).stdout);
}

/** What `lsof` says of one process. */
export interface Place {
  readonly cwd?: string;
  /** The file it runs from: its first `txt`. */
  readonly program?: string;
  /** Other programs can connect to it: a port it listens on, or a socket with a name. */
  readonly serves?: true;
}

/** `lsof -Fftn` or `-FftnT`: the folder, the program's own file, and whether it takes connections. */
export function parseLsofPlaces(text: string): Map<number, Place> {
  const out = new Map<number, Place>();
  let at: { cwd?: string; program?: string; serves?: true } | undefined;
  let fd = "";
  let type = "";
  for (const line of text.split("\n")) {
    const value = line.slice(1);
    if (line.startsWith("p")) out.set(Number(value), (at = {}));
    else if (line.startsWith("f")) [fd, type] = [value, ""];
    else if (line.startsWith("t")) type = value;
    else if (at !== undefined && (line === "TST=LISTEN" || (type === "unix" && line.startsWith("n") && /^[/@]/.test(value)))) at.serves = true;
    // Linux writes `/proc/6/cwd (readlink: Permission denied)` for one it may not read.
    else if (line.startsWith("n") && at !== undefined && value.startsWith("/") && !/^\/proc\/\d+\/\S+ \(/.test(value)) {
      if (fd === "cwd") at.cwd ??= value;
      else if (fd === "txt") at.program ??= value;
    }
  }
  return out;
}

/** The pids macOS lists as apps: `lsappinfo list`. Undefined when it lists none, which is no answer. */
export function parseAppPids(text: string): ReadonlySet<number> | undefined {
  const pids = new Set([...text.matchAll(/^\s*pid = (\d+)\b/gm)].map((m) => Number(m[1])));
  return pids.size === 0 ? undefined : pids;
}

const UNSURE = "Studio can't see enough of it to be sure what it is.";
const no = (why: string): KillOffer => ({ offered: false, why });
export const STOPPABLE: KillOffer = Object.freeze({ offered: true, why: "It looks stuck, and Studio found nothing that speaks against stopping it." });

const SYSTEM = /^\/(System|sbin|usr\/(libexec|sbin|lib\/systemd)|lib\/systemd|init$|Library(?!\/Frameworks\/))(\/|$)/;
const TERMINAL = /(^|\/)(tmux|screen|zellij|mosh-server|sshd|login|dtach|abduco|ttyd|ssh-agent|gpg-agent)(?=[\s:]|$)/i;
/** Programs that others rely on, also while nobody is connected; and debuggers, which hold another program. */
const SERVICE = /^(postgres|mysqld|mariadbd|mongod|redis-server|valkey-server|memcached|dockerd|containerd|com\.docker\S*|colima|limactl|qemu-\S+|ollama|bazel\S*|gdb|gdbserver|lldb|lldb-server|debugserver)$/i;
const AGENT = /^(codex|gemini|aider|opencode|cursor-agent|copilot|goose|amp)$/i;
const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1).replace(/:$/, "");
/** Part of an app. Python on macOS runs from a `Python.app` of its own, which is none; whether it shows a window, the app list says. */
const inApp = (path: string): boolean => /\.(app|appex|xpc)\//.test(path.replace(/\/Python\.framework\/Versions\/[^/]+\/Resources\/Python\.app\/Contents\//, "/"));
const ofPlugin = (args: string): boolean => /\/\.claude\/plugins\//.test(args) || /\/loomwright\/(\S*\/)?scripts\//.test(args);

const inside = (inner: string, outer: string): boolean => inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : outer + sep);

/**
 * Whether what runs in `folder` may be the work of a Claude session open in `session`: anywhere below it, its worktrees and
 * Loomwright's lanes beside it included, for that is where a session's agents work. And a session open further down in the
 * same project, but not one in a worktree of it, which is a place of its own. A home folder holds everybody's.
 */
export function mayBeSessions(folder: string, session: string, homes: readonly string[]): boolean {
  if (inside(folder, session) || folder.startsWith(`${session}-lanes${sep}`)) return true;
  if (!inside(session, folder) || homes.some((home) => inside(home, folder))) return false;
  return !session.slice(folder.length).includes(`${sep}.claude${sep}worktrees${sep}`);
}

/** Everything above `row` up to the system's own starter, everything below it, and what was started together with it, without `row`. */
export function familyOf(table: readonly PsRow[], row: PsRow): PsRow[] {
  const byPid = new Map(table.map((r) => [r.pid, r]));
  const family = new Set<PsRow>([row]);
  for (let up = byPid.get(row.ppid); up !== undefined && !isStarter(up) && !family.has(up); up = byPid.get(up.ppid)) family.add(up);
  const below = new Map<number, PsRow[]>();
  for (const r of table) below.set(r.ppid, [...(below.get(r.ppid) ?? []), r]);
  const queue = [row];
  for (let r = queue.pop(); r !== undefined; r = queue.pop()) {
    for (const child of below.get(r.pid) ?? []) {
      if (family.has(child)) continue;
      family.add(child);
      queue.push(child);
    }
  }
  for (const r of table) if (r.pgid === row.pgid && !isStarter(r)) family.add(r);
  family.delete(row);
  return [...family];
}

/** One stuck process, looked at closer. */
export interface CloserLook {
  readonly kill: KillOffer;
  readonly folder: string | null;
  /** The name of the file it runs from. A process can call itself something else. */
  readonly file: string | null;
}

/** For each of `rows`, which look stuck in `table`: whether it may be stopped, or the first reason why not. Never throws. */
export async function stopOffers(deps: HealthDeps, ctx: HealthContext, table: readonly PsRow[], rows: readonly PsRow[]): Promise<Map<number, CloserLook>> {
  const out = new Map<number, CloserLook>();
  if (rows.length === 0) return out;
  const mac = deps.os.platform === "darwin";
  const uid = deps.ownUid?.();
  const families = new Map(rows.map((row) => [row, familyOf(table, row)]));
  const near = [...new Set([...families].flatMap(([row, family]) => (family.length > FAMILY_MAX ? [row] : [row, ...family])))].map((r) => r.pid);
  const groups = new Set(ctx.sessions.map((s) => s.pgid));
  const sessions = table.filter((r) => isHostSessionCommand(r.args) || groups.has(r.pid)).map((r) => r.pid);
  const lsof = lsofPath(deps.fileExists);
  const [closer, places, work, apps] = await Promise.all([
    psCloser(deps, near),
    deps.exec(lsof, ["-nP", "-FftnT", "-p", near.join(",")], { asSessions: true }).then((r) => parseLsofPlaces(r.stdout)),
    sessions.length === 0 ? new Map() : deps.exec(lsof, ["-a", "-d", "cwd", "-Ffn", "-p", sessions.join(",")], { asSessions: true }).then((r) => parseLsofPlaces(r.stdout)),
    mac ? deps.exec("/usr/bin/lsappinfo", ["list"]).then((r) => (r.ok ? parseAppPids(r.stdout) : undefined)) : new Set<number>(),
  ]);
  const homes = [deps.os.homedir, workHome()];
  const dataDir = ctx.studio?.dataDir;

  const why = (row: PsRow, family: readonly PsRow[]): string | undefined => {
    if (uid === undefined || uid === 0 || apps === undefined || ctx.studio === undefined || dataDir === undefined) return UNSURE;
    if (family.length > FAMILY_MAX) return "Too many programs belong to it for Studio to be sure about them all.";
    const all = [row, ...family];
    for (const r of all) {
      const is = closer.get(r.pid);
      if (is === undefined || !sameStart(is.startedAtMs, r.startedAtMs) || is.cmd_hash !== commandHash(r.args)) return "It changed while Studio looked at it.";
      if (is.uid !== uid || is.ruid !== uid) return "It belongs to the system or to another user.";
    }
    const files = all.map((r) => places.get(r.pid)?.program);
    if (all.some((r, i) => studioPartOf(r.pid, r.args, ctx.studio) !== null || groups.has(r.pgid) || /\/dist\/daemon\.js(\s|$)/.test(r.args) || r.args.includes(join(dataDir, sep)) || (files[i] ?? "").startsWith(join(dataDir, sep)))) return "It belongs to Studio.";
    if (all.some((r, i) => isHostSessionCommand(r.args) || isHostSessionCommand(files[i] ?? ""))) return "It belongs to a Claude session.";
    if (all.some((r) => ofPlugin(r.args))) return "It belongs to Loomwright or to another plugin of Claude's.";
    if (all.some((r, i) => closer.get(r.pid)?.tty === true || TERMINAL.test(r.args.split(/\s/, 1)[0] ?? "") || TERMINAL.test(files[i] ?? ""))) return "A terminal holds it, so you may be working in it.";
    if (all.some((r, i) => apps.has(r.pid) || inApp(r.args) || inApp(files[i] ?? ""))) return "It is part of an app, so you may be working in it.";
    const names = all.flatMap((r, i) => [nameOf(r.args.split(/\s/, 1)[0] ?? ""), nameOf(files[i] ?? "")]);
    if (names.some((n) => AGENT.test(n))) return "It belongs to another AI tool.";
    if (names.some((n) => SERVICE.test(n)) || all.some((r) => places.get(r.pid)?.serves === true)) return "Other programs can use it, so stopping it may stop more than this one.";
    const own = places.get(row.pid);
    if (own?.cwd === undefined || own.program === undefined || files.includes(undefined)) return UNSURE;
    if (SYSTEM.test(own.program)) return "It belongs to the system or to another user.";
    const folder = own.cwd;
    for (const pid of sessions) {
      const at = work.get(pid)?.cwd;
      if (at === undefined) return "Studio can't see where an open Claude session works, so it may be that session's.";
      if (mayBeSessions(folder, at, homes)) return "An open Claude session works in the same folder or above it, so it may be that session's.";
    }
    return undefined;
  };
  for (const [row, family] of families) {
    const reason = why(row, family);
    out.set(row.pid, { kill: reason === undefined ? STOPPABLE : no(reason), folder: places.get(row.pid)?.cwd ?? null, file: nameOf(places.get(row.pid)?.program ?? "") || null });
  }
  return out;
}
