// The kernel's folder in Studio's Linux, changed from Windows. Everything goes through `wsl.exe` as root. The scripts come
// from this app and not from Linux, because the one in Linux may be an older one.
//
//   /opt/studio          the kernel in use, and its few helpers. Nothing of the owner's is in it.
//   /opt/studio-update   the new one, until it is in use
//   /opt/studio.old      the old one, until the new one has started
//
// The projects are never touched. In the kernel's own data only the database is copied, because a new kernel may change
// it in a way the old one can't read, and that part runs as the kernel's user.
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { STUDIO_LINUX, WSL_ENV, wslExe } from "../keeper/windows";
import { LINUX_FILE } from "../setup/windows";
import type { KernelFolder } from "./update";

/** Beside `LINUX_FILE`: its checksum, and which build of the kernel is in it. `scripts/package-windows.mjs` writes it. */
export const LINUX_ABOUT = "studio-linux.json";
const STALLED_MS = 180_000;
export const SCRIPT_WITHIN_MS = 300_000;
const SUM = /^[0-9a-f]{64}$/;

export interface CameWith {
  readonly sha256: string;
  readonly build: string;
}

/** What came with this Studio, or `undefined` when there is nothing to offer. */
export async function cameWith(resources: string): Promise<CameWith | undefined> {
  try {
    const m = JSON.parse(await readFile(join(resources, LINUX_ABOUT), "utf8")) as Partial<CameWith> | null;
    return typeof m?.sha256 === "string" && SUM.test(m.sha256) && typeof m.build === "string" && SUM.test(m.build) ? { sha256: m.sha256, build: m.build } : undefined;
  } catch {
    return undefined;
  }
}

/** Waits until no kernel is left: one that was given up may still be closing its database, or be starting, as root, in `views`. */
const NO_KERNEL = `
for i in $(seq 40); do
  pgrep -u root,studio -f 'kernel/dist/daemon.js --host-pipe' >/dev/null || break
  [ "$i" -lt 40 ] || pkill -KILL -u root,studio -f 'kernel/dist/daemon.js --host-pipe' || true
  sleep 0.5
done`;

/** The \`claude\` command is a link into Studio's folder, for a build that has the tool. */
const LINK = `
tool=$(ls -d /opt/studio/kernel/node_modules/@anthropic-ai/claude-agent-sdk-linux-*/claude 2>/dev/null | head -n 1)
[ -z "$tool" ] || ln -sfn "$tool" /usr/local/bin/claude`;

const DATA = "cd ~/.loomwright-studio 2>/dev/null || exit 0";

export const SWAP = `set -e
${NO_KERNEL}
/opt/studio/closed studio bash -c 'set -e; ${DATA}
  rm -rf before-update; mkdir before-update
  for f in studio.db studio.db-wal studio.db-shm; do [ ! -e "$f" ] || cp -a "$f" before-update/; done
  touch before-update/whole' </dev/null
sync
mv /opt/studio /opt/studio.old
mv /opt/studio-update/opt/studio /opt/studio
${LINK}
sync`;

/** May be cut off anywhere and run again: what it needs goes last. */
export const BACK = `set -e
${NO_KERNEL}
closed=/opt/studio.old/closed; [ -e "$closed" ] || closed=/opt/studio/closed
"$closed" studio bash -c 'set -e; ${DATA}
  [ -e before-update/whole ] || exit 0
  rm -f studio.db studio.db-wal studio.db-shm
  for f in before-update/studio.db*; do [ ! -e "$f" ] || cp -a "$f" .; done' </dev/null
if [ -d /opt/studio.old ]; then
  rm -rf /opt/studio-update
  [ ! -d /opt/studio ] || mv /opt/studio /opt/studio-update
  mv /opt/studio.old /opt/studio
fi
${LINK}
sync`;

export const CLEAN = `set -e
rm -rf /opt/studio-update /opt/studio.old
/opt/studio/closed studio bash -c '${DATA}; rm -rf before-update' </dev/null`;

const NEW = "/opt/studio-update/opt/studio";
const TOOL = "kernel/node_modules/@anthropic-ai/claude-agent-sdk-linux-*/claude";
/** Fails when the kernel in use has the Claude tool and the new one doesn't: it would start, and no session could. */
export const KEEPS_CLAUDE = `ls /opt/studio/${TOOL} >/dev/null 2>&1 || exit 0
ls ${NEW}/${TOOL} >/dev/null 2>&1`;
const asRoot = (...command: string[]): string[] => ["-d", STUDIO_LINUX, "-u", "root", "--cd", "/", "--exec", ...command];

/** Runs a program in Linux, with `input` as what it reads. `null`: it didn't start, or was ended. */
function run(command: readonly string[], input = "", within = SCRIPT_WITHIN_MS): Promise<{ readonly code: number | null; readonly out: string }> {
  return new Promise((done) => {
    const child = execFile(wslExe(), asRoot(...command), { encoding: "utf8", timeout: within, windowsHide: true, env: { ...process.env, ...WSL_ENV } }, (err, stdout) => {
      done({ code: err === null ? 0 : typeof err.code === "number" ? err.code : null, out: stdout.trim() });
    });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input);
  });
}
/** The script goes in as text to read, so nothing between here and Linux changes a sign in it. */
const script = async (text: string): Promise<boolean> => (await run(["/bin/bash", "-s"], `${text}\n`)).code === 0;

async function sumOf(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const part of createReadStream(file)) hash.update(part as Buffer);
  return hash.digest("hex");
}

/** Feeds the file to `tar` in Linux, which takes only Studio's own folder out of it. */
async function unpack(file: string, progress: (percent: number) => void, stopped: () => boolean): Promise<boolean> {
  const { size } = await stat(file);
  const child = spawn(wslExe(), asRoot("/bin/tar", "-xzp", "--numeric-owner", "-C", "/opt/studio-update", "./opt/studio"), { stdio: ["pipe", "ignore", "ignore"], windowsHide: true, env: { ...process.env, ...WSL_ENV } });
  const ended = new Promise<number | null>((done) => {
    child.once("error", () => done(null));
    child.once("close", done);
  });
  const stop = (): void => void child.kill();
  let timer = setTimeout(stop, STALLED_MS);
  let fed = 0;
  const source = createReadStream(file);
  source.on("data", (part) => {
    fed += part.length;
    clearTimeout(timer);
    timer = setTimeout(stop, STALLED_MS);
    progress((fed / size) * 100);
    if (stopped()) stop();
  });
  try {
    const [code] = await Promise.all([ended, pipeline(source, child.stdin).catch(() => undefined)]);
    return code === 0;
  } finally {
    clearTimeout(timer);
    source.destroy();
  }
}

export function kernelFolder(resources: string, came: CameWith): KernelFolder {
  const file = join(resources, LINUX_FILE);
  return {
    async build() {
      const { code, out } = await run(["/bin/cat", "/opt/studio/build"], "", 60_000);
      return code === 0 ? out : code === 1 ? "" : undefined;
    },
    async copy(progress, stopped) {
      try {
        if ((await sumOf(file)) !== came.sha256) return "damaged";
        if (!(await script(`${CLEAN}\nmkdir /opt/studio-update`)) || !(await unpack(file, progress, stopped))) return "failed";
        if (!(await script(`[ "$(cat ${NEW}/build)" = ${came.build} ] && [ -x ${NEW}/start ]`))) return "damaged";
        return (await script(KEEPS_CLAUDE)) ? "ok" : "no_claude";
      } catch {
        return "failed";
      }
    },
    swap: () => script(SWAP),
    back: () => script(BACK),
    clean: () => script(CLEAN),
  };
}
