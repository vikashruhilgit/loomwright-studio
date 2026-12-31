// The box of a project in Studio's Linux (D321): around every Loomwright run, its lanes and steps, and around what the
// kernel itself runs in a project. It has the same walls as a crew session's own box (`linux.ts`), with one difference:
// a run is many programs. They outlive each other, and Loomwright's files name them by number, so everything of one
// project is in one box and shares its list of programs. A small program keeps that list, also while nothing else runs.
//
// What each program in it gets is said anew at its start: the project with its worktrees and lanes, a home and a
// temporary folder that belong to this project alone, and those parts of Studio's folder that its start names.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { isInsideResolved, resolvedPath } from "../protected-paths.js";
import { PROJECT_BOX_MARK, runningPrograms } from "../sessions/project-hold.js";
import type { RunningFor } from "../sessions/project-hold.js";
import { BOX_NUMBERS, asWork, execWorkSync, workHome } from "../sessions/work-user.js";
import type { BoxedPlace, ProjectBox } from "../sessions/work-user.js";
import type { Store } from "../store/store.js";
import { writeFileAtomic } from "../tools/handoff.js";
import { gitDirsOf } from "./git-dirs.js";
import { closedGit, ensureOrdinary, kindOf, readOnly, writable } from "./linux.js";
import { mayWriteIn } from "./may-write.js";
import { readFenceSetting } from "./setting.js";
import type { FencedCommand } from "./types.js";

const PROGRAM = "/opt/studio/project-box";
const START_WITHIN_MS = 10_000;
/** How long one look at the programs' numbers counts, for what is only shown or waited for. */
const NUMBERS_MS = 1_000;
/** In the kernel's own part of Studio's folder: which boxes there are. No session has it. */
const RECORDS = "project-boxes";
/** In the sessions' home: each project's own home and temporary folder. */
const HOMES = ".studio-projects";
const LANES = "-lanes";

/** Closes what the box was entered with, writes down the program's own number, and becomes the command. */
const ENTER = 'exec 10<&- 11<&-; [ -z "$0" ] || echo $$ >> "$0"; exec "$@"';

interface Keeper {
  readonly pid: number;
  /** Its start, as Linux counts it, and which start of Linux that was: a number is used again. */
  readonly start: string;
  readonly boot: string;
}

interface Kept {
  readonly top: string;
  readonly mode?: "box" | "open";
  readonly keeper?: Keeper;
  /** The conversations whose folders in `loomwright-state` belong to this project's runs. */
  readonly sessions: readonly string[];
}

/** The folder a place belongs to: the main checkout, also for a worktree or a lane of it. */
export function projectTop(place: string, home: string, data: string): string | undefined {
  const at = resolvedPath(place);
  // A lane is a whole copy beside the project. The outermost such folder counts: nothing in a project can stand in for it.
  const parts = at.split(sep);
  for (let i = 2; i <= parts.length; i++) {
    const lanes = parts.slice(0, i).join(sep);
    if (lanes.endsWith(LANES) && kindOf(join(lanes, ".git")) === undefined && kindOf(join(lanes.slice(0, -LANES.length), ".git")) === "folder") return lanes.slice(0, -LANES.length);
  }
  const git = gitDirsOf(at);
  if (git !== undefined) return basename(git.common) === ".git" ? dirname(git.common) : git.top;
  return mayWriteIn(at, home, data) ? at : undefined;
}

/** The project's worktrees that lie elsewhere. One counts only when both sides name each other. */
function worktreesOf(top: string): string[] {
  const common = join(top, ".git");
  let names: string[];
  try {
    names = readdirSync(join(common, "worktrees"));
  } catch {
    return [];
  }
  return names.flatMap((n) => {
    try {
      const at = dirname(readFileSync(join(common, "worktrees", n, "gitdir"), "utf8").trim());
      const git = gitDirsOf(at);
      return git?.common === common && git.top === resolvedPath(at) && !isInsideResolved(git.top, top) ? [git.top] : [];
    } catch {
      return [];
    }
  });
}

/** Where a box mounts something in the project's own home: real folders all the way, whatever was left there. */
function room(home: string, inner: string, kind: "file" | "folder"): void {
  const parts = relative(home, inner).split(sep);
  let at = home;
  parts.forEach((part, i) => {
    at = join(at, part);
    const want = i === parts.length - 1 ? kind : "folder";
    const is = kindOf(at);
    if (is !== undefined && is !== want) rmSync(at, { recursive: true, force: true });
    ensureOrdinary(at, want);
  });
}

export interface ProjectScope {
  readonly top: string;
  readonly cwd: string;
  readonly homeDir: string;
  readonly dataDir: string;
  /** This project's own: `home` and `tmp` are in it. */
  readonly own: string;
  readonly readOnly: readonly string[];
  readonly readWrite: readonly string[];
  /** Whether what runs signs in with the Claude login in the sessions' home. */
  readonly login: boolean;
}

/** The lines for one program. A later one wins over an earlier one. */
export function projectLines(scope: ProjectScope): string[] {
  const [top, home, data] = [scope.top, scope.homeDir, scope.dataDir].map(resolvedPath) as [string, string, string];
  const own = { home: join(scope.own, "home"), tmp: join(scope.own, "tmp") };
  const lines = [...readOnly("/"), "--dev", "/dev", "--proc", "/proc", "--bind", own.tmp, "/tmp", "--bind", own.home, home, "--tmpfs", data, "--tmpfs", join(data, PROJECT_BOX_MARK)];
  const give = (path: string, how: (p: string) => string[]): void => {
    const is = kindOf(path);
    if (is !== "file" && is !== "folder") return;
    if (isInsideResolved(path, home) && !isInsideResolved(path, data)) room(own.home, join(own.home, relative(home, path)), is);
    lines.push(...how(path));
  };
  for (const p of [".gitconfig", join(".config", "git"), join(".config", "loomwright"), join(".claude", "plugins")]) give(join(home, p), readOnly);
  if (scope.login) give(join(home, ".claude", ".credentials.json"), writable);
  if (mayWriteIn(top, home, data)) {
    const git = kindOf(join(top, ".git")) === "folder";
    const lanes = `${top}${LANES}`;
    if (git) {
      if (kindOf(join(ensureOrdinary(lanes, "folder"), ".git")) !== undefined) throw new Error(`${lanes} is another project, and Loomwright keeps this one's lanes there`);
    }
    for (const d of [top, ...(git ? [lanes, ...worktreesOf(top).filter((w) => mayWriteIn(w, home, data))] : [])]) give(d, writable);
    // A run adds and removes worktrees, so their folder stays open. What git runs or obeys later is closed.
    if (git) lines.push(...closedGit({ top, common: join(top, ".git") }, true));
  } else give(top, readOnly);
  for (const d of scope.readOnly) lines.push(...readOnly(resolvedPath(d)));
  for (const d of scope.readWrite) lines.push(...writable(resolvedPath(d)));
  return [...lines, "--chdir", resolvedPath(scope.cwd)];
}

const SIGN_INS = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"];

/** Which parts of Studio's folder a start names, in its environment or as a whole argument. The kernel wrote both. */
export function namedParts(dataDir: string, env: NodeJS.ProcessEnv, args: readonly string[]): { readonly state?: string; readonly github?: string; readonly files: readonly string[] } {
  const within = (part: string, path: string | undefined): string | undefined => {
    if (path === undefined || !path.startsWith(`${join(dataDir, part)}${sep}`)) return undefined;
    const first = path.slice(join(dataDir, part).length + 1).split(sep)[0] as string;
    const at = join(dataDir, part, first);
    return /^[\w-][\w.-]*$/.test(first) && ["file", "folder"].includes(kindOf(at) ?? "") ? at : undefined;
  };
  const state = Object.values(env).map((v) => within("loomwright-state", v)).find((v) => v !== undefined);
  const github = within("session-github", env["GH_CONFIG_DIR"]);
  const files = args.flatMap((a) => within("lane-notes", a) ?? within("session-tmp", a) ?? []);
  return { ...(state === undefined ? {} : { state }), ...(github === undefined ? {} : { github }), files };
}

/** Prints `<number outside> <number inside>` for every program in the box that `$1` keeps. */
const NUMBERS = `b=$(readlink "/proc/$1/ns/pid_for_children") || exit 3
find /proc/[0-9]*/ns/pid -maxdepth 0 -printf '%p %l\\n' 2>/dev/null | awk -v "b=$b" '$2 == b { split($1, p, "/"); f = "/proc/" p[3] "/status"; while ((getline x < f) > 0) if (x ~ /^NSpid:/) { n = split(x, c, " "); print p[3], c[n] } close(f) }'
echo looked`;

export interface ProjectBoxesDeps {
  readonly homeDir?: string;
  readonly exec?: typeof execWorkSync;
  /** Starts a keeper and answers its number. */
  readonly keep?: () => number;
  readonly startOf?: (pid: number) => string | undefined;
  readonly bootOf?: () => string;
  readonly running?: () => RunningFor[];
  readonly now?: () => number;
}

function keepOne(): number {
  const w = asWork(PROGRAM, ["hold"], false);
  const r = spawnSync(w.command, w.args, { cwd: workHome(), encoding: "utf8", timeout: START_WITHIN_MS, stdio: ["ignore", "pipe", "pipe"], env: { PATH: "/usr/bin:/bin" } });
  const pid = Number(r.stdout?.trim());
  if (r.status !== 0 || !Number.isSafeInteger(pid) || pid < 2) throw new Error(`Linux made no box for the project: ${(r.stderr ?? "").trim().slice(0, 200) || "no reason given"}`);
  return pid;
}

/** The 22nd field, after the name, which can hold anything. */
function startOf(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  } catch {
    return undefined;
  }
}

export function projectBoxes(store: Store, deps: ProjectBoxesDeps = {}): ProjectBox {
  const data = resolvedPath(store.dataDir);
  const home = resolvedPath(deps.homeDir ?? workHome());
  const exec = deps.exec ?? execWorkSync;
  const start = deps.startOf ?? startOf;
  const boot = (deps.bootOf ?? (() => readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()))();
  const now = deps.now ?? (() => performance.now());
  const known = new Map<string, Kept>();
  const seen = new Map<string, { readonly at: number; readonly keeper: number; readonly numbers: ReadonlyMap<number, number> }>();

  const idOf = (top: string): string => createHash("sha256").update(top).digest("hex").slice(0, 20);
  const read = (top: string): Kept => {
    let kept = known.get(top);
    if (kept === undefined) {
      const path = join(data, RECORDS, `${idOf(top)}.json`);
      // One that can't be read isn't taken for "none": what runs in that box would be lost from sight.
      kept = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Kept) : { top, sessions: [] };
      known.set(top, kept);
    }
    return kept;
  };
  const write = (kept: Kept): Kept => {
    mkdirSync(join(data, RECORDS), { recursive: true, mode: 0o700 });
    writeFileAtomic(join(data, RECORDS, `${idOf(kept.top)}.json`), `${JSON.stringify(kept)}\n`);
    known.set(kept.top, kept);
    return kept;
  };
  const alive = (k: Keeper | undefined): k is Keeper => k !== undefined && k.boot === boot && start(k.pid) === k.start;

  /** The programs of a box: their number inside to that outside. */
  const numbers = (top: string, fresh: boolean): ReadonlyMap<number, number> => {
    const { keeper } = read(top);
    if (!alive(keeper)) return new Map();
    const had = seen.get(top);
    if (!fresh && had?.keeper === keeper.pid && now() - had.at < NUMBERS_MS) return had.numbers;
    const said = exec("/bin/bash", ["-c", NUMBERS, "numbers", String(keeper.pid)], { encoding: "utf8", timeout: START_WITHIN_MS, stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n");
    if (said.pop() !== "looked") throw new Error("Linux didn't say which programs run in the project's box");
    const map = new Map(said.map((l) => l.split(" ").map(Number) as [number, number]).map(([outside, inside]) => [inside, outside]));
    // Its first program is always there, or this is no list.
    if (!map.has(1)) throw new Error("Linux didn't say which programs run in the project's box");
    seen.set(top, { at: now(), keeper: keeper.pid, numbers: map });
    return map;
  };

  /** Whether something that was started here without a box still runs. */
  const openLeft = (top: string): boolean =>
    (deps.running ?? (() => runningPrograms(data)))().some((p) => {
      if (p.kind !== "open" || p.inProjectBox === true) return false;
      const row = store.prepare<[number], { cwd: string | null }>("SELECT cwd FROM sessions WHERE id = ?").get(p.root);
      return row?.cwd != null && projectTop(row.cwd, home, data) === top;
    });

  /**
   * The owner's switch, but never in the middle: programs in and outside a box don't find each other, and a lane that
   * isn't found is started a second time. So what runs in a project ends first.
   */
  const mode = (top: string): "box" | "open" => {
    const kept = read(top);
    const want = readFenceSetting(data) === "off" ? "open" : "box";
    if (kept.mode === want) return want;
    // The keeper itself is two programs.
    const stays = want === "open" ? numbers(top, true).size > 2 : openLeft(top);
    if (stays) return want === "open" ? "box" : "open";
    write({ ...kept, mode: want });
    return want;
  };

  const own = (top: string): string => join(home, HOMES, idOf(top));
  const keeperOf = (top: string): Keeper => {
    const kept = read(top);
    if (alive(kept.keeper)) return kept.keeper;
    // Nothing of the project runs now: its temporary files are nobody's.
    rmSync(join(own(top), "tmp"), { recursive: true, force: true });
    const pid = (deps.keep ?? keepOne)();
    const began = start(pid);
    if (began === undefined) throw new Error("the project's box ended at once");
    const keeper = { pid, start: began, boot };
    write({ ...kept, keeper });
    return keeper;
  };

  const topOf = (place: string): string | undefined => projectTop(place, home, data);

  return {
    mode: (place) => mode(topOf(place) ?? resolvedPath(place)),
    wrap(command, at: BoxedPlace): FencedCommand | undefined {
      const top = topOf(at.cwd) ?? (at.always === true ? resolvedPath(at.cwd) : undefined);
      if (top === undefined || !existsSync(at.cwd) || mode(top) === "open") return undefined;
      const keeper = keeperOf(top);
      const mine = own(top);
      for (const d of [mine, join(mine, "home"), join(mine, "tmp")]) mkdirSync(d, { recursive: true, mode: 0o700 });
      const { state, github, files } = namedParts(data, at.env, command.args);
      let kept = read(top);
      if (state !== undefined && !kept.sessions.includes(basename(state))) kept = write({ ...kept, sessions: [...kept.sessions, basename(state)] });
      // Every one of this project's: a later session goes on with the lanes of an earlier one.
      const states = kept.sessions.map((s) => join(data, "loomwright-state", s)).filter((d) => kindOf(d) === "folder");
      const lines = projectLines({
        top,
        cwd: at.cwd,
        homeDir: home,
        dataDir: data,
        own: mine,
        readOnly: github === undefined ? [] : [github],
        readWrite: [...states, ...files, ...(at.writes ?? [])],
        login: state !== undefined && !SIGN_INS.some((n) => (at.env[n] ?? "") !== ""),
      });
      // As for a crew session: git would write a new branch's upstream into the settings, which are closed.
      const n = Number(at.env["GIT_CONFIG_COUNT"] ?? "0");
      const count = Number.isSafeInteger(n) && n >= 0 ? n : 0;
      const set = [["GIT_CONFIG_COUNT", String(count + 1)], [`GIT_CONFIG_KEY_${count}`, "branch.autoSetupMerge"], [`GIT_CONFIG_VALUE_${count}`, "false"]].flatMap(([k, v]) => ["--setenv", k as string, v as string]);
      const numbersFile = at.session === true && state !== undefined ? join(state, BOX_NUMBERS) : "";
      return { command: PROGRAM, args: ["in", String(keeper.pid), ...lines, ...set, "--", "/bin/bash", "-c", ENTER, numbersFile, command.command, ...command.args] };
    },
    number(place, pid, fresh = false) {
      const top = topOf(place);
      if (top === undefined || (read(top).mode !== "box" && mode(top) === "open")) return pid;
      return numbers(top, fresh).get(pid);
    },
  };
}
