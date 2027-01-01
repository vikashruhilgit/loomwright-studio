// What the first start asks of a Mac (`mac-setup.ts` has the order). Every program is named by its full path or comes from
// Studio's own checked archive, and none goes through a shell.
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, constants, mkdir, mkdtemp, open, readFile, readdir, rm, stat, statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { join, posix } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { MacTools } from "../../src/api/mac-setup";
import { writeAtomically } from "../write-atomically";
import type { KernelPlace } from "../kernel-place";
import type { Installed, InstalledKernel, MacSteps, RunningSessions, SavedMacSetup, Unpacked } from "./mac-setup";

/** In the app's Resources, from `scripts/package-mac-dmg.mjs`. A Studio without them sets nothing up. */
const FOLDER = "kernel";
const ARCHIVE = "studio-kernel.tar.gz";
const ABOUT = "studio-kernel.json";
/** `SERVICE_LABEL` in `kernel/src/service/launchd.ts`. */
const LABEL = "com.loomwright.studio.kernel";
const UNPACKED = "new-kernel-";
/** A folder older than this is from a Studio that was ended in the middle. A younger one may still be in use by an install that goes on. */
const LEFT_BEHIND_MS = 60 * 60_000;
const GB = 1024 ** 3;
const SAID_LINES = 20;

const GH_PAGE = "https://cli.github.com/";
const LOOMWRIGHT_PAGE = "https://github.com/vikashruhilgit/loomwright#readme";

/** An app that Finder opens has almost no PATH. These are where the tools' own installers put them. */
const toolDirs = (home: string): string[] => ["/opt/homebrew/bin", "/usr/local/bin", join(home, ".local", "bin")];

/** What runs in the kernel at `place`. Only a place that says there is no kernel, or none alive, counts as none. */
export async function sessionsAt(place: KernelPlace, count: (port: number, token: string) => Promise<number | undefined>): Promise<RunningSessions> {
  const found = await place.where();
  if (found.state === "not_installed" || (found.state === "unreachable" && found.reason === "daemon_not_running")) return "no_kernel";
  if (found.state !== "found") return undefined;
  const token = await place.token(found).catch(() => undefined);
  return token === undefined ? undefined : count(found.port, token);
}

/** Whether `running`, every program of this account by its command, has an install from a kernel that Studio unpacked in `userData`. */
export const installsIn = (userData: string, running: string): boolean =>
  running.split("\n").some((command) => command.startsWith(posix.join(userData, UNPACKED)) && command.includes(" service install"));

export interface CameWith {
  readonly archive: string;
  readonly sha256: string;
  readonly version: string;
}

/** The kernel that came with this Studio, if one did. */
export async function cameWith(resources: string): Promise<CameWith | undefined> {
  try {
    const m = JSON.parse(await readFile(join(resources, FOLDER, ABOUT), "utf8")) as Partial<CameWith> | null;
    return typeof m?.version === "string" && typeof m.sha256 === "string" && /^[0-9a-f]{64}$/.test(m.sha256) ? { archive: join(resources, FOLDER, ARCHIVE), sha256: m.sha256, version: m.version } : undefined;
  } catch {
    return undefined;
  }
}

/** Where Studio was opened from. macOS opens a downloaded app that wasn't moved yet from a hidden place (`AppTranslocation`). */
export const placeOf = (program: string, inApplications: boolean): "applications" | "disk" | "elsewhere" =>
  inApplications ? "applications" : program.startsWith("/Volumes/") ? "disk" : "elsewhere";

interface Agent {
  readonly program: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

/** What macOS starts at login, from `plutil`'s JSON. */
export function agentOf(json: string): Agent | undefined {
  try {
    const m = JSON.parse(json) as { ProgramArguments?: unknown; EnvironmentVariables?: unknown };
    if (!Array.isArray(m.ProgramArguments) || !m.ProgramArguments.every((one) => typeof one === "string")) return undefined;
    const env = typeof m.EnvironmentVariables === "object" && m.EnvironmentVariables !== null ? Object.entries(m.EnvironmentVariables).filter(([, value]) => typeof value === "string") : [];
    return { program: m.ProgramArguments as string[], env: Object.fromEntries(env) as Record<string, string> };
  } catch {
    return undefined;
  }
}

/** A DMG's kernel runs on the Node that was copied beside it. One from a checkout runs on a Node of the Mac. */
export function kernelOf({ program: [node, daemon] }: Agent): Exclude<InstalledKernel, string> {
  const folder = daemon?.endsWith("/dist/daemon.js") === true ? posix.dirname(posix.dirname(daemon)) : undefined;
  return { ours: folder !== undefined && node === `${folder}/runtime/node`, version: folder === undefined ? undefined : posix.basename(folder) };
}

const exit = (command: string, args: readonly string[], env?: NodeJS.ProcessEnv): Promise<{ readonly code: number | null; readonly out: string }> =>
  new Promise((done) => {
    execFile(command, [...args], { encoding: "utf8", timeout: 20_000, maxBuffer: 32 * 1024 ** 2, ...(env === undefined ? {} : { env }) }, (err, stdout) => done({ code: err === null ? 0 : typeof err.code === "number" ? err.code : null, out: stdout }));
  });

const isProgram = (path: string): Promise<boolean> => access(path, constants.X_OK).then(() => true, () => false);

/**
 * Checks the archive, then unpacks it. `tar` gets the bytes and never the file, so each file it writes is a new one of
 * Studio's: macOS's mark of a downloaded file stays on the archive, as on the app the owner already allowed.
 */
export async function unpack({ archive, sha256 }: CameWith, to: string, progress: (percent: number) => void, stopped: () => boolean): Promise<Unpacked> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(archive), hash);
  if (hash.digest("hex") !== sha256) return "damaged";
  const { size } = await stat(archive);
  let read = 0;
  let said = "";
  const tar = spawn("/usr/bin/tar", ["-xzf", "-", "-C", to], { stdio: ["pipe", "ignore", "pipe"] });
  tar.stderr.setEncoding("utf8").on("data", (text: string) => (said = `${said}${text}`.slice(-2_000)));
  const ended = new Promise<number | null>((done) => {
    tar.once("error", () => done(null));
    tar.once("close", done);
  });
  const watch = new Transform({
    transform(part: Buffer, _encoding, next) {
      if (stopped()) return next(new Error("stopped"));
      read += part.length;
      progress(Math.min(99, (read / size) * 100));
      next(null, part);
    },
  });
  const piped = await pipeline(createReadStream(archive), watch, tar.stdin).then(() => true, () => false);
  if (!piped) tar.kill();
  const code = await ended;
  if (stopped()) return "stopped";
  if (piped && code === 0) return "ok";
  return /No space left/i.test(said) ? "space" : "copy";
}

export function macSteps(deps: {
  readonly came: CameWith;
  /** The app's own settings folder. */
  readonly userData: string;
  readonly program: string;
  readonly inApplications: boolean;
  readonly macos: string;
  readonly openExternal: (url: string) => Promise<void>;
  readonly sessions: () => Promise<RunningSessions>;
}): MacSteps {
  const home = homedir();
  const plist = join(home, "Library", "LaunchAgents", `${LABEL}.plist`);
  const savedFile = join(deps.userData, "mac-setup.json");
  let unpacked: string | undefined;

  const agent = async (): Promise<Agent | "none" | undefined> => {
    if (!(await stat(plist).then(() => true, () => false))) return "none";
    return agentOf((await exit("/usr/bin/plutil", ["-convert", "json", "-o", "-", plist])).out);
  };

  async function tools(): Promise<MacTools> {
    const find = async (name: string): Promise<string | undefined> => {
      for (const dir of toolDirs(home)) if (await isProgram(join(dir, name))) return join(dir, name);
      return undefined;
    };
    // Without Apple's tools `/usr/bin/git` is there, and only asks to install them.
    const git = (await find("git")) !== undefined || (await exit("/usr/bin/xcode-select", ["-p"])).code === 0;
    const gh = await find("gh");
    // Only whether it ends well. What it prints is a token, and is dropped.
    const signedIn = gh !== undefined && (await exit(gh, ["auth", "token"])).code === 0;
    const plugins = await readFile(join(home, ".claude", "plugins", "installed_plugins.json"), "utf8").catch(() => "");
    return { git, gh: gh === undefined ? "missing" : signedIn ? "ready" : "signed_out", loomwright: /"loomwright@/.test(plugins) };
  }

  return {
    version: deps.came.version,
    place: () => placeOf(deps.program, deps.inApplications),
    async read() {
      const free = await statfs(home).then(({ bavail, bsize }) => Math.floor((bavail * bsize) / GB), () => null);
      return { macos: deps.macos, free_gb: free };
    },
    async installed() {
      const now = await agent();
      return now === "none" ? "none" : now === undefined ? "unknown" : kernelOf(now);
    },
    async saved() {
      try {
        const m = JSON.parse(await readFile(savedFile, "utf8")) as SavedMacSetup | null;
        return { ...(m?.yes === true ? { yes: true } : {}), ...(m?.keep_own === true ? { keep_own: true } : {}) };
      } catch {
        return {};
      }
    },
    async save(saved) {
      await mkdir(deps.userData, { recursive: true });
      await writeAtomically(savedFile, `${JSON.stringify(saved)}\n`);
    },
    async unpack(progress, stopped) {
      await mkdir(deps.userData, { recursive: true });
      unpacked = await mkdtemp(join(deps.userData, UNPACKED));
      return unpack(deps.came, unpacked, progress, stopped);
    },
    async install(): Promise<Installed> {
      if (unpacked === undefined) throw new Error("nothing is unpacked");
      const before = await agent();
      const kept = typeof before === "object" ? before.env : {};
      const { HOME, USER, LOGNAME, TMPDIR } = process.env;
      const env: NodeJS.ProcessEnv = {
        HOME: HOME ?? home,
        ...(USER === undefined ? {} : { USER }),
        ...(LOGNAME === undefined ? {} : { LOGNAME }),
        ...(TMPDIR === undefined ? {} : { TMPDIR }),
        // The choices of the kernel that is there, as its installer wrote them: its data folder and how it signs in.
        ...kept,
        PATH: [kept.PATH, ...toolDirs(home), "/usr/bin:/bin:/usr/sbin:/sbin"].filter(Boolean).join(":"),
      };
      // To a file and in a group of its own: quitting Studio in the middle must not end an install half done.
      const words = join(unpacked, "install.log");
      const file = await open(words, "w");
      let code: number | null;
      try {
        code = await new Promise<number | null>((done) => {
          const child = spawn(join(unpacked as string, "runtime", "node"), [join(unpacked as string, "dist", "cli", "index.js"), "service", "install"], { cwd: unpacked, env, detached: true, stdio: ["ignore", file.fd, file.fd] });
          child.once("error", () => done(null));
          child.once("close", done);
        });
      } finally {
        await file.close();
      }
      if (code === 0) return { ok: true };
      const said = (await readFile(words, "utf8").catch(() => "")).trim();
      return { ok: false, said: said.split("\n").slice(-SAID_LINES).join("\n") };
    },
    async installing() {
      return installsIn(deps.userData, (await exit("/bin/ps", ["-xwwo", "command="])).out);
    },
    async clean() {
      if (unpacked !== undefined) await rm(unpacked, { recursive: true, force: true });
      unpacked = undefined;
      for (const name of await readdir(deps.userData).catch(() => [])) {
        if (!name.startsWith(UNPACKED)) continue;
        const left = join(deps.userData, name);
        const { mtimeMs } = await stat(left).catch(() => ({ mtimeMs: Date.now() }));
        if (Date.now() - mtimeMs > LEFT_BEHIND_MS) await rm(left, { recursive: true, force: true });
      }
    },
    sessions: deps.sessions,
    tools,
    async help(what) {
      // macOS shows its own question, and nothing is installed before a yes there.
      if (what === "git") await exit("/usr/bin/xcode-select", ["--install"]);
      else await deps.openExternal(what === "gh" ? GH_PAGE : LOOMWRIGHT_PAGE);
    },
  };
}
