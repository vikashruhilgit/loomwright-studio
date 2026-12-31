// D317: the hash of a Loomwright version as it was published, to tell whether the installed files are exactly those.
//
// Loomwright is published by its `main` branch on GitHub. So a commit counts when it is on that branch there, and its
// files name the version. What is read is GitHub's own copy, never the one that Claude Code keeps on this computer.
//
// One fetch into an empty bare repository of its own, removed afterwards, in the part of the data folder that no session
// can write (`config`; never `loomwright-state`, which is shared with the sessions' user): a constant address, https only, no prompt, a
// time limit, and none of the owner's git settings, since one of those can point an address somewhere else. The files are
// hashed from git's objects and nothing is written out, so nothing of them can run.
//
// The hash is Loomwright's own `content_hash` (its `docs/result-schemas/config-integrity.md`, "The plugin content hash"):
// one `<sha256>  <path>` line per file, sorted by bytes, hashed. A tree with anything but plain files has no hash here.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

export const LOOMWRIGHT_URL = "https://github.com/vikashruhilgit/loomwright.git";
/** The plugin's folder in that repository, as its marketplace names it. */
export const LOOMWRIGHT_FOLDER = "loomwright";
/** Where the fetch goes, under the data dir. */
export const PUBLISHED_DIR = join("config", "loomwright-published");
/** How far back on `main` the version may be. */
const DEPTH = 50;
export const FETCH_TIMEOUT_MS = 90_000;
const READ_TIMEOUT_MS = 30_000;
/** Longer than every step together. */
const LEFT_AFTER_MS = 60 * 60_000;
const MAX_FILES = 20_000;
const MAX_BYTES = 256 * 1024 * 1024;
const COMMIT_ID = /^[0-9a-f]{40}$/;

export interface PublishedInput {
  readonly dataDir: string;
  /** The commit Claude Code says it installed. Only where to look: it counts once GitHub's `main` has it. */
  readonly commit: string;
  readonly version: string;
  /** Tests only. */
  readonly url?: string;
  readonly allowProtocol?: "file" | "http";
  readonly fetchTimeoutMs?: number;
}

/** The hash of `version` as published at `commit`. Rejects when it isn't there, can't be read, or holds more than plain files. */
export type PublishedHash = (input: PublishedInput) => Promise<string>;

function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith("GIT_") && v !== undefined) env[k] = v;
  return { ...env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
}

/** One git command in a process group of its own: at the limit all of it ends, also the helper that talks to the server. */
function git(dir: string, args: readonly string[], timeoutMs: number, input?: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", [`--git-dir=${dir}`, "-c", "core.hooksPath=/dev/null", "-c", "gc.auto=0", ...args], { cwd: dir, env: gitEnv(), stdio: ["pipe", "pipe", "ignore"], detached: true });
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    const stop = (): void => {
      over = true;
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        // The group is already gone.
      }
      child.stdout.destroy();
    };
    const timer = setTimeout(stop, timeoutMs);
    const end = (code: number | null): void => {
      clearTimeout(timer);
      if (code === 0 && !over) resolve(Buffer.concat(chunks));
      else reject(new Error("git_failed"));
    };
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BYTES) stop();
      else chunks.push(chunk);
    });
    child.on("error", () => end(null));
    child.on("close", end);
    child.stdin.on("error", () => undefined);
    child.stdin.end(input ?? "");
  });
}

/** Folders that a kernel left when it ended in the middle: older than any fetch can take. */
function sweep(root: string): void {
  for (const name of readdirSync(root)) {
    if (!name.startsWith("published-")) continue;
    const path = join(root, name);
    try {
      if (Date.now() - statSync(path).mtimeMs > LEFT_AFTER_MS) rmSync(path, { recursive: true, force: true });
    } catch {
      // Gone already, or not ours to remove.
    }
  }
}

export const publishedHash: PublishedHash = async ({ dataDir, commit, version, url = LOOMWRIGHT_URL, allowProtocol, fetchTimeoutMs = FETCH_TIMEOUT_MS }) => {
  if (!COMMIT_ID.test(commit)) throw new Error("no_commit");
  const root = join(dataDir, PUBLISHED_DIR);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  sweep(root);
  const dir = mkdtempSync(join(root, "published-"));
  try {
    await git(dir, ["init", "--quiet", "--bare", "--template=", dir], READ_TIMEOUT_MS);
    // The last two end a fetch from a server that hangs also when this kernel is gone and its own limit with it.
    const allow = ["-c", "protocol.allow=never", "-c", `protocol.${allowProtocol ?? "https"}.allow=always`, "-c", "http.followRedirects=false", "-c", "http.lowSpeedLimit=1000", "-c", "http.lowSpeedTime=30"];
    await git(dir, [...allow, "fetch", "--quiet", "--no-tags", "--no-recurse-submodules", `--depth=${DEPTH}`, "--", url, "+refs/heads/main:refs/heads/published"], fetchTimeoutMs);
    // Fails for a commit that isn't on it.
    await git(dir, ["merge-base", "--is-ancestor", commit, "refs/heads/published"], READ_TIMEOUT_MS);
    return await hashOf(dir, commit, version);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

async function hashOf(dir: string, commit: string, version: string): Promise<string> {
  const tree = (await git(dir, ["ls-tree", "-r", "-z", `${commit}:${LOOMWRIGHT_FOLDER}`], READ_TIMEOUT_MS)).toString("utf8");
  const files = tree.split("\0").filter((l) => l !== "").map((l) => {
    const m = /^(?:100644|100755) blob ([0-9a-f]{40})\t([^\n\\]+)$/.exec(l);
    if (m === null) throw new Error("not_plain_files");
    return { id: m[1] as string, path: m[2] as string };
  });
  if (files.length === 0 || files.length > MAX_FILES) throw new Error("not_plain_files");
  const out = await git(dir, ["cat-file", "--batch"], READ_TIMEOUT_MS, `${files.map((f) => f.id).join("\n")}\n`);
  let at = 0;
  let named = false;
  const lines = files.map(({ id, path }) => {
    const end = out.indexOf(10, at);
    const head = /^([0-9a-f]{40}) blob (\d+)$/.exec(out.subarray(at, end).toString("latin1"));
    if (head === null || head[1] !== id) throw new Error("git_failed");
    const body = out.subarray(end + 1, end + 1 + Number(head[2]));
    if (body.length !== Number(head[2])) throw new Error("git_failed");
    at = end + 1 + body.length + 1;
    if (path === ".claude-plugin/plugin.json") named = (JSON.parse(body.toString("utf8")) as { version?: unknown }).version === version;
    return Buffer.from(`${createHash("sha256").update(body).digest("hex")}  ${path}\n`);
  });
  if (!named) throw new Error("other_version");
  return createHash("sha256").update(Buffer.concat(lines.sort(Buffer.compare))).digest("hex");
}
