// The processes in groups (D227, part 2): what each group is, what started it, and its CPU and memory together, so a
// crowd of small processes reads as one line instead of being left out of the heaviest few. Built from the kernel's own
// `ps` table, never from Loomwright's slower script, and read only when asked (`GET /health/groups`): the Dock's and the
// machine watch's timers never pay for it. Nothing here signals.
//
// "Who started it" is proven or unknown, never guessed. The proof is the parent chain in one `ps` table, ending at:
//   - a live Studio session's process group (the kernel started that group itself), or this kernel's own pid;
//   - a Claude Code session: the nearest ancestor whose program is `claude`;
//   - an app: the chain's top is an app's own program, or the file being run is inside an app that is open.
// A process whose parent has ended belongs to launchd (pid 1), or in Linux to one of the system's own starters (`isStarter`). When its process group's leader is gone too, what started
// it has provably `ended`. Otherwise launchd may have started it itself, so it is `unknown`.
//
// Privacy: no environment is ever read. Command lines are matched in memory; only a program's or a script's file name
// leaves this file (`programName`), never another argument, because arguments can hold secrets.
import { join } from "node:path";
import { type LiveStudioSession, type StudioSelf, commandHash, ownerOfCwd, studioPartOf } from "./attribute.js";
import { parseLstart, parseTopMem } from "./parse.js";
import type { PsRow } from "./parse.js";
import { readCwds, readProcessTable } from "./sample.js";
import type { HealthContext, HealthDeps } from "./sample.js";
import { STUCK_AFTER_DEFAULT_MIN } from "./stuck.js";
import type { BusyFor, BusyWatch } from "./stuck.js";
import { stopOffers } from "./stuck-stop.js";
import type { CloserLook } from "./stuck-stop.js";
import type { KillOffer } from "./types.js";
import { workHome, workStarter } from "../sessions/work-user.js";

export type GroupStarter =
  | { readonly kind: "studio_session"; readonly session_id: number; readonly agent: string | null }
  /** `title` is null when Claude Code's own session file didn't give one: then the page shows the folder. */
  | { readonly kind: "claude_session"; readonly pid: number; readonly title: string | null; readonly folder: string | null; readonly lane: { readonly run_id: string; readonly lane: string } | null }
  | { readonly kind: "studio" }
  | { readonly kind: "app"; readonly name: string }
  /** What started it has provably ended, so who it was can't be known. */
  | { readonly kind: "ended" }
  | { readonly kind: "unknown" };

export interface GroupMember {
  readonly pid: number;
  /** ISO-8601: with the pid, which process this is. */
  readonly started_at: string;
  readonly name: string;
  readonly cpu_pct: number;
  readonly memory_mb: number;
}

export interface ProcessGroup {
  /** The same group keeps its key from one reading to the next. */
  readonly key: string;
  /** `tests`: runs of a known test tool. `session` and `app`: the session or app itself with its helpers. `program`: anything else, by its program. */
  readonly kind: "tests" | "session" | "studio" | "app" | "program";
  /** The test tools, the app or the program. */
  readonly name: string;
  /** How many test runs (`kind: "tests"`), a run being a test tool with everything under it; else null. */
  readonly runs: number | null;
  readonly count: number;
  readonly cpu_pct: number;
  readonly memory_mb: number;
  /** Where `memory_mb` comes from: the system's own figure for each process, `resident` memory from `ps`, or some of each. */
  readonly memory_from: "system" | "resident" | "mixed";
  /** The age of its oldest process. */
  readonly age_s: number;
  readonly started_by: GroupStarter;
  /** The folders it works in, as far as they were looked up (`FOLDER_LOOKUPS_MAX`); empty when not known. */
  readonly folders: readonly string[];
  /** Its heaviest processes by CPU, at most `GROUP_MEMBERS_MAX`; `count` is all of them. */
  readonly processes: readonly GroupMember[];
}

/** A process that looks stuck: what started it has ended, and it kept at least half a core busy for the owner's minutes or longer. */
export interface StuckProcess {
  readonly pid: number;
  readonly started_at: string;
  readonly name: string;
  /** The test tool it belongs to, or null. */
  readonly test: string | null;
  /** The program that started it still runs, but what started that one has ended. */
  readonly under_another: boolean;
  /** How long it was busy without a break while the kernel watched, and the CPU time it used in that time. */
  readonly busy_s: number;
  readonly cpu_s: number;
  /** `busy_s` goes back to the process's own start. */
  readonly from_start: boolean;
  /** Null when not known. */
  readonly folder: string | null;
  /** The key of its group. */
  readonly group: string;
  /** With `pid` and `started_at`, which process a stop is for. */
  readonly cmd_hash: string;
  /** Whether the owner may be asked to stop it, or why not (`./stuck-stop.ts`). */
  readonly kill: KillOffer;
}

export interface StuckReading {
  /** The owner's minutes. */
  readonly after_min: number;
  /** False when this computer doesn't give what the measure needs: then an empty list says nothing. */
  readonly can_tell: boolean;
  /** How many look stuck; `processes` holds at most `STUCK_LISTED_MAX`, the longest busy first. */
  readonly count: number;
  readonly processes: readonly StuckProcess[];
}

export interface GroupsReading {
  readonly schema_version: 1;
  readonly at: string;
  /** Every group of tests, and the heaviest others by CPU and by memory (`GROUPS_TOP_N` each), heaviest CPU first. */
  readonly groups: readonly ProcessGroup[];
  /** Every process in no listed group. */
  readonly rest: { readonly count: number; readonly cpu_pct: number; readonly memory_mb: number };
  readonly stuck: StuckReading;
  /** Why there are no groups, or null. */
  readonly note: string | null;
}

export const GROUPS_TOP_N = 12;
export const GROUP_MEMBERS_MAX = 40;
export const FOLDER_LOOKUPS_MAX = 40;
export const STUCK_LISTED_MAX = 10;
const FOLDERS_SHOWN_MAX = 3;
/** `top` costs about 0.65 s of CPU, most of this reading's cost, so one answer serves this long. */
export const FOOTPRINT_INTERVAL_MS = 30_000;
const CHAIN_MAX = 64;

/** Text another program wrote (a session's title, a file name), safe to show as one short line. */
const clean = (text: string, max: number): string => text.replace(/[\s\p{C}]+/gu, " ").trim().slice(0, max);

/** An app's own bundle and whether this is its main program, when a command line starts with a path inside one. */
export function appOf(args: string): { readonly path: string; readonly name: string; readonly main: boolean } | null {
  const m = /^(\/(?:(?! [/-]).)*?\/([^/]+)\.app)\/Contents\/(MacOS\/)?/.exec(args);
  if (m === null || /^\/(usr|bin|sbin|opt)\//.test(args)) return null;
  return { path: m[1] as string, name: clean(m[2] as string, 60), main: m[3] !== undefined };
}

/**
 * Whether the program itself is Claude Code, strictly enough to name it as what started something: the desktop app's
 * binary, the versioned native CLI, a bare or unspaced path to `claude`, or node running one. A shell or an editor
 * whose arguments mention claude is not (`isHostSessionCommand` is loose on purpose, for refusing a kill).
 */
export function isClaudeProgram(args: string): boolean {
  if (/^\/(?:(?! [/-]).)*\/claude\.app\/Contents\/MacOS\/claude(?= |$)/.test(args)) return !/^\/(usr|bin|sbin|opt)\//.test(args);
  return /^(\S*\/)?claude(?= |$)/.test(args) || /^(\/(?:(?! [/-]).)*)\/claude\/versions\/[^/\s]+(?= |$)/.test(args) || /^(\S*\/)?node (\S*\/)?claude(?= |$)/.test(args);
}

const INTERPRETER = /^(node|deno|bun|python[\d.]*|ruby|perl|bash|zsh|sh|dash|osascript|java)$/i;
const SCRIPT = /\.(m?js|cjs|m?ts|cts|tsx|py|rb|pl|sh|zsh|jar|scpt)$/i;
const TOOLS: readonly (readonly [RegExp, string])[] = [
  [/^vitest$/i, "Vitest"],
  [/^jest$/i, "Jest"],
  [/^playwright$/i, "Playwright"],
  [/^(pytest|py\.test)$/i, "pytest"],
];
const toolNamed = (word: string): string | null => TOOLS.find(([re]) => re.test(word))?.[1] ?? null;
const base = (path: string): string => path.split("/").filter((p) => p !== "").pop() ?? path;

/** What follows an interpreter's own flags: its script and the rest, or null when it runs code given inline. */
function scriptPart(rest: string): string | null {
  let text = rest;
  for (;;) {
    const flag = /^(-\S*)\s*/.exec(text);
    if (flag === null) return text;
    if (/^(-[a-z]*[cepE]|--eval|--print)$/.test(flag[1] as string)) return null;
    text = text.slice(flag[0].length);
  }
}

/** The known test tool this process is, by its program or its script's own place in the tool's package; else null. */
export function testToolOf(args: string): string | null {
  // Vitest renames its processes: `node (vitest)`, `node (vitest 3)`.
  const titled = /^(?:\S*\/)?node \((vitest|jest)\b[^)]*\)/i.exec(args);
  if (titled !== null) return toolNamed(titled[1] as string);
  const [, first = "", rest = ""] = /^(\S+)\s*(.*)$/s.exec(args) ?? [];
  const program = base(first);
  const words = rest.split(/\s+/);
  const playwrightTest = (tool: string | null, after: string): string | null => (tool === "Playwright" && !/^\s*test(\s|$)/.test(after) ? null : tool);
  if (/^(npm|npx|pnpm|yarn|bunx)$/.test(program)) {
    const at = program === "npx" || program === "bunx" ? 0 : words[0] === "exec" || words[0] === "x" ? 1 : -1;
    return at < 0 ? null : playwrightTest(toolNamed(words[at] ?? ""), words.slice(at + 1).join(" "));
  }
  if (/^python[\d.]*$/i.test(program)) {
    const module = /^(?:-[A-Za-z]+ )*-m (\S+)/.exec(rest);
    if (module !== null) return toolNamed(module[1] as string);
  }
  if (!INTERPRETER.test(program)) return playwrightTest(toolNamed(program), rest);
  const script = scriptPart(rest);
  if (script === null) return null;
  // The script's path may hold spaces; it ends before the first ` -` or ` /`.
  const path = /^(?:(?! [/-]).)*/.exec(script)?.[0] ?? "";
  if (/\/node_modules\/playwright\/lib\/(common|worker)\/|\/node_modules\/playwright\/lib\/runner\//.test(path)) return "Playwright";
  const pkg = /(?:^|\/)node_modules\/(vitest|jest|jest-cli|jest-worker|playwright|@playwright\/test)\/\S*/.exec(path) ?? /(?:^|\/)(?:\.bin|bin)\/(vitest|jest|playwright|pytest|py\.test)(?= |$)/.exec(path);
  if (pkg === null) return null;
  const name = (pkg[1] as string).startsWith("jest") ? "jest" : (pkg[1] as string).replace("@playwright/test", "playwright");
  return playwrightTest(toolNamed(name), script.slice(pkg.index + pkg[0].length));
}

/** A process's short name: its app, its program's file name, or an interpreter with its script's. Never another argument. */
export function programName(args: string): string {
  const app = appOf(args);
  if (app !== null) return app.name;
  const [, first = args, rest = ""] = /^(\S+)\s*(.*)$/s.exec(args) ?? [];
  // A program under a folder whose name holds a space (`Application Support`) reads on to its next path part.
  const spaced = /^\/(?!(?:usr|bin|sbin|opt)\/)(?:(?! [/-]).)* [^/-][^/]*\/(?:(?! [/-]).)*?\/?([^/\s]+)(?= |$)/.exec(args);
  const program = clean(base(first.startsWith("/") && /\/(Application|Group|Mobile)$/.test(first) && spaced !== null ? (spaced[1] as string) : first), 60);
  if (!INTERPRETER.test(program)) return program === "" ? "unnamed" : program;
  const script = scriptPart(rest);
  const word = script === null ? undefined : (/^(?:(?! [/-]).)*?\.(?:m?js|cjs|m?ts|cts|tsx|py|rb|pl|sh|zsh|jar|scpt)(?= |$)/i.exec(script)?.[0] ?? undefined);
  const file = word === undefined ? undefined : base(word);
  return file !== undefined && SCRIPT.test(file) ? `${program} ${clean(file, 60)}` : program;
}

export interface Place {
  readonly starterKey: string;
  readonly starter: { readonly kind: GroupStarter["kind"]; readonly session?: LiveStudioSession; readonly row?: PsRow; readonly name?: string };
  /** The chain's top below the starter, which names a `program` group. */
  readonly root: PsRow;
  /** The topmost test tool on the chain, or null. */
  readonly test: { readonly row: PsRow; readonly tool: string } | null;
}

interface Draft {
  readonly key: string;
  readonly kind: ProcessGroup["kind"];
  readonly place: Place;
  readonly rows: PsRow[];
  readonly tests: Map<number, string>;
}

/**
 * The system's own first processes, which adopt a process whose parent has ended: pid 1, and in Linux also WSL2's `/init`
 * (one for each command Windows starts there) and a user's systemd. Seen in WSL2 on 2026-12-27: the adopter was an `/init`
 * with pid 308.
 */
export const isStarter = (r: PsRow): boolean => r.pid === 1 || /^(\/init|(\/usr)?\/lib\/systemd\/systemd)(?= |$)/.test(r.args);

/** Place every process under what started it. Pure. */
function placeAll(table: readonly PsRow[], sessions: readonly LiveStudioSession[], selfPid: number): Map<PsRow, Place> {
  const byPid = new Map(table.map((r) => [r.pid, r]));
  const byPgid = new Map(sessions.map((s) => [s.pgid, s]));
  const openApps = new Set<string>();
  const starters = new Set(table.filter(isStarter).map((r) => r.pid));
  /** Nothing but the system above it. */
  const atTop = (r: PsRow): boolean => r.ppid <= 1 || starters.has(r.ppid);
  // Group 0 is no group: Linux gives it to a process its first process started without one.
  const ended = (r: PsRow): boolean => r.ppid > 0 && atTop(r) && r.pgid > 0 && r.pgid !== r.pid && !byPid.has(r.pgid);
  for (const r of table) {
    if (!atTop(r) || ended(r)) continue;
    const app = appOf(r.args);
    if (app?.main === true) openApps.add(app.path);
  }

  const own = (r: PsRow): Omit<Place, "test"> | null => {
    const session = byPgid.get(r.pgid);
    if (session !== undefined) return { starterKey: `studio_session:${session.session_id}`, starter: { kind: "studio_session", session }, root: r };
    if (r.pid === selfPid) return { starterKey: "studio", starter: { kind: "studio" }, root: r };
    if (isClaudeProgram(r.args)) return { starterKey: `claude:${r.pid}:${r.startedAtMs}`, starter: { kind: "claude_session", row: r }, root: r };
    return null;
  };
  const top = (r: PsRow, chainBroken: boolean): Omit<Place, "test"> => {
    const app = chainBroken ? null : appOf(r.args);
    if (app !== null && openApps.has(app.path) && !(app.main && ended(r))) {
      return app.name === "Loomwright Studio" ? { starterKey: "studio", starter: { kind: "studio" }, root: r } : { starterKey: `app:${app.path}`, starter: { kind: "app", name: app.name }, root: r };
    }
    const kind = !chainBroken && ended(r) ? "ended" : "unknown";
    return { starterKey: kind, starter: { kind }, root: r };
  };

  const placed = new Map<PsRow, Place>();
  for (const start of table) {
    // Up to the first ancestor already placed or that ends the chain, then back down.
    const path: PsRow[] = [];
    let row = start;
    let above: Place | undefined;
    for (;;) {
      const known = placed.get(row);
      if (known !== undefined) {
        above = known;
        break;
      }
      path.push(row);
      const parent = atTop(row) ? undefined : byPid.get(row.ppid);
      // A "parent" that started after its child is another process under a reused pid; a missing one ended mid-read.
      const real = parent !== undefined && parent !== row && parent.startedAtMs <= row.startedAtMs + 1000 && path.length < CHAIN_MAX && !path.includes(parent);
      const mine = own(row);
      // Every member of a Studio session's process group is that session's, so read on to the group's top: a test run
      // on the way up is then still seen.
      const sameSession = mine?.starter.session !== undefined && real && parent.pgid === row.pgid;
      if (!real || (mine !== null && !sameSession)) {
        const tool = testToolOf(row.args);
        above = { ...(mine ?? top(row, !atTop(row))), test: tool === null ? null : { row, tool } };
        placed.set(row, above);
        path.pop();
        break;
      }
      row = parent;
    }
    for (const r of path.reverse()) {
      let test: Place["test"] = above.test;
      if (test === null) {
        const tool = testToolOf(r.args);
        if (tool !== null) test = { row: r, tool };
      }
      above = { starterKey: above.starterKey, starter: above.starter, root: above.root, test };
      placed.set(r, above);
    }
  }
  return placed;
}

const KIND_OF: Readonly<Record<GroupStarter["kind"], ProcessGroup["kind"]>> = { studio_session: "session", claude_session: "session", studio: "studio", app: "app", ended: "program", unknown: "program" };

export interface GroupInput {
  readonly table: readonly PsRow[];
  readonly sessions: readonly LiveStudioSession[];
  readonly selfPid: number;
  /** The system's own memory figure per pid in MB, and when it was read: a process that may be younger (`ps` gives whole seconds) keeps its resident figure. */
  readonly footprints: { readonly atMs: number; readonly mb: ReadonlyMap<number, number> } | null;
  readonly nowMs: number;
  /** Studio itself: never called stuck. */
  readonly studio?: StudioSelf;
  /** The owner's minutes and the busy watch; absent, nothing can be said. */
  readonly stuck?: { readonly after_min: number; readonly can_tell: boolean; readonly busyFor: (row: PsRow) => BusyFor | null };
}

/** A process of the table that looks stuck. */
export interface StuckRow {
  readonly row: PsRow;
  readonly place: Place;
  readonly busy: BusyFor;
}

/** D227's three conditions for one placed process. */
function looksStuck(input: Pick<GroupInput, "stuck" | "studio" | "nowMs">, row: PsRow, place: Place): BusyFor | null {
  if (input.stuck === undefined || place.starter.kind !== "ended" || studioPartOf(row.pid, row.args, input.studio) !== null) return null;
  const busy = input.stuck.busyFor(row);
  const needS = input.stuck.after_min * 60;
  return busy !== null && busy.busy_s >= needS && input.nowMs - row.startedAtMs >= needS * 1000 ? busy : null;
}

/** Process `pid` of the table if it looks stuck, by the same rule as the page. Pure. */
export function stuckRowOf(input: Omit<GroupInput, "footprints">, pid: number): StuckRow | undefined {
  for (const [row, place] of placeAll(input.table, input.sessions, input.selfPid)) {
    if (row.pid !== pid) continue;
    const busy = looksStuck(input, row, place);
    return busy === null ? undefined : { row, place, busy };
  }
  return undefined;
}

/** What the page and the card say of it. */
export const stuckFacts = ({ row, place, busy }: StuckRow): Pick<StuckProcess, "name" | "test" | "under_another" | keyof BusyFor> => ({ name: programName(row.args), test: place.test?.tool ?? null, under_another: place.root !== row, ...busy });

export interface GroupPlan {
  /** The listed processes that look stuck. */
  readonly stuck: readonly PsRow[];
  /** The pids whose folders the listed groups need, at most `FOLDER_LOOKUPS_MAX`. */
  readonly lookups: readonly number[];
  readonly finish: (cwds: ReadonlyMap<number, string>, titleOf: (pid: number, startedAtMs: number) => string | null, checkouts: readonly string[], looks?: ReadonlyMap<number, CloserLook>) => Pick<GroupsReading, "groups" | "rest" | "stuck">;
}

const tenth = (n: number): number => Math.round(n * 10) / 10;

/** Group the table and choose what is listed; `finish` adds what needs a lookup (folders, titles). Pure. */
export function planGroups(input: GroupInput): GroupPlan {
  const { footprints } = input;
  const drafts = new Map<string, Draft>();
  const stuck: (StuckRow & { readonly group: string })[] = [];
  for (const [row, place] of placeAll(input.table, input.sessions, input.selfPid)) {
    const known = place.starter.kind !== "ended" && place.starter.kind !== "unknown";
    const kind = place.test !== null ? "tests" : KIND_OF[place.starter.kind];
    const key = place.test !== null ? `tests:${place.starterKey}` : known ? place.starterKey : `${place.starterKey}:${programName(place.root.args)}`;
    let draft = drafts.get(key);
    if (draft === undefined) drafts.set(key, (draft = { key, kind, place, rows: [], tests: new Map() }));
    draft.rows.push(row);
    if (place.test !== null) draft.tests.set(place.test.row.pid, place.test.tool);
    const busy = looksStuck(input, row, place);
    if (busy !== null) stuck.push({ row, place, busy, group: key });
  }
  const system = (r: PsRow): number | undefined => (footprints !== null && r.startedAtMs + 1000 <= footprints.atMs ? footprints.mb.get(r.pid) : undefined);
  const memory = (r: PsRow): number => system(r) ?? r.rss_kb / 1024;
  const sum = (rows: readonly PsRow[], of: (r: PsRow) => number): number => rows.reduce((n, r) => n + of(r), 0);

  const all = [...drafts.values()].map((d) => ({ ...d, cpu: sum(d.rows, (r) => r.cpu_pct), mem: sum(d.rows, memory) }));
  const byCpu = [...all].sort((a, b) => b.cpu - a.cpu || b.mem - a.mem);
  const byMem = [...all].sort((a, b) => b.mem - a.mem);
  const chosen = new Set([...all.filter((g) => g.kind === "tests" || stuck.some((s) => s.group === g.key)), ...byCpu.slice(0, GROUPS_TOP_N), ...byMem.slice(0, GROUPS_TOP_N)]);
  const listed = byCpu.filter((g) => chosen.has(g));
  const rest = all.filter((g) => !chosen.has(g));

  // One folder for each group first (its first test run, its session, or its top), then the other test runs.
  const lead = (g: Draft): number => (g.kind === "tests" ? ([...g.tests.keys()][0] as number) : (g.place.starter.row ?? g.place.root).pid);
  const needs = listed.filter((g) => g.kind !== "app" && g.kind !== "studio");
  const sessionsOf = needs.flatMap((g) => (g.place.starter.row === undefined ? [] : [g.place.starter.row.pid]));
  stuck.sort((a, b) => b.busy.busy_s - a.busy.busy_s);
  const stuckListed = stuck.slice(0, STUCK_LISTED_MAX);
  const lookups = [...new Set([...stuckListed.map((s) => s.row.pid), ...needs.map(lead), ...sessionsOf, ...needs.flatMap((g) => [...g.tests.keys()])])].slice(0, FOLDER_LOOKUPS_MAX);

  return {
    stuck: stuckListed.map((s) => s.row),
    lookups,
    finish: (cwds, titleOf, checkouts, looks) => ({
      groups: listed.map((g): ProcessGroup => {
        const { starter } = g.place;
        const measured = g.rows.filter((r) => system(r) !== undefined).length;
        const roots = g.kind === "tests" ? [...g.tests.keys()] : g.kind === "app" || g.kind === "studio" ? [] : [lead(g)];
        let started_by: GroupStarter;
        if (starter.session !== undefined) started_by = { kind: "studio_session", session_id: starter.session.session_id, agent: starter.session.agent };
        else if (starter.row !== undefined) {
          const folder = cwds.get(starter.row.pid) ?? null;
          const at = folder === null ? undefined : ownerOfCwd(folder, checkouts);
          started_by = { kind: "claude_session", pid: starter.row.pid, title: titleOf(starter.row.pid, starter.row.startedAtMs), folder, lane: at?.kind === "lane" ? { run_id: at.run_id, lane: at.lane } : null };
        } else if (starter.kind === "app") started_by = { kind: "app", name: starter.name ?? "" };
        else started_by = { kind: starter.kind as "studio" | "ended" | "unknown" };
        const name = g.kind === "tests" ? [...new Set(g.tests.values())].sort().join(", ") : g.kind === "session" ? "Claude Code" : g.kind === "studio" ? "Loomwright Studio" : g.kind === "app" ? (starter.name ?? "") : programName(g.place.root.args);
        return {
          key: g.key,
          kind: g.kind,
          name,
          runs: g.kind === "tests" ? g.tests.size : null,
          count: g.rows.length,
          cpu_pct: tenth(g.cpu),
          memory_mb: Math.round(g.mem),
          memory_from: measured === g.rows.length ? "system" : measured === 0 ? "resident" : "mixed",
          age_s: Math.max(0, Math.round((input.nowMs - g.rows.reduce((t, r) => Math.min(t, r.startedAtMs), Infinity)) / 1000)),
          started_by,
          folders: [...new Set(roots.flatMap((pid) => cwds.get(pid) ?? []))].slice(0, FOLDERS_SHOWN_MAX),
          processes: [...g.rows]
            .sort((a, b) => b.cpu_pct - a.cpu_pct || memory(b) - memory(a))
            .slice(0, GROUP_MEMBERS_MAX)
            .map((r) => ({ pid: r.pid, started_at: new Date(r.startedAtMs).toISOString(), name: programName(r.args), cpu_pct: r.cpu_pct, memory_mb: Math.round(memory(r)) })),
        };
      }),
      rest: { count: rest.reduce((n, g) => n + g.rows.length, 0), cpu_pct: tenth(rest.reduce((n, g) => n + g.cpu, 0)), memory_mb: Math.round(rest.reduce((n, g) => n + g.mem, 0)) },
      stuck: {
        after_min: input.stuck?.after_min ?? STUCK_AFTER_DEFAULT_MIN,
        can_tell: input.stuck?.can_tell ?? false,
        count: stuck.length,
        processes: stuckListed.map(({ group, ...s }) => ({
          pid: s.row.pid,
          started_at: new Date(s.row.startedAtMs).toISOString(),
          ...stuckFacts(s),
          folder: cwds.get(s.row.pid) ?? null,
          group,
          cmd_hash: commandHash(s.row.args),
          kill: looks?.get(s.row.pid)?.kill ?? { offered: false, why: "Studio didn't look closer at it." },
        })),
      },
    }),
  };
}

/**
 * A Claude Code session's title, from the file Claude Code keeps for it (`~/.claude/sessions/<pid>.json`), or null. The
 * file is not a documented part of Claude Code, and a pid is reused, so the title counts only when the file names the
 * same pid and the same start time as `ps`. Only that one file is opened: the folder's other files are never read.
 */
export function sessionTitle(deps: Pick<HealthDeps, "readText" | "os">, pid: number, startedAtMs: number): string | null {
  try {
    const j: unknown = JSON.parse(deps.readText(join(workStarter() === undefined ? deps.os.homedir : workHome(), ".claude", "sessions", `${pid}.json`)) ?? "null");
    if (typeof j !== "object" || j === null) return null;
    const { pid: whose, procStart, name } = j as { pid?: unknown; procStart?: unknown; name?: unknown };
    if (whose !== pid || typeof procStart !== "string" || parseLstart(procStart) !== startedAtMs || typeof name !== "string") return null;
    return clean(name, 100) || null;
  } catch {
    return null;
  }
}

/** Reads the groups, keeping the system's per-process memory figures for `FOOTPRINT_INTERVAL_MS`. One read at a time (the caller's `SingleFlight`). */
export class GroupReader {
  readonly #deps: HealthDeps;
  readonly #busy: BusyWatch | undefined;
  #footprints: GroupInput["footprints"] = null;
  #triedMs = -Infinity;

  /** `busy`: the watch that says how long a process has been busy; without one nothing is called stuck. */
  constructor(deps: HealthDeps, busy?: BusyWatch) {
    this.#deps = deps;
    this.#busy = busy;
  }

  async #memory(): Promise<GroupInput["footprints"]> {
    const deps = this.#deps;
    const atMs = deps.now().getTime();
    if (deps.os.platform !== "darwin") return null;
    if (atMs - this.#triedMs < FOOTPRINT_INTERVAL_MS && atMs >= this.#triedMs) return this.#footprints;
    this.#triedMs = atMs;
    const top = await deps.exec("/usr/bin/top", ["-l", "1", "-F", "-R", "-stats", "pid,mem"]);
    const mb = parseTopMem(top.stdout);
    // The time it was asked, not answered: a process that started in between may be another one under the same pid.
    this.#footprints = top.ok && mb.size > 0 ? { atMs, mb } : null;
    return this.#footprints;
  }

  #stuck(after_min: number): GroupInput["stuck"] {
    const busy = this.#busy;
    const nowMs = this.#deps.now().getTime();
    return busy === undefined ? undefined : { after_min, can_tell: busy.canTell, busyFor: (row) => busy.busyFor(row, nowMs) };
  }

  /** Never throws. `stuckAfterMin`: the owner's minutes. */
  async read(ctx: HealthContext, stuckAfterMin: number = STUCK_AFTER_DEFAULT_MIN): Promise<GroupsReading> {
    const deps = this.#deps;
    const footprints = await this.#memory();
    const now = deps.now();
    const { table, note } = await readProcessTable(deps, this.#busy);
    const at = now.toISOString();
    if (table.length === 0) return { schema_version: 1, at, groups: [], rest: { count: 0, cpu_pct: 0, memory_mb: 0 }, stuck: { after_min: stuckAfterMin, can_tell: false, count: 0, processes: [] }, note };
    // This read's own `ps` is not something using the Mac.
    const rows = table.filter((r) => !(r.ppid === deps.selfPid && /^\/bin\/ps(\s|$)/.test(r.args)));
    const plan = planGroups({ table: rows, sessions: ctx.sessions, selfPid: deps.selfPid, footprints, nowMs: now.getTime(), studio: ctx.studio, stuck: this.#stuck(stuckAfterMin) });
    // The closer look costs nothing while nothing looks stuck.
    const [cwds, looks] = await Promise.all([readCwds(deps, plan.lookups), stopOffers(deps, ctx, rows, plan.stuck)]);
    return { schema_version: 1, at, ...plan.finish(cwds, (pid, startedAtMs) => sessionTitle(deps, pid, startedAtMs), ctx.checkouts, looks), note: null };
  }
}
