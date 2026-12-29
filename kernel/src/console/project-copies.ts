// On a Windows PC a project lives in Studio's Linux, so Studio makes its own copy of it there (D267). The owner picks it
// among the repos GitHub lets Studio see; the kernel clones it and saves it as a workspace. The Mac has none of this:
// there a project is a folder the owner already has.
//
//   GET  /workspaces/copies        200 {connected, projects: [{repo, state, …}]}: every repo the GitHub connector
//                                  reaches, and whether it is here (`done`), being copied, or was not copied (`failed`)
//   POST /workspaces/copies        body {repo}. 202 {project}: the copy starts, or goes on when one is running.
//                                  409 not_here (a Mac), kill_switch_engaged; 404 repo_not_reached
//   POST /workspaces/copies/stop   body {repo}. 200 {project}: stopped, and nothing of it is left
//
// - A copy is made in `~/projects/.copying/<owner>/<repo>` and moved to `~/projects/<owner>/<repo>` when it is whole. So
//   what is in the first place is unfinished: a kernel that finds one at its start removes it and makes that copy again.
// - The copy is the sessions' own, made by their user (D259): it lies in their home, and git obeys what lies in a project.
// - Git gets the token through a pipe (file 3): it is in no argument, environment or file.
// - Nothing of the project runs: no hook, no submodule, and only https to GitHub.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Writable } from "node:stream";
import { isKillSwitchEngaged } from "../api/kill-switch.js";
import { stripCredentialEnv } from "../auth/credential-env.js";
import { readWorkspaceRepos } from "../automate/checkout.js";
import type { ContributedRouteRequest, ContributedRouteResponse, DueWorkFn } from "../features/contribution.js";
import { computer } from "../host/current.js";
import { mintCopyToken } from "../integrations/github/app-port.js";
import type { GitHubCopyTokenResult } from "../integrations/github/app-port.js";
import { connectorView, githubConnectorRow, isCredentialInUse } from "../integrations/github/connector.js";
import { kickReadiness } from "../loomwright/readiness.js";
import { asWork, signalWork, workHome } from "../sessions/work-user.js";
import type { Store } from "../store/store.js";
import type { ConsolePart } from "./types.js";
import { emptyConsolePart } from "./types.js";
import { isRepoName, listSavedWorkspaces, saveWorkspace } from "./workspaces.js";

/** Why a project isn't here. `taken`: something else is in its folder. `git`: git stopped, and `said` is why. */
export type CopyStop = "no_access" | "offline" | "space" | "taken" | "git";

export type ProjectCopy =
  | { readonly repo: string; readonly state: "none" | "done" }
  /** `percent`: git's own, of the parts it has fetched. `mb`: what has come so far; nobody knows the whole before the end. */
  | { readonly repo: string; readonly state: "copying"; readonly percent: number; readonly mb: number }
  | { readonly repo: string; readonly state: "failed"; readonly why: CopyStop; readonly at: string; readonly said?: string };

interface Running {
  percent: number;
  mb: number;
  stopped: boolean;
  git: ChildProcess | undefined;
  readonly ended: Promise<void>;
}

export interface ProjectCopiesDeps {
  /** Whether projects are copied on this computer. */
  readonly here?: () => boolean;
  readonly homeDir?: () => string;
  readonly token?: (store: Store, repo: string) => Promise<GitHubCopyTokenResult>;
  /** Tests: more of git's own settings, to lead `https://github.com` elsewhere. */
  readonly settings?: readonly string[];
}

const FORCED_AFTER_MS = 10_000;
const MAX_SAID = 300;
const MB: Readonly<Record<string, number>> = { bytes: 1 / 1e6, KiB: 1024 / 1e6, MiB: 1024 ** 2 / 1e6, GiB: 1024 ** 3 / 1e6 };

/** Answers git for github.com, once, with what is in the pipe. `store` and `erase` are ignored. */
const FROM_PIPE = `!f() { test "$1" = get || exit 0; while IFS= read -r l; do test "$l" = host=github.com && exec cat <&3; done; }; f`;

/** "Receiving objects:  42% (123/300), 40.00 MiB | 5.00 MiB/s": how far, or `undefined` for any other line. */
export function receivedOf(line: string): { readonly percent: number; readonly mb: number } | undefined {
  const m = /^Receiving objects:\s+(\d{1,3})% \(\d+\/\d+\)(?:, ([\d.]+) (bytes|KiB|MiB|GiB))?/.exec(line);
  if (m === null) return undefined;
  return { percent: Math.min(100, Number(m[1])), mb: m[2] === undefined ? 0 : Math.round(Number(m[2]) * (MB[m[3] as string] ?? 0)) };
}

/** Why git stopped, from what it printed last. */
export function whyOf(said: string): CopyStop {
  if (/no space left on device|disk quota/i.test(said)) return "space";
  if (/could not read username|authentication failed|repository .*not found|requested URL returned error: (401|403|404)/i.test(said)) return "no_access";
  if (/could not resolve host|failed to connect|couldn't connect|connection (timed out|reset|refused)|operation too slow|early eof|RPC failed|remote end hung up|SSL|network is unreachable|returned error: 5\d\d/i.test(said)) return "offline";
  return "git";
}

/** Git and what it started: it leaves its own helper waiting for GitHub when only git itself is ended. */
function end({ git }: Running, signal: NodeJS.Signals): void {
  if (git?.pid === undefined || git.exitCode !== null) return;
  try {
    signalWork(-git.pid, signal);
  } catch {
    // It has just ended.
  }
}

const answer = (status: number, body: unknown): ContributedRouteResponse => ({ status, body });
const refused = (status: number, error: string, message: string): ContributedRouteResponse => answer(status, { error, message });

export function projectCopies(deps: ProjectCopiesDeps = {}): ConsolePart & { readonly idle: () => Promise<void> } {
  const here = deps.here ?? (() => computer() === "windows");
  const tokenFor = deps.token ?? mintCopyToken;
  const projects = (): string => join((deps.homeDir ?? workHome)(), "projects");
  const running = new Map<string, Running>();
  const failed = new Map<string, Extract<ProjectCopy, { state: "failed" }>>();
  let looked = false;

  const reached = (store: Store): readonly string[] | undefined => {
    const row = githubConnectorRow(store);
    return row === undefined || !isCredentialInUse(row.status) ? undefined : (connectorView(row).reachable_repos ?? []);
  };

  function stateOf(repo: string, saved: ReadonlySet<string>): ProjectCopy {
    const key = repo.toLowerCase();
    const now = running.get(key);
    if (now !== undefined) return { repo, state: "copying", percent: now.percent, mb: now.mb };
    if (saved.has(key)) return { repo, state: "done" };
    return failed.get(key) ?? { repo, state: "none" };
  }
  const savedRepos = (store: Store): ReadonlySet<string> => new Set(listSavedWorkspaces(store).flatMap((w) => (w.state === "ready" && w.repo !== null ? [w.repo.toLowerCase()] : [])));
  const one = (store: Store, repo: string): ProjectCopy => stateOf(repo, savedRepos(store));

  /** Runs git until it ends. What it said when it failed, or `undefined`. */
  function clone(repo: string, token: string, into: string, at: Running): Promise<string | undefined> {
    const settings = [
      ["credential.helper", ""],
      ["credential.helper", FROM_PIPE],
      ["core.hooksPath", "/dev/null"],
      ["init.templateDir", ""],
      ["protocol.allow", "never"],
      ["protocol.https.allow", "always"],
      // A minute with nearly nothing is an end, so a copy never hangs.
      ["http.lowSpeedLimit", "1000"],
      ["http.lowSpeedTime", "60"],
    ].flatMap(([k, v]) => ["-c", `${k}=${v}`]);
    const env: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(stripCredentialEnv(process.env))) if (!k.startsWith("GIT_")) env[k] = v;
    Object.assign(env, { LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
    return new Promise((done) => {
      const git = asWork("git", [...settings, ...(deps.settings ?? []), "clone", "--progress", "--no-recurse-submodules", "--", `https://github.com/${repo}.git`, into], true);
      const child = spawn(git.command, git.args, { cwd: dirname(into), env, stdio: ["ignore", "ignore", "pipe", "pipe"], detached: true });
      at.git = child;
      const pipe = child.stdio[3] as Writable;
      // Git may end without asking for it.
      pipe.on("error", () => undefined);
      pipe.end(`username=x-access-token\npassword=${token}\n`);
      let rest = "";
      let said = "";
      child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
        const lines = (rest + chunk).split(/[\r\n]/);
        rest = (lines.pop() ?? "").slice(-4096);
        for (const line of lines) {
          const got = receivedOf(line);
          if (got !== undefined) Object.assign(at, { percent: got.percent, mb: Math.max(at.mb, got.mb) });
          else if (/^(fatal|error|remote: .*(error|fatal|denied|not found)):?/i.test(line)) said = `${said} ${line}`.slice(-2000);
        }
      });
      child.on("error", (err) => done(err.message));
      child.on("close", (code) => done(code === 0 ? undefined : `${said} ${rest}`.replace(/\p{Cc}+/gu, " ").trim() || `git ended with ${code ?? "a signal"}`));
    });
  }

  async function copy(store: Store, repo: string, at: Running, now: () => Date): Promise<void> {
    const key = repo.toLowerCase();
    const unfinished = join(projects(), ".copying", ...repo.split("/"));
    const whole = join(projects(), ...repo.split("/"));
    const fail = (why: CopyStop, said?: string): void => {
      if (!at.stopped) failed.set(key, { repo, state: "failed", why, at: now().toISOString(), ...(said === undefined ? {} : { said: said.slice(0, MAX_SAID) }) });
    };
    const clear = (): Promise<void> => rm(unfinished, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    try {
      if (!existsSync(whole)) {
        await clear();
        await mkdir(dirname(unfinished), { recursive: true });
        // In its place before anything else, so that a kernel that ends from here on finds it.
        // Each try has a folder of its own: git of an ended kernel may still write in its own for a moment.
        await mkdir(unfinished);
        const into = await mkdtemp(join(unfinished, "try-"));
        const token = await tokenFor(store, repo);
        if (at.stopped) return;
        if (!token.ok) return fail(token.error === "unreachable" || token.error === "rate_limited" ? "offline" : "no_access", token.error);
        const said = await clone(repo, token.token, into, at);
        if (at.stopped) return;
        if (said !== undefined) return fail(whyOf(said), said);
        await mkdir(dirname(whole), { recursive: true });
        await rename(into, whole);
      }
      const read = readWorkspaceRepos(whole);
      if (read.kind !== "repos" || !read.repos.some((r) => r.toLowerCase() === key)) return fail("taken");
      const saved = saveWorkspace(store, whole, now(), (deps.homeDir ?? workHome)());
      if (!saved.ok) return fail("git", (saved.response.body as { readonly error: string }).error);
      kickReadiness(store, saved.answer.workspace);
    } catch (err) {
      const said = err instanceof Error ? err.message : String(err);
      fail((err as { code?: unknown }).code === "ENOSPC" ? "space" : whyOf(said), said);
    } finally {
      await clear().catch(() => undefined);
    }
  }

  function start(store: Store, repo: string, now: () => Date): void {
    const key = repo.toLowerCase();
    if (running.has(key)) return;
    failed.delete(key);
    let ended: () => void = () => undefined;
    const at: Running = { percent: 0, mb: 0, stopped: false, git: undefined, ended: new Promise((done) => (ended = done)) };
    running.set(key, at);
    void copy(store, repo, at, now)
      .catch(() => undefined)
      .finally(() => {
        running.delete(key);
        ended();
      });
  }

  /** The repo a body names, spelled as GitHub spells it, or the answer that refuses it. */
  function named(req: ContributedRouteRequest): { readonly repo: string } | { readonly no: ContributedRouteResponse } {
    if (!here()) return { no: refused(409, "not_here", "projects are copied only where Studio has its own Linux") };
    const wanted = typeof req.body === "object" && req.body !== null ? (req.body as { repo?: unknown }).repo : undefined;
    if (typeof wanted !== "string" || !isRepoName(wanted)) return { no: refused(400, "invalid_input", "the body must be {repo: \"<owner>/<repo>\"}") };
    const repo = (reached(req.store) ?? []).find((r) => r.toLowerCase() === wanted.toLowerCase());
    return repo === undefined ? { no: refused(404, "repo_not_reached", "GitHub doesn't let Studio see this project") } : { repo };
  }

  const list = async (req: ContributedRouteRequest): Promise<ContributedRouteResponse> => {
    const repos = here() ? reached(req.store) : undefined;
    const saved = repos === undefined ? new Set<string>() : savedRepos(req.store);
    return answer(200, { connected: repos !== undefined, projects: (repos ?? []).filter(isRepoName).map((repo) => stateOf(repo, saved)) });
  };
  const begin = async (req: ContributedRouteRequest): Promise<ContributedRouteResponse> => {
    const what = named(req);
    if ("no" in what) return what.no;
    if (isKillSwitchEngaged(req.store)) return refused(409, "kill_switch_engaged", "everything is stopped: nothing starts until you let it go on");
    start(req.store, what.repo, req.now);
    return answer(202, { project: one(req.store, what.repo) });
  };
  const stop = async (req: ContributedRouteRequest): Promise<ContributedRouteResponse> => {
    const what = named(req);
    if ("no" in what) return what.no;
    const at = running.get(what.repo.toLowerCase());
    if (at !== undefined) {
      at.stopped = true;
      end(at, "SIGTERM");
      const forced = setTimeout(() => end(at, "SIGKILL"), FORCED_AFTER_MS);
      await at.ended;
      clearTimeout(forced);
    }
    return answer(200, { project: one(req.store, what.repo) });
  };

  /** Once, at the kernel's start: a copy that the last kernel left unfinished is made again. */
  const goOn: DueWorkFn = async ({ store, now }) => {
    if (looked || !here() || isKillSwitchEngaged(store)) return;
    looked = true;
    const root = join(projects(), ".copying");
    const inside = (dir: string): Promise<string[]> => readdir(dir).catch(() => []);
    const reach = reached(store) ?? [];
    for (const owner of await inside(root)) {
      for (const name of await inside(join(root, owner))) {
        const repo = reach.find((r) => r === `${owner}/${name}`);
        if (repo !== undefined) start(store, repo, now);
        else await rm(join(root, owner, name), { recursive: true, force: true });
      }
    }
  };

  return Object.freeze({
    ...emptyConsolePart("project-copies"),
    routes: Object.freeze([
      { method: "GET", path: "/workspaces/copies", handler: list },
      { method: "POST", path: "/workspaces/copies", handler: begin },
      { method: "POST", path: "/workspaces/copies/stop", handler: stop },
    ] as const),
    dueWork: Object.freeze([goOn]),
    /** Tests: when no copy runs. */
    idle: async () => void (await Promise.all([...running.values()].map((r) => r.ended))),
  });
}

export const projectCopiesPart: ConsolePart = projectCopies();
