// "What is using this Mac" (D227, part 3): which groups get a line and what each line says. Pure. What started a group
// is said as the kernel proved it; what it could not prove is said to be not known, never guessed.
import type { HealthGroup, HealthGroupMember, HealthGroupsResponse, HealthProcess } from "../../api/contract";
import { formatHomePath } from "../../shell/home-path";
import { lastPart } from "../../platform/paths";
import { platform } from "../../platform/platform";
import { WORDS } from "../../platform/words";
import { stuckAbout } from "./stuck-model";

/** On Windows the list is what runs in Studio's Linux: its processes are not in Windows' own Task Manager. */
export const inLinux = (): boolean => platform() === "windows";

/** The most lines, unless tests, leftovers and stuck processes alone need more: those always have one. */
export const LINES_MAX = 8;
/** The processes an opened line shows before "Show more". */
export const MEMBERS_SHOWN = 5;

/** The open page asks this often, and never while the window is hidden. */
export const GROUPS_POLL_MS = 10_000;
/** The kernel answers with its last reading while it takes a newer one: ask again this soon to show that one. */
export const GROUPS_REFRESHING_MS = 2_000;

export const groupsAbout = (afterMin: number | undefined): string =>
  `Processes with the same starter and the same kind of work share a line, and an app's processes share one. The lines that use the most come first, at most eight, but test runs, leftovers and a process that looks stuck always have a line. CPU counts one core as 100%${inLinux() ? "" : ", as Activity Monitor does"}. A leftover is a process in one of your saved checkouts, their worktrees or lanes with no live session on its parent chain: open its line for Kill…, which asks for an approval card. Everything else is only shown.${stuckAbout(afterMin)}`;

export interface Totals {
  readonly count: number;
  readonly cpu_pct: number;
  readonly memory_mb: number;
}

export interface Line {
  readonly group: HealthGroup;
  readonly leftovers: readonly HealthProcess[];
}

export interface Lines {
  readonly lines: readonly Line[];
  /** Leftovers that no listed process matches (the two readings are moments apart): each has a line of its own. */
  readonly loose: readonly HealthProcess[];
  readonly rest: Totals;
}

export const processKey = (p: { readonly pid: number; readonly started_at: string }): string => `${p.pid}@${p.started_at}`;

/** The lines, heaviest CPU first as the kernel sent them, and everything else added up. */
export function linesOf(reading: HealthGroupsResponse["groups"] | undefined, processes: readonly HealthProcess[]): Lines {
  const groups = reading?.groups ?? [];
  const rest = reading?.rest ?? { count: 0, cpu_pct: 0, memory_mb: 0 };
  const stuck = new Set(reading?.stuck?.processes.map((p) => p.group));
  const waiting = new Map(processes.filter((p) => p.kill.offered).map((p) => [processKey(p), p]));
  const all = groups.map((group): Line => {
    const leftovers = group.processes.flatMap((m) => {
      const p = waiting.get(processKey(m));
      if (p !== undefined) waiting.delete(processKey(m));
      return p ?? [];
    });
    return { group, leftovers };
  });
  // "Uses the most" is the larger of its share of the CPU and its share of the memory, so neither hides the other.
  const cpu = Math.max(1, rest.cpu_pct + groups.reduce((n, g) => n + g.cpu_pct, 0));
  const memory = Math.max(1, rest.memory_mb + groups.reduce((n, g) => n + g.memory_mb, 0));
  const share = (g: HealthGroup): number => Math.max(g.cpu_pct / cpu, g.memory_mb / memory);
  const shown = new Set(all.filter((l) => l.group.kind === "tests" || l.leftovers.length > 0 || stuck.has(l.group.key)));
  for (const line of [...all].sort((a, b) => share(b.group) - share(a.group))) if (shown.size < LINES_MAX) shown.add(line);
  const folded = all.filter((l) => !shown.has(l)).map((l) => l.group);
  return {
    lines: all.filter((l) => shown.has(l)),
    loose: [...waiting.values()],
    rest: {
      count: folded.reduce((n, g) => n + g.count, rest.count),
      cpu_pct: folded.reduce((n, g) => n + g.cpu_pct, rest.cpu_pct),
      memory_mb: folded.reduce((n, g) => n + g.memory_mb, rest.memory_mb),
    },
  };
}

export const formatCpu = (pct: number): string => `${Math.round(pct)}%`;

export const countText = (n: number): string => `${n} ${n === 1 ? "process" : "processes"}`;

/** What the group is, and how many processes when that says more. */
export function groupTitle(g: HealthGroup): { readonly name: string; readonly count: string | null } {
  if (g.kind === "tests") {
    const runs = g.runs ?? g.count;
    return { name: runs === 1 ? "Test run" : `${runs} test runs`, count: g.count === runs ? null : countText(g.count) };
  }
  return { name: g.name, count: g.count === 1 ? null : countText(g.count) };
}

/** Who started it, in a few words. */
export function starterText(g: HealthGroup, home: string | undefined): string {
  const s = g.started_by;
  switch (s.kind) {
    case "studio_session":
      return `Studio session ${s.session_id}${s.agent === null ? "" : ` (${s.agent})`}`;
    case "claude_session":
      if (s.lane !== null) return `Lane ${s.lane.lane}`;
      if (s.title !== null) return `Claude session “${s.title}”`;
      return s.folder === null ? "A Claude session" : `Claude session in ${formatHomePath(s.folder, home)}`;
    case "studio":
      return "Studio itself";
    case "app":
      return g.kind === "app" ? "You, as an app" : s.name;
    case "ended":
      return "Not known: it has ended";
    case "unknown":
      return "Not known";
  }
}

function startedByFact(g: HealthGroup, home: string | undefined): string {
  const s = g.started_by;
  if (s.kind === "ended") return "Not known. What started it has ended.";
  if (s.kind === "unknown") return `Not known. ${inLinux() ? "Linux" : WORDS.system} may have started it, or what started it has ended.`;
  if (s.kind === "app" && g.kind === "app") return `You, or the ${WORDS.computer} at login`;
  if (s.kind === "claude_session" && s.lane !== null) return `Lane ${s.lane.lane} of the Loomwright run ${s.lane.run_id}${s.title === null ? "" : `, in the Claude session “${s.title}”`}`;
  const who = starterText(g, home);
  return s.kind === "studio" ? who : `${who}, which is still open`;
}

function stopFact(g: HealthGroup, leftover: boolean): string {
  if (leftover) return "Kill… beside a leftover below asks for an approval card for that one process.";
  const s = g.started_by;
  const them = g.kind === "tests" && g.count > 1 ? "them" : "it";
  switch (s.kind) {
    case "studio_session":
      return "Stop that session in Studio.";
    case "claude_session":
      if (s.lane !== null) return "Stop the lane from its page.";
      return g.kind === "tests" ? `Ask that session to stop its tests. Studio only shows ${them}.` : "Close that session. Studio only shows it.";
    case "studio":
      return "Quit Studio. It is never stopped from here.";
    case "app":
      return g.kind === "app" ? "Quit the app. Studio only shows it." : `Stop ${them} in ${s.name}. Studio only shows ${them}.`;
    case "ended":
      return `Studio only shows ${them}.${inLinux() ? "" : ` You can quit ${them} in Activity Monitor.`}`;
    case "unknown":
      return `Studio only shows ${them}.`;
  }
}

/** An opened line's facts, in order. */
export function groupFacts(g: HealthGroup, leftover: boolean, home: string | undefined): readonly (readonly [string, string])[] {
  const facts: [string, string][] = [];
  if (g.kind === "tests") facts.push(["Test tool", g.name]);
  if (g.kind === "session") facts.push(["What it is", "The session itself and its helpers"]);
  if (g.kind === "studio") facts.push(["What it is", "The Studio app and its kernel"]);
  else facts.push([g.kind === "session" ? "Session" : "Started by", startedByFact(g, home)]);
  if (g.kind !== "app" && g.kind !== "studio") facts.push([g.folders.length > 1 ? "Folders" : "Folder", g.folders.length === 0 ? "Not known" : g.folders.map((f) => formatHomePath(f, home)).join(", ")]);
  facts.push([g.kind === "tests" && g.count > 1 ? "To stop them" : "To stop it", stopFact(g, leftover)]);
  if (g.memory_from !== "system" && inLinux()) facts.push(["Memory", "What was moved to disk is not counted."]);
  else if (g.memory_from !== "system") facts.push(["Memory", `The system gave no figure for ${g.memory_from === "mixed" ? "some of these" : "this"}, so its compressed memory is not counted.`]);
  return facts;
}

/** Its leftovers first, so each one's Kill… is in view, then the heaviest. */
export function membersOf(line: Line): { readonly member: HealthGroupMember; readonly leftover: HealthProcess | undefined }[] {
  const by = new Map(line.leftovers.map((p) => [processKey(p), p]));
  const all = line.group.processes.map((member) => ({ member, leftover: by.get(processKey(member)) }));
  return [...all.filter((m) => m.leftover !== undefined), ...all.filter((m) => m.leftover === undefined)];
}

/** A loose leftover's short name: its app's or its program's file name, and nothing else of its command line. */
export function programOf(command: string): string {
  const app = /^\/(?:(?! [/-])[^:])*?\/([^/:]+)\.app\/Contents\//.exec(command)?.[1];
  const first = command.trim().split(/\s+/)[0] ?? "";
  return app ?? lastPart(first) ?? "unnamed";
}
