import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { KERNEL_LOOKS, execWith } from "../src/health/sample.js";
import type { ExecOptions } from "../src/health/sample.js";
import { asWork, execWork, execWorkSync, killArgs, programAt, signalWork, spawnWork, useProjectBox, runsOwn } from "../src/sessions/work-user.js";
import type { ProjectBox, SignalDeps } from "../src/sessions/work-user.js";

const failed = (code: string): Error => Object.assign(new Error(code), { code });

/** A computer whose `kill` answers `answers` in turn: an error's code, or "sent". */
function computer(answers: string[], more: Partial<SignalDeps> = {}): { readonly deps: SignalDeps; readonly log: string[] } {
  const log: string[] = [];
  return {
    log,
    deps: {
      kill: (pid, signal) => {
        log.push(`kernel ${pid} ${signal}`);
        const answer = answers.shift() ?? "sent";
        if (answer !== "sent") throw failed(answer);
      },
      hasStarter: () => true,
      killAsWork: (pid, signal) => void log.push(`sessions' user ${pid} ${signal}`),
      ...more,
    },
  };
}

describe("signalWork", () => {
  it("sends the signal itself when it may", () => {
    const { deps, log } = computer([]);
    signalWork(-40, "SIGKILL", deps);
    expect(log).toEqual(["kernel -40 SIGKILL"]);
  });

  it("sends it as the sessions' user when the kernel may not", () => {
    const { deps, log } = computer(["EPERM"]);
    signalWork(-40, "SIGKILL", deps);
    expect(log).toEqual(["kernel -40 SIGKILL", "sessions' user -40 SIGKILL"]);
  });

  it("never asks the starter about a process that is gone", () => {
    const { deps, log } = computer(["ESRCH"]);
    expect(() => signalWork(-40, "SIGKILL", deps)).toThrow("ESRCH");
    expect(log).toHaveLength(1);
  });

  it("keeps the refusal where there is no second user", () => {
    const { deps, log } = computer(["EPERM"], { hasStarter: () => false });
    expect(() => signalWork(-40, "SIGKILL", deps)).toThrow("EPERM");
    expect(log).toHaveLength(1);
  });

  const cannot = { killAsWork: () => { throw new Error("status 1"); } };
  it("says it is gone when it ended before the second try", () => {
    expect(() => signalWork(-40, "SIGKILL", computer(["EPERM", "ESRCH"], cannot).deps)).toThrow("ESRCH");
  });

  it("says it was refused when it is still there, so a stop never counts as done", () => {
    expect(() => signalWork(-40, "SIGKILL", computer(["EPERM", "EPERM"], cannot).deps)).toThrow("EPERM");
    expect(() => signalWork(-40, "SIGKILL", computer(["EPERM", "sent"], cannot).deps)).toThrow("EPERM");
  });

  it("stops a real process of the kernel's own", async () => {
    const child = spawn("/bin/sleep", ["60"], { detached: true, stdio: "ignore" });
    signalWork(-(child.pid as number), "SIGKILL");
    expect((await once(child, "exit"))[1]).toBe("SIGKILL");
  });
});

describe("with a starter", () => {
  let dir: string;
  let starter: string;
  // It says it was used and becomes the command, as the real one does. On a Mac `timeout` may be missing.
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "work-user-"));
    starter = join(dir, "as-work");
    writeFileSync(starter, `#!/bin/bash\nexport THROUGH=starter\nif [ "$1" = timeout ]; then limit=$3; shift 3; "$@" <&0 & c=$!; { sleep "$limit"; kill $c; } >/dev/null 2>&1 & w=$!; wait $c; r=$?; kill $w 2>/dev/null; [ $r = 143 ] && exit 124; exit $r; fi\nexec "$@"\n`);
    chmodSync(starter, 0o755);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const SHOW = ["-c", 'echo "$THROUGH ${ANTHROPIC_API_KEY-none} ${GH_TOKEN-none} $KEPT"'];
  const env = { ...process.env, ANTHROPIC_API_KEY: "made-up", GH_TOKEN: "made-up", KEPT: "kept" };

  it("runs the command through it, and passes on none of the kernel's credentials", async () => {
    const out = await new Promise<string>((done) => void execWork("/bin/bash", SHOW, { env, encoding: "utf8" }, (_err, stdout) => done(stdout), starter));
    expect(out.trim()).toBe("starter none none kept");
    expect(execWorkSync("/bin/bash", SHOW, { env, encoding: "utf8", timeout: 5_000 }, starter).trim()).toBe("starter none none kept");
    const child = spawnWork("/bin/bash", SHOW, { env, stdio: ["ignore", "pipe", "ignore"] }, starter);
    let text = "";
    child.stdout?.on("data", (d: Buffer) => (text += d.toString()));
    await once(child, "close");
    expect(text.trim()).toBe("starter none none kept");
  });

  it("a run's own key crosses with what is started for its lanes, and no other", () => {
    const key = (env: NodeJS.ProcessEnv): string => execWorkSync("/bin/bash", ["-c", 'echo "${ANTHROPIC_API_KEY-none}"'], { encoding: "utf8", timeout: 5_000, env }, starter).trim();
    const env = { PATH: process.env["PATH"], ANTHROPIC_API_KEY: "made-up" };
    expect([key(env), key(runsOwn(env, starter)), key({ ...runsOwn(env, starter), MORE: "1" })]).toEqual(["none", "made-up", "made-up"]);
    // Where there is no other user, nothing is marked.
    expect(runsOwn(env, undefined)).toBe(env);
  });

  it("launches a session through it, with file 3 only for a key", () => {
    expect(asWork("/opt/cli", ["-p"], true, "/s")).toEqual({ command: "/s", args: ["--key", "/opt/cli", "-p"] });
    expect(asWork("/bin/bash", ["-c", "x"], false, "/s")).toEqual({ command: "/s", args: ["/bin/bash", "-c", "x"] });
    expect(asWork("/opt/cli", ["-p"], true, undefined)).toEqual({ command: "/opt/cli", args: ["-p"] });
  });

  it("answers and fails as Node's own calls do", () => {
    const fail = (): string => execWorkSync("/bin/bash", ["-c", "echo said; exit 7"], { encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "ignore"] }, starter);
    expect(fail).toThrow(expect.objectContaining({ status: 7, stdout: "said\n" }) as Error);
    expect(execWorkSync("/bin/cat", [], { encoding: "utf8", timeout: 5_000, input: "in" }, starter)).toBe("in");
  });

  it("keeps the time limit", () => {
    const slow = (): string => execWorkSync("/bin/sleep", ["30"], { encoding: "utf8", timeout: 300 }, starter);
    expect(slow).toThrow(expect.objectContaining({ code: "ETIMEDOUT", signal: "SIGTERM" }) as Error);
  });

  it("ends a slow command, by `kill` or at Node's own limit", async () => {
    const child = spawnWork("/bin/sleep", ["30"], { stdio: "ignore" }, starter);
    expect(child.kill("SIGKILL")).toBe(true);
    expect((await once(child, "exit"))[1]).toBe("SIGKILL");
    expect(child.kill("SIGKILL")).toBe(false);
    const err = await new Promise((done) => void execWork("/bin/sleep", ["30"], { encoding: "utf8", timeout: 200 }, (e) => done(e), starter));
    expect(err).toMatchObject({ killed: true, signal: "SIGTERM" });
  });

  it("the command it sends a signal with reaches a whole group", async () => {
    const child = spawn("/bin/bash", ["-c", "sleep 60 & wait"], { detached: true, stdio: "ignore" });
    const [file, ...args] = killArgs(-(child.pid as number), "SIGKILL") as [string, ...string[]];
    execWorkSync(file, args, { stdio: "ignore", timeout: 5_000 }, starter);
    expect((await once(child, "exit"))[1]).toBe("SIGKILL");
  });
});

describe("System health's runner", () => {
  it("runs only what looks and starts nothing as the kernel; everything else, and a look that asks for it, as the sessions' user", async () => {
    const dir = mkdtempSync(join(tmpdir(), "runner-"));
    try {
      const starter = join(dir, "starter");
      writeFileSync(starter, '#!/bin/bash\necho "as sessions: $*"\n', { mode: 0o755 });
      const run = async (file: string, options?: ExecOptions): Promise<string> => (await execWith(file, ["-x"], { cwd: dir, ...options }, starter)).stdout.trim();
      for (const file of ["/usr/bin/git", "/opt/homebrew/bin/git", "/bin/bash", "/usr/bin/node", "/tmp/ps"]) expect(await run(file)).toBe(`as sessions: ${file} -x`);
      expect(await run("/bin/ps", { asSessions: true })).toBe("as sessions: /bin/ps -x");
      expect(await run("/bin/ps")).not.toContain("as sessions");
      expect([...KERNEL_LOOKS].map((f) => basename(f)).filter((n) => /git|gh|sh|node|npm|docker|env|find/.test(n))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("in a project's box (D321)", () => {
  const calls: { file: string; cwd: string }[] = [];
  const box: ProjectBox = {
    mode: () => "box",
    number: () => undefined,
    seen: (place) => place,
    wrap: (c, at) => {
      if (at.cwd === "/nowhere") return undefined;
      if (at.cwd === "/refused") throw new Error("no box could be made");
      calls.push({ file: c.command, cwd: at.cwd });
      return { command: "/bin/echo", args: ["boxed", c.command, ...c.args] };
    },
  };
  let dir: string;
  let starter: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "work-box-"));
    starter = join(dir, "as-work");
    writeFileSync(starter, '#!/bin/bash\nexec "$@"\n');
    chmodSync(starter, 0o755);
    // The time limit of Linux, which a Mac doesn't have.
    writeFileSync(join(dir, "timeout"), '#!/bin/bash\nshift 2\nexec "$@"\n');
    chmodSync(join(dir, "timeout"), 0o755);
    useProjectBox(box);
  });
  afterAll(() => {
    useProjectBox(undefined);
    rmSync(dir, { recursive: true, force: true });
  });

  it("starts what the kernel runs there, by the folder git is told or the one it starts in", () => {
    const env = { PATH: `${dir}:/usr/bin:/bin` };
    expect(execWorkSync("git", ["-C", "/project", "status"], { env, timeout: 5_000, encoding: "utf8" }, starter).trim()).toBe("boxed git -C /project status");
    expect(execWorkSync("/bin/echo", ["plain"], { env, cwd: dir, timeout: 5_000, encoding: "utf8" }, starter).trim()).toBe("boxed /bin/echo plain");
    expect(calls).toEqual([{ file: "git", cwd: "/project" }, { file: "/bin/echo", cwd: dir }]);
    expect(execWorkSync("/bin/echo", ["-C", "/nowhere"], { env, timeout: 5_000, encoding: "utf8" }, starter).trim()).toBe("-C /nowhere");
  });

  it("starts nothing when the box can't be made", async () => {
    expect(() => execWorkSync("git", ["-C", "/refused", "status"], { timeout: 5_000 }, starter)).toThrow(/no box/);
    const child = spawnWork("git", ["-C", "/refused", "status"], {}, starter);
    expect(String((await once(child, "error"))[0])).toMatch(/no box/);
    // The one that answers later says it there, as when a program is missing.
    const said = await new Promise((done) => void execWork("git", ["-C", "/refused", "status"], { encoding: "utf8" }, (err) => done(err?.message), starter));
    expect(said).toBe("no box could be made");
  });

  it("names a program by the box's number, and by its own where there are no boxes", () => {
    expect(programAt("/project", 7)).toBeUndefined();
    useProjectBox(undefined);
    expect(programAt("/project", 7)).toBe(7);
    useProjectBox(box);
  });
});

describe("the kernel's own git, gh and bash", () => {
  // Each of these stays in a folder no session can write. A new one belongs in `work-user.ts`, or here with its reason.
  const OWN = [
    "fence/linux.ts", // the fence's own try of Studio's port
    "loomwright/gate-catalog.ts", // Loomwright's own script, in Loomwright's own folder
    "loomwright/meta-mirror.ts", // the kernel's own repository
    "loomwright/published-release.ts", // a new repository each time, in the data folder's `config`: no session has it, and git reads no settings or hooks from elsewhere
    "loomwright/ready-check.ts", // `ls-remote` of a URL, outside any repository
    "loomwright/ready-pull.ts", // the kernel's side of a Pull
  ];
  it("run in no project", () => {
    const src = new URL("../src/", import.meta.url).pathname;
    const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith(".ts"));
    const direct = files.filter((f) => /\b(?:execFile|execFileSync|spawn|spawnSync)\(\s*"(?:[\w/]*\/)?(?:git|gh|bash|sh)"/.test(readFileSync(join(src, f), "utf8")));
    expect(direct.sort()).toEqual([...OWN, "sessions/work-user.ts"].sort());
  });
});
