// What the checks of Studio's Linux share: commands with a limit, a stand-in for the Windows side of the kernel's pipe,
// and asking the kernel for its status. For CI machines only. No real key and no model.
//
// WSL can hang, and a program that hangs can keep this one's output open after it was ended. So every step says when it
// starts, has its own limit, and is given up on without waiting for it; at the end everything left is ended.
import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

const live = new Set();

export function start(command, args, stdio) {
  const child = spawn(command, args, { stdio, windowsHide: true });
  live.add(child);
  child.once("exit", () => live.delete(child));
  child.stdin?.on("error", () => undefined);
  return child;
}

/** Ends every program still running, and on Windows what it started. */
export function endAll() {
  for (const child of live) {
    if (process.platform === "win32") spawnSync("taskkill.exe", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore", timeout: 10_000 });
    else child.kill("SIGKILL");
  }
}

export class TooLong extends Error {}

/** One step: `work`'s answer, or `TooLong` after `seconds`, whatever `work` still waits for. */
export async function step(what, seconds, work) {
  const started = Date.now();
  console.log(`start: ${what} (at most ${seconds} s)`);
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new TooLong(`"${what}" was still running after ${seconds} s`)), seconds * 1000);
  });
  try {
    const answer = await Promise.race([work(), late]);
    console.log(`ok: ${what} (${Math.round((Date.now() - started) / 1000)} s)`);
    return answer;
  } finally {
    clearTimeout(timer);
  }
}

/** Runs a command to its end and gives what it printed. Throws when its status is not one of `fine`. */
export function finish(command, args, { input = "", fine = [0] } = {}) {
  return new Promise((resolve, reject) => {
    const child = start(command, args, ["pipe", "pipe", "pipe"]);
    let out = "";
    let all = "";
    child.stdout.on("data", (c) => {
      out += c;
      all += c;
    });
    child.stderr.on("data", (c) => (all += c));
    child.once("error", reject);
    child.once("close", (status) => (fine.includes(status) ? resolve(out.trim()) : reject(new Error(`${command} ended with ${status}\n${all.slice(-3000)}`))));
    child.stdin.end(input);
  });
}

/**
 * Brings the Linux in `file` into WSL2 as `name`, with its disk under `dir`, and runs one command in it. Windows' own
 * part can hang, so it gets one more try, which stops every Linux: call it before anything runs that matters.
 */
export async function bringIn(name, file, dir) {
  const once = async (disk) => {
    await finish("wsl.exe", ["--import", name, join(dir, `${name}-${disk}`), file, "--version", "2"]);
    await finish("wsl.exe", ["-d", name, "-u", "root", "--cd", "/", "--", "true"]);
  };
  try {
    await step(`bring in ${name}`, 150, () => once("disk"));
  } catch (err) {
    if (!(err instanceof TooLong)) throw err;
    console.log(`${err.message}: trying once more`);
    endAll();
    await step("clear away the first try", 60, async () => {
      await finish("wsl.exe", ["--shutdown"]);
      await finish("wsl.exe", ["--unregister", name]).catch(() => undefined);
    });
    await step(`bring in ${name} again`, 150, () => once("disk2"));
  }
}

/** The status code of `GET /status`, or null when nothing answers. */
export async function ask(port, token) {
  try {
    return (await fetch(`http://127.0.0.1:${port}/status`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) })).status;
  } catch {
    return null;
  }
}

export function expect(what, got, wanted) {
  if (got !== wanted) throw new Error(`${what}: expected ${wanted}, got ${got}`);
  console.log(`ok: ${what}`);
}

/**
 * Starts the kernel with this program as its host (docs/architecture/host.md): `keys` holds what it saves.
 * `command` starts it, and has to pass stdin and stdout through.
 */
export function startKernel(command, args, keys) {
  const child = start(command, args, ["pipe", "pipe", "inherit"]);
  const ended = new Promise((resolve) => child.once("exit", resolve));
  const tell = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const ready = new Promise((resolve, reject) => {
    void ended.then((status) => reject(new Error(`the kernel ended (${status}) before it was ready`)));
    createInterface({ input: child.stdout }).on("line", (line) => {
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        return reject(new Error("the kernel's pipe carried a line that is not JSON"));
      }
      if (m.type === "hello") tell({ type: "keys", keys: Object.fromEntries(keys) });
      if (m.type === "key-add") keys.set(m.service, m.value);
      if (m.type === "key-delete") keys.delete(m.service);
      if (m.id !== undefined) tell({ type: "done", id: m.id, ok: true });
      if (m.type === "ready") resolve(m.port);
    });
  });
  return { ready, ended, close: () => child.stdin.end() };
}

/** The first answer Windows gets: its way into Linux can open a moment after the kernel is ready. */
export async function firstAnswer(port, token) {
  let answer = null;
  for (const until = Date.now() + 20_000; answer === null && Date.now() < until; await sleep(500)) answer = await ask(port, token);
  return answer;
}
