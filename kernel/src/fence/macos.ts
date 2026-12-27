// The macOS side of the key fence (D235): `sandbox-exec` around the session's whole process tree. The rules are
// enforced by macOS itself and every child inherits them; nothing inside can take them off.
//
// Reading is open except for what is secret. Writing, talking to other programs and asking macOS services are closed
// except for what is listed, because each open one is a way to have something outside the fence do the reading.
// Every rule here has a try in `test/fence-attacks.test.ts`: a rule that looks right and does nothing is easy to write.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { isInsideResolved, resolvedPath } from "../protected-paths.js";
import { gitDirsOf } from "./git-dirs.js";
import { noteFrom, refusalsFrom } from "./refusals.js";
import type { Fence, FenceCheck, FenceListener, FenceNote, FenceScope, FencedCommand } from "./types.js";

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
const CHECK_TIMEOUT_MS = 10_000;
/** The listener ends by itself after this long, so a kernel that was killed leaves none behind for good. */
const LISTEN_LIMIT = "12h";
/** How long after the session's end a last refusal may still arrive. */
const LISTEN_TAIL_MS = 1_000;
const MAX_HEARD_BYTES = 512 * 1024;
const FOLLOW_AGAIN_MS = 5_000;

/** The macOS services ordinary command-line work asks. The Keychain, app launching, Apple events and the clipboard are not among them. */
const SERVICES: readonly string[] = [
  "com.apple.bsd.dirhelper",
  "com.apple.dnssd.service",
  "com.apple.FSEvents",
  "com.apple.logd",
  "com.apple.system.logger",
  "com.apple.system.notification_center",
  "com.apple.system.opendirectoryd.libinfo",
  "com.apple.system.opendirectoryd.membership",
  "com.apple.SystemConfiguration.configd",
  "com.apple.SystemConfiguration.DNSConfiguration",
  "com.apple.trustd",
  "com.apple.trustd.agent",
];

/**
 * Where the Claude CLI keeps this conversation (a resume reads it back), as rules. Only this session's own:
 * what is kept there for another session is that session's.
 */
function cliRules(home: string, cwd: string, conversation: string | undefined): string[] {
  const claude = join(home, ".claude");
  const [projects, envs] = [join(claude, "projects"), join(claude, "session-env")];
  const slug = cwd.replace(/[^a-zA-Z0-9]/g, "-");
  // The CLI cuts a long name at 200 characters and adds a hash.
  const folder = `^${sbRegexText(join(projects, slug.slice(0, 200)))}${slug.length <= 200 ? "" : "[^/]*"}`;
  const names = ["memory", ...(conversation === undefined ? [] : [`${sbRegexText(conversation)}(\\.jsonl)?`])].join("|");
  return [
    `(allow file-write-create ${[claude, projects, envs].map(literal).join(" ")} ${regex(`${folder}$`)})`,
    `(allow file-write* ${regex(`${folder}/(${names})(/|$)`)}${conversation === undefined ? "" : ` ${subpath(join(envs, conversation))}`})`,
  ];
}

/**
 * Whether a session may write in `dir`: never a folder that holds the home folder or Studio's own, and never a
 * hidden or Library folder of the home (settings, login items, keys). Such a workspace still runs; it can't write there.
 */
function mayWriteIn(dir: string, homeDir: string, dataDir: string): boolean {
  if (isInsideResolved(homeDir, dir) || isInsideResolved(dataDir, dir)) return false;
  if (isInsideResolved(dir, dataDir)) return !["config", "app"].some((d) => isInsideResolved(dir, join(dataDir, d)));
  if (!isInsideResolved(dir, homeDir)) return true;
  const first = relative(resolvedPath(homeDir), resolvedPath(dir)).split(sep)[0] ?? "";
  return !first.startsWith(".") && first.toLowerCase() !== "library";
}

/** Every folder between `from` (included) and `to` (excluded): a program checks them on its way in. */
function between(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = dirname(to); isInsideResolved(d, from); d = dirname(d)) out.push(d);
  return out;
}

const sbString = (s: string): string => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
const sbRegexText = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const literal = (p: string): string => `(literal ${sbString(p)})`;
const subpath = (p: string): string => `(subpath ${sbString(p)})`;
const regex = (r: string): string => `(regex ${sbString(r)})`;

/**
 * The same rules turned into notes: whatever the fence would refuse is allowed and reported. macOS still refuses three
 * things to a program inside any set of rules, so these are noted once, as they start, and then run as if there were none: a program that
 * runs with more rights, one that makes a sandbox of its own (browsers, Electron, Swift), and what those start.
 */
function noteProfile(scope: FenceScope): string {
  const noted = macosProfile(scope)
    .split("\n")
    .map((l) => (l.startsWith("(deny ") ? l.replace("(deny ", "(allow ").replace(" (with no-report)", "").replace("(with message ", "(with report) (with message ") : l));
  const out = (filter: string): string => `(allow process-exec* ${filter} (with no-sandbox) (with report) (with message ${sbString(scope.tag)}))`;
  // The last rule is on purpose: Python and Apple's git start from inside an `.app` too, and this keeps them in the notes.
  return [...noted, out("(file-mode #o4000)"), out("(file-mode #o2000)"), out(literal(SANDBOX_EXEC)), out(regex("\\.app/Contents/")), out(regex("/(chrome-headless-shell|headless_shell)$")), `(allow process-exec* ${regex("/(Python\\.app/Contents/|Contents/Developer/(usr/(bin|libexec/git-core)/(git|python)|Library/Frameworks/Python3?\\.framework/))")})`, ""].join("\n");
}

/** The rules for one session. A later rule wins over an earlier one. */
export function macosProfile(scope: FenceScope): string {
  const [cwd, home, data, tmp] = [scope.cwd, scope.homeDir, scope.dataDir, scope.tmpDir].map(resolvedPath) as [string, string, string, string];
  const own = scope.readWrite.map(resolvedPath);
  const readOnly = scope.readOnly.map(resolvedPath);
  const git = gitDirsOf(cwd);
  const wanted = [cwd, ...(git === undefined ? [] : [git.top, git.common])];
  const work = [...new Set(wanted)].filter((d) => mayWriteIn(d, home, data));
  const cwdInData = isInsideResolved(cwd, data) && mayWriteIn(cwd, home, data);
  const inData = [...own, ...readOnly, ...(cwdInData ? [cwd] : [])];
  const say = `(with message ${sbString(scope.tag)})`;
  const common = git === undefined ? "" : sbRegexText(git.common);
  const secret = [data, join(home, "Library", "Keychains"), join(home, "Library", "Application Support", "Loomwright Studio")];
  return [
    "(version 1)",
    `(deny default ${say})`,
    "(allow process-exec process-fork)",
    "(allow process-info* signal (target same-sandbox))",
    "(allow sysctl-read ipc-posix-sem system-socket file-ioctl)",
    '(allow ipc-posix-shm-read-data (ipc-posix-name "apple.shm.notification_center"))',
    `(allow mach-lookup ${SERVICES.map((s) => `(global-name ${sbString(s)})`).join(" ")})`,
    // Every program asks this one at its start and does without it.
    '(deny mach-lookup (global-name "com.apple.diagnosticd") (with no-report))',

    "(allow network*)",
    `(deny network-outbound (remote unix-socket) ${say})`,
    `(allow network-outbound ${[literal("/private/var/run/mDNSResponder"), subpath(tmp), ...work.map(subpath)].join(" ")})`,
    // The port on every address: this Mac's own address has more spellings than a rule can name.
    ...(scope.apiPort === undefined ? [] : [`(deny network-outbound (remote ip "*:${scope.apiPort}") ${say})`]),

    "(allow file-read*)",
    `(allow file-write* ${[tmp, ...work].map(subpath).join(" ")} ${["/dev/null", "/dev/zero", "/dev/tty", "/dev/dtracehelper"].map(literal).join(" ")} ${regex("^/dev/fd/")})`,
    ...cliRules(home, cwd, scope.conversation),

    `(deny file-read* file-write* ${secret.map(subpath).join(" ")} ${say})`,
    ...(inData.length === 0 ? [] : [`(allow file-read* ${inData.map(subpath).join(" ")})`, `(allow file-read-metadata ${[...new Set(inData.flatMap((d) => between(data, d)))].map(literal).join(" ")})`]),
    ...(own.length === 0 && !cwdInData ? [] : [`(allow file-write* ${[...own, ...(cwdInData ? [cwd] : [])].map(subpath).join(" ")})`]),

    // What git would run or obey later, outside the fence, and swapping the folder that holds it.
    ...work.map((d) => `(deny file-write-unlink ${literal(d)} ${literal(join(d, ".git"))} ${say})`),
    ...(git === undefined
      ? []
      : [
          `(deny file-write* ${literal(join(git.top, ".git"))} ${["hooks", "modules"].map((d) => subpath(join(git.common, d))).join(" ")} ${literal(join(git.common, "commondir"))} ${regex(`^${common}/(worktrees/[^/]+/)?config(\\.worktree)?(\\.lock)?$`)} ${say})`,
          // Rules git obeys and no commit shows, and another folder whose contents it would take as its own.
          `(deny file-write* ${regex(`^${common}/(info/attributes|objects/info/(http-)?alternates)(\\.lock)?$`)} ${say})`,
          `(deny file-write-unlink ${["info", "objects", join("objects", "info")].map((d) => literal(join(git.common, d))).join(" ")} ${say})`,
          // `git worktree add` makes these two; changing the ones of a worktree that is already there would point it at other settings.
          `(deny file-write-data file-write-unlink ${regex(`^${common}/worktrees/[^/]+/(commondir|gitdir)$`)} ${say})`,
          `(deny file-write-unlink ${regex(`^${common}/worktrees(/[^/]+)?$`)} ${say})`,
        ]),
    "",
  ].join("\n");
}

function wrap(command: { readonly command: string; readonly args: readonly string[] }, scope: FenceScope): FencedCommand {
  // `sandbox-exec` replaces itself with the command, so the process id and its group stay the session's.
  return { command: SANDBOX_EXEC, args: ["-p", macosProfile(scope), command.command, ...command.args] };
}

/** Try the fence on a made-up secret: an ordinary command runs, and reading the secret is refused. */
function tryOut(): FenceCheck {
  let dir: string | undefined;
  try {
    dir = mkdtempSync(join(realpathSync(tmpdir()), "studio-fence-check-"));
    writeFileSync(join(dir, "secret"), "made-up");
    const scope: FenceScope = { tag: "studio-fence-check", cwd: "/", homeDir: join(dir, "home"), dataDir: dir, tmpDir: join(dir, "none"), apiPort: undefined, readOnly: [], readWrite: [] };
    const at = (script: string): { readonly status: number | null; readonly out: string } => {
      const w = wrap({ command: "/bin/sh", args: ["-c", script] }, scope);
      const r = spawnSync(w.command, w.args, { encoding: "utf8", timeout: CHECK_TIMEOUT_MS, stdio: ["ignore", "pipe", "ignore"], env: { PATH: "/usr/bin:/bin" } });
      return { status: r.status, out: r.stdout ?? "" };
    };
    const plain = at("echo runs");
    if (plain.status !== 0 || plain.out.trim() !== "runs") return { ok: false, reason: "macOS did not start a command inside it" };
    const read = at(`/bin/cat "${join(dir, "secret")}"`);
    if (read.status === 0 || read.out.includes("made-up")) return { ok: false, reason: "macOS did not hold it: a made-up secret could be read" };
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  } finally {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
}

/** Whether noting stays out of the way here: a made-up secret can still be read, and the programs macOS is strict about still start. */
function tryNote(): boolean {
  let dir: string | undefined;
  try {
    dir = mkdtempSync(join(realpathSync(tmpdir()), "studio-fence-check-"));
    writeFileSync(join(dir, "secret"), "made-up");
    const scope: FenceScope = { tag: "studio-fence-check", cwd: "/", homeDir: join(dir, "home"), dataDir: dir, tmpDir: join(dir, "none"), apiPort: undefined, readOnly: [], readWrite: [] };
    const script = `/bin/cat "${join(dir, "secret")}" && /bin/ps -p $$ >/dev/null && ${SANDBOX_EXEC} -p '(version 1)(allow default)' /bin/echo nested`;
    const r = spawnSync(SANDBOX_EXEC, ["-p", noteProfile(scope), "/bin/sh", "-c", script], { encoding: "utf8", timeout: CHECK_TIMEOUT_MS, stdio: ["ignore", "pipe", "ignore"], env: { PATH: "/usr/bin:/bin" } });
    return r.status === 0 && (r.stdout ?? "") === "made-upnested\n";
  } catch {
    return false;
  } finally {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
}

/** Every note under `prefix`, for as long as the kernel wants them. The listener ends by itself, so it is started again. */
function follow(prefix: string, onNote: (tag: string, note: FenceNote) => void): () => void {
  let stopped = false;
  let child: ReturnType<typeof spawn> | undefined;
  let again: NodeJS.Timeout | undefined;
  const kill = (): void => void child?.kill("SIGKILL");
  const start = (): void => {
    let rest = "";
    child = spawn("/usr/bin/log", ["stream", "--style", "ndjson", "--timeout", LISTEN_LIMIT, "--predicate", `processID == 0 AND sender == "Sandbox" AND eventMessage CONTAINS "${prefix}"`], { stdio: ["ignore", "pipe", "ignore"] });
    child.on("error", () => undefined);
    child.stdout?.on("data", (d: Buffer) => {
      const rows = (rest + d.toString("utf8")).split("\n");
      rest = (rows.pop() ?? "").slice(-MAX_HEARD_BYTES);
      for (const row of rows) {
        const heard = noteFrom(row, prefix);
        if (heard !== undefined) onNote(heard.tag, heard.note);
      }
    });
    child.once("close", () => {
      if (stopped) return;
      again = setTimeout(start, FOLLOW_AGAIN_MS);
      again.unref();
    });
  };
  start();
  process.once("exit", kill);
  return () => {
    stopped = true;
    clearTimeout(again);
    kill();
    process.off("exit", kill);
  };
}

/** macOS only says what it refused while it happens (nothing is kept), so this listens for as long as the session runs. */
function listen(tag: string): FenceListener {
  let heard = "";
  let child: ReturnType<typeof spawn> | undefined;
  const kill = (): void => void child?.kill("SIGKILL");
  try {
    child = spawn("/usr/bin/log", ["stream", "--style", "ndjson", "--timeout", LISTEN_LIMIT, "--predicate", `processID == 0 AND sender == "Sandbox" AND eventMessage CONTAINS "${tag}"`], { stdio: ["ignore", "pipe", "ignore"] });
    child.on("error", () => undefined);
    child.stdout?.on("data", (d: Buffer) => {
      if (heard.length < MAX_HEARD_BYTES) heard += d.toString("utf8");
    });
    process.once("exit", kill);
  } catch {
    child = undefined;
  }
  return {
    async stop() {
      await new Promise((resolve) => setTimeout(resolve, LISTEN_TAIL_MS));
      kill();
      process.off("exit", kill);
      return refusalsFrom(heard, tag);
    },
  };
}

export function macosFence(): Fence {
  // Once per kernel start: it can't change while the kernel runs, and a failure is tried again.
  let good: FenceCheck | undefined;
  let mayNote: boolean | undefined;
  return {
    check: () => {
      if (good !== undefined) return good;
      const result = tryOut();
      if (result.ok) good = result;
      return result;
    },
    wrap,
    listen,
    note: (command, scope) => {
      mayNote ??= tryNote();
      return mayNote ? { command: SANDBOX_EXEC, args: ["-p", noteProfile(scope), command.command, ...command.args] } : undefined;
    },
    follow,
  };
}
