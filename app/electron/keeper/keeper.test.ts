// The keeper's parts, on any computer: a stand-in kernel at the end of real streams, and made-up keys. The whole of it
// runs on GitHub's Windows machine with the real kernel (`scripts/windows-proof/keeper.mjs`).
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { windowsKernelPlace } from "../kernel-place";
import { DOOR_FILENAME, askKeeper, askUpdate, noKeeper, openDoor } from "./door";
import type { KeeperAnswer } from "./door";
import { KEYS_FILENAME, lockSaved, openSavedKeys } from "./keys";
import type { Cipher } from "./keys";
import { openLog } from "./log";
import { createComputerReader, createPowerReader } from "./readings";
import { END_WITHIN_MS, READY_WITHIN_MS, REST_ANSWER_MS, START_EVERY_MS, createKernelRun } from "./run";
import type { KernelProcess, RunDeps } from "./run";
import { ALREADY_KEPT, orSay, sayHowItGoes } from "./start";
import { GONE_FOR_MS, KEPT_MS, LOOK_EVERY_MS, STEADY_MS, UNSURE_MS, WAITS_MS, createKeeperWatch, whyNotNow } from "./watch";
import { installerIn, kernelAnswers, linuxIn } from "./windows";

let dir: string;
let logged: string[];
const log = (line: string): void => void logged.push(line);
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "keeper-"));
  logged = [];
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

/** Turns the value around, so a value in the clear would be seen. */
const cipher: Cipher = {
  encrypt: (v) => Buffer.from([...v].reverse().join("")),
  decrypt: (b) => {
    if (b.toString() === "broken") throw new Error("no");
    return [...b.toString()].reverse().join("");
  },
};
const file = (): string => join(dir, KEYS_FILENAME);

describe("the saved keys", () => {
  it("are kept encrypted, and are there after a new start", async () => {
    const keys = await openSavedKeys(dir, cipher, log);
    expect(await Promise.all([keys.set("one", "made-up-1"), keys.set("two", "made-up-2"), keys.set("one", undefined)])).toEqual([true, true, true]);
    expect(readFileSync(file(), "utf8")).not.toContain("made-up");
    expect((await openSavedKeys(dir, cipher, log)).all()).toEqual({ two: "made-up-2" });
  });

  it("a key that can't be decrypted is named, stays in the file, and can be entered again", async () => {
    const broken = Buffer.from("broken").toString("base64");
    writeFileSync(file(), JSON.stringify({ keys: { bad: broken } }));
    const keys = await openSavedKeys(dir, cipher, log);
    expect(keys.all()).toEqual({});
    expect(logged.join()).toContain('"bad"');
    await keys.set("good", "made-up");
    expect(readFileSync(file(), "utf8")).toContain(broken);
    await keys.set("bad", "made-up-new");
    expect((await openSavedKeys(dir, cipher, log)).all()).toEqual({ bad: "made-up-new", good: "made-up" });
  });

  it("a damaged file is kept beside the new one", async () => {
    writeFileSync(file(), "{ half");
    const keys = await openSavedKeys(dir, cipher, log);
    expect(keys.all()).toEqual({});
    expect(readFileSync(join(dir, "keys.damaged.json"), "utf8")).toBe("{ half");
  });

  it("a file that can't be read is an error, never an empty list", async () => {
    await import("node:fs").then((fs) => fs.mkdirSync(file()));
    await expect(openSavedKeys(dir, cipher, log)).rejects.toThrow("can't be read");
  });

  it("waits for the lock as long as it takes, says so once, and goes on when it is there", async () => {
    const state = join(dir, "Local State");
    const texts = ["{ half", "null", "{}", '{"os_crypt":{}}', '{"os_crypt":{"encrypted_key":""}}'];
    const late = vi.fn();
    let waits = 0;
    await lockSaved(dir, false, late, async () => {
      waits += 1;
      const text = texts[waits];
      if (text !== undefined) writeFileSync(state, text);
      if (waits === 149) expect(late).not.toHaveBeenCalled();
      if (waits === 1000) writeFileSync(state, '{"os_crypt":{"encrypted_key":"made-up"}}');
    });
    expect(waits).toBe(1000);
    expect(late).toHaveBeenCalledTimes(1);
    // Later starts find it there.
    await lockSaved(dir, false, late, () => Promise.reject(new Error("waited")));
  });

  it("when no saved key opens, it gives a new lock time to be written, and leaves the file as it is", async () => {
    const text = JSON.stringify({ keys: { one: Buffer.from("broken").toString("base64"), two: Buffer.from("broken").toString("base64") } });
    writeFileSync(file(), text);
    writeFileSync(join(dir, "Local State"), '{"os_crypt":{"encrypted_key":"the old one"}}');
    const keys = await openSavedKeys(dir, cipher, log);
    expect(keys.lost).toBe(true);
    const waited: number[] = [];
    await lockSaved(dir, keys.lost, () => undefined, async (ms) => waited.push(ms));
    expect(waited).toEqual([15_000]);
    expect(readFileSync(file(), "utf8")).toBe(text);
    // What is saved then doesn't touch the others.
    await keys.set("three", "made-up");
    const after = (JSON.parse(readFileSync(file(), "utf8")) as { keys: Record<string, string> }).keys;
    expect(after).toMatchObject((JSON.parse(text) as { keys: Record<string, string> }).keys);
    expect((await openSavedKeys(dir, cipher, log)).lost).toBe(false);
  });

  it("says no when a key can't be saved, and goes on without it", async () => {
    const keys = await openSavedKeys(dir, { ...cipher, encrypt: () => { throw new Error("made-up"); } }, log);
    expect(await keys.set("one", "made-up")).toBe(false);
    expect(keys.get("one")).toBeUndefined();
    expect(logged.join()).not.toContain("made-up");
  });
});

class FakeKernel implements KernelProcess {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  killed = false;
  readonly heard: Record<string, unknown>[] = [];
  readonly #on = new Map<string, (status: number | null) => void>();
  constructor() {
    this.stdin.on("data", (data: Buffer) => {
      for (const line of data.toString().split("\n").filter(Boolean)) this.heard.push(JSON.parse(line) as Record<string, unknown>);
    });
  }
  once(event: string, listener: (status: number | null) => void): this {
    this.#on.set(event, listener);
    return this;
  }
  kill(): void {
    this.killed = true;
  }
  say(...messages: unknown[]): void {
    for (const m of messages) this.stdout.write(`${typeof m === "string" ? m : JSON.stringify(m)}\n`);
  }
  end(status: number | null): void {
    this.#on.get("close")?.(status);
  }
  of(type: string): Record<string, unknown>[] {
    return this.heard.filter((m) => m.type === type);
  }
}

describe("the kernel's life", () => {
  const HELLO = { type: "hello", version: 1 };
  const READY = { type: "ready", port: 4321, pid: 7 };
  let kernels: FakeKernel[];
  let awake: boolean[];
  let saved: Map<string, string>;

  const run = (over: Partial<RunDeps> = {}) => {
    kernels = [];
    awake = [];
    saved = new Map([["made-up-service", "made-up-value"]]);
    vi.useFakeTimers();
    return createKernelRun({
      start: () => {
        const kernel = new FakeKernel();
        kernels.push(kernel);
        return kernel;
      },
      keys: {
        lost: false,
        all: () => Object.fromEntries(saved),
        get: (service) => saved.get(service),
        set: async (service, value) => {
          if (service === "refused") return false;
          if (value === undefined) saved.delete(service);
          else saved.set(service, value);
          return true;
        },
      },
      answers: async () => true,
      notice: async ({ title }) => title === "shown",
      awake: (on) => {
        awake.push(on);
        return true;
      },
      power: async () => ({ plugged_in: true }),
      computer: async () => ({ memory_total_mb: 1 }),
      output: () => undefined,
      log,
      ...over,
    });
  };
  const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(1);
  const newest = (): FakeKernel => kernels.at(-1) as FakeKernel;
  const started = async (kernelRun: ReturnType<typeof run>): Promise<void> => {
    kernelRun.begin();
    newest().say(HELLO, READY);
    await settle();
  };

  it("gives the keys when asked, then the readings, and runs once Windows reaches it", async () => {
    const kernelRun = run();
    kernelRun.begin();
    await settle();
    expect(newest().heard).toEqual([]);
    expect(kernelRun.state()).toEqual({ state: "starting" });
    newest().say(HELLO, READY);
    await settle();
    expect(newest().heard).toEqual([{ type: "keys", keys: { "made-up-service": "made-up-value" } }, { type: "power", plugged_in: true }, { type: "computer", memory_total_mb: 1 }]);
    expect(kernelRun.state()).toEqual({ state: "running", port: 4321 });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(newest().of("power")).toHaveLength(3);
    expect(newest().of("computer")).toHaveLength(4);
    kernelRun.powerChanged();
    await settle();
    expect(newest().of("power")).toHaveLength(4);
  });

  it("does what the kernel asks and answers each by its id", async () => {
    await started(run());
    newest().say(
      { type: "key-add", id: 1, service: "new", account: "a", value: "made-up" },
      { type: "key-delete", id: 2, service: "made-up-service" },
      { type: "key-add", id: 3, service: "refused", account: "a", value: "made-up" },
      { type: "notice", id: 4, title: "shown", body: "b", link: "l" },
      { type: "notice", id: 5, title: "not shown", body: "b", link: "l" },
      { type: "awake", id: 6, on: true },
      { type: "something-new", id: 7 },
    );
    await settle();
    expect(newest().of("done").map(({ id, ok }) => [id, ok]).sort()).toEqual([[1, true], [2, true], [3, false], [4, true], [5, false], [6, true], [7, false]]);
    expect(Object.fromEntries(saved)).toEqual({ new: "made-up" });
    expect(awake).toEqual([true]);
  });

  it("starts a kernel that was ended again within a minute, with the keys, and lets the PC sleep meanwhile", async () => {
    const kernelRun = run();
    await started(kernelRun);
    await vi.advanceTimersByTimeAsync(10_000);
    newest().end(137);
    expect(awake).toEqual([false]);
    expect(kernelRun.state()).toEqual({ state: "starting" });
    await vi.advanceTimersByTimeAsync(START_EVERY_MS - 12_000);
    expect(kernels).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(kernels).toHaveLength(2);
    newest().say(HELLO, READY);
    await settle();
    expect(newest().of("keys")).toHaveLength(1);
    expect(kernelRun.state().state).toBe("running");
    // One that ran for longer is back at once.
    await vi.advanceTimersByTimeAsync(START_EVERY_MS);
    newest().end(1);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(kernels).toHaveLength(3);
    expect(kernels[0]?.of("computer").length).toBeLessThan(4);
  });

  it("leaves a kernel ended that says a new start can't help, until Studio is opened", async () => {
    const kernelRun = run();
    await started(kernelRun);
    newest().end(0);
    await vi.advanceTimersByTimeAsync(10 * START_EVERY_MS);
    expect(kernels).toHaveLength(1);
    expect(kernelRun.state()).toEqual({ state: "stopped" });
    kernelRun.begin();
    kernelRun.begin();
    expect(kernels).toHaveLength(2);
  });

  it.each([
    ["was not ready in time", async () => void (await vi.advanceTimersByTimeAsync(READY_WITHIN_MS)), {}],
    ["Windows can't reach the kernel", async () => newest().say(HELLO, READY), { answers: async () => false }],
    ["don't fit together", async () => newest().say({ type: "hello", version: 2 }), {}],
    ["too long", async () => void newest().stdout.write("x".repeat(1024 * 1024 + 1)), {}],
  ])("gives up on a kernel that %s, and starts another", async (why, happen, over) => {
    const kernelRun = run(over);
    kernelRun.begin();
    await happen();
    await settle();
    expect(kernels[0]?.killed).toBe(true);
    expect(logged.join()).toContain(why);
    expect(kernelRun.state()).toEqual({ state: "starting" });
    await vi.advanceTimersByTimeAsync(START_EVERY_MS);
    expect(kernels).toHaveLength(2);
    // What the old one still says changes nothing.
    kernels[0]?.end(0);
    kernels[0]?.say(READY);
    await settle();
    expect(kernelRun.state()).toEqual({ state: "starting" });
  });

  it("a program that can't be started is tried again too", async () => {
    let tries = 0;
    run({ start: () => { tries += 1; throw new Error("made-up"); } }).begin();
    await vi.advanceTimersByTimeAsync(START_EVERY_MS + 1);
    expect(tries).toBe(2);
  });

  it("asks the kernel to hold new sessions back and how many run, and an older one doesn't answer", async () => {
    const kernelRun = run();
    expect(await kernelRun.rest(true)).toBeUndefined();
    await started(kernelRun);
    const asked = kernelRun.rest(true);
    await settle();
    expect(newest().of("rest")).toEqual([{ type: "rest", on: true }]);
    newest().say({ type: "resting", running: 2 });
    expect(await asked).toBe(2);
    const old = kernelRun.rest(true);
    await vi.advanceTimersByTimeAsync(REST_ANSWER_MS);
    expect(await old).toBeUndefined();
    await kernelRun.rest(false);
    await settle();
    expect(newest().of("rest").at(-1)).toEqual({ type: "rest", on: false });
  });

  it("ends the kernel when asked by closing its pipe, and starts no other", async () => {
    const kernelRun = run();
    await started(kernelRun);
    const stopped = kernelRun.stop();
    await settle();
    expect([newest().stdin.writableEnded, newest().killed]).toEqual([true, false]);
    newest().end(0);
    await stopped;
    expect(kernelRun.state()).toEqual({ state: "stopped" });
    // One that waits for its next start is not started either.
    kernelRun.begin();
    newest().end(1);
    await kernelRun.stop();
    await vi.advanceTimersByTimeAsync(2 * START_EVERY_MS);
    expect(kernels).toHaveLength(2);
    // One that doesn't end is ended.
    kernelRun.begin();
    const forced = kernelRun.stop();
    await vi.advanceTimersByTimeAsync(END_WITHIN_MS);
    await forced;
    expect(newest().killed).toBe(true);
  });

  it("tries a kernel once: it runs, or no other is started", async () => {
    const kernelRun = run();
    const good = kernelRun.attempt();
    newest().say(HELLO, READY);
    expect(await good).toBe(true);
    const stopped = kernelRun.stop();
    newest().end(0);
    await stopped;
    expect(kernelRun.fits()).toBe(true);
    const bad = kernelRun.attempt();
    newest().say({ type: "hello", version: 2 });
    expect(await bad).toBe(false);
    expect(kernelRun.fits()).toBe(false);
    await vi.advanceTimersByTimeAsync(2 * START_EVERY_MS);
    expect(kernels).toHaveLength(2);
    expect(kernelRun.state()).toEqual({ state: "stopped" });
  });

  it("logs no line of the kernel's and no key", async () => {
    await started(run());
    newest().say("made-up not json", { type: "made-up" }, { type: "key-add", id: 1, service: 5, value: "made-up" });
    await settle();
    expect(logged).toHaveLength(5);
    expect(logged.join()).not.toContain("made-up");
  });
});

describe("the app's way to the keeper", () => {
  const connectionStateOf = async (from: string): Promise<unknown> => {
    const place = windowsKernelPlace(from);
    const where = await place.where();
    return { where, token: where.state === "found" ? await place.token(where) : undefined };
  };

  it("keeps each port with its own token when two ask at once", async () => {
    const answers: (KeeperAnswer | undefined)[] = [{ state: "running", port: 1, token: "a" }, { state: "running", port: 2, token: "b" }, undefined];
    const place = windowsKernelPlace(dir, async () => answers.shift());
    const [one, two] = await Promise.all([place.where(), place.where(), place.where()]);
    if (one.state !== "found" || two.state !== "found") throw new Error("not found");
    expect([one.port, await place.token(one), two.port, await place.token(two)]).toEqual([1, "a", 2, "b"]);
  });

  it("passes the owner's words about the update on, and answers how it is", async () => {
    const heard: string[] = [];
    const door = await openDoor(dir, (word) => {
      heard.push(word);
      return word === "kernel" ? { state: "stopped" } : { state: "waiting", running: 2 };
    });
    expect(await askKeeper(dir)).toEqual({ state: "stopped" });
    for (const word of ["update", "update start", "update stop"] as const) expect(await askUpdate(dir, word)).toEqual({ state: "waiting", running: 2 });
    expect(heard).toEqual(["kernel", "update", "update start", "update stop"]);
    door.close();
    expect(await askUpdate(dir)).toEqual({ state: "none" });
  });

  it("gives the port and the token, and neither is in the file", async () => {
    let answer: KeeperAnswer = { state: "running", port: 4321, token: "a".repeat(64) };
    const door = await openDoor(dir, () => answer);
    expect(await askKeeper(dir)).toEqual(answer);
    // Only the pipe's name and the code. Both are random, so looking for the port's digits in the text would fail by chance.
    const told = JSON.parse(readFileSync(join(dir, DOOR_FILENAME), "utf8")) as Record<string, string>;
    expect(told).toEqual({ name: expect.stringMatching(process.platform === "win32" ? /^\\\\\.\\pipe\\loomwright-studio-[0-9a-f]{32}$/ : /[/\\][0-9a-f]{8}\.sock$/), code: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(Object.values(told)).not.toContain("a".repeat(64));
    expect(await connectionStateOf(dir)).toEqual({ where: { state: "found", port: 4321 }, token: "a".repeat(64) });
    answer = { state: "starting" };
    expect(await connectionStateOf(dir)).toEqual({ where: { state: "unreachable", reason: "daemon_not_running" }, token: undefined });
    await new Promise((done) => door.close(done));
    expect(await askKeeper(dir)).toBeUndefined();
  });

  it("doesn't take another program's pipe for the keeper's", async () => {
    const door = await openDoor(dir, () => ({ state: "running", port: 4321, token: "a".repeat(64) }));
    const path = join(dir, DOOR_FILENAME);
    const told = JSON.parse(readFileSync(path, "utf8")) as { name: string };
    writeFileSync(path, JSON.stringify({ ...told, code: "b".repeat(64) }));
    expect(await askKeeper(dir)).toBeUndefined();
    door.close();
  });

  it("no keeper, and a file that is not one, is no answer", async () => {
    expect(await askKeeper(dir)).toBeUndefined();
    writeFileSync(join(dir, DOOR_FILENAME), "null");
    expect(await askKeeper(dir)).toBeUndefined();
  });
});

describe("the readings", () => {
  it("counts sleep, also before Windows says that it woke", () => {
    let now = Date.parse("2026-12-28T10:00:00Z");
    const power = createPowerReader(() => now);
    expect(power.read(false, undefined)).toEqual({ lid_closed: null, plugged_in: true, battery_percent: null, charging: false, minutes_left: null, asleep_ms: 0, slept_at: null, woke_at: null });
    power.woke();
    power.slept();
    now += 3_600_000;
    expect(power.read(true, undefined)).toMatchObject({ asleep_ms: 3_600_000, woke_at: null });
    power.woke();
    power.woke();
    now += 5_000;
    expect(power.read(true, undefined)).toMatchObject({ asleep_ms: 3_600_000, slept_at: "2026-12-28T10:00:00.000Z", woke_at: "2026-12-28T11:00:00.000Z" });
  });

  it("gives the battery's own word, and nothing for a PC that may have none", () => {
    const power = createPowerReader();
    expect(power.read(true, { level: 0.42, charging: false, dischargingTime: 5400 })).toMatchObject({ battery_percent: 42, charging: false, minutes_left: 90 });
    expect(power.read(true, { level: 0.42, charging: false, dischargingTime: Number.POSITIVE_INFINITY })).toMatchObject({ minutes_left: null });
    expect(power.read(false, { level: 1, charging: true, dischargingTime: null })).toMatchObject({ battery_percent: null, charging: false });
  });

  it("gives the whole computer's figures, and no disk when there is no answer", async () => {
    const figures = await createComputerReader(join(dir, "missing"))();
    expect(figures).toMatchObject({ memory_low: null, disks: [] });
    expect(figures.memory_total_mb).toBeGreaterThan(figures.memory_free_mb as number);
  });
});

describe("the log", () => {
  it("goes on where it was, and starts anew past its limit with the old one kept", () => {
    const path = join(dir, "logs", "kernel.err.log");
    openLog(path, 10)("one\n");
    const write = openLog(path, 10);
    write("two and more\n");
    write("three\n");
    expect(readFileSync(path, "utf8")).toBe("three\n");
    expect(readFileSync(`${path}.1`, "utf8")).toBe("one\ntwo and more\n");
    expect(readdirSync(join(dir, "logs"))).toHaveLength(2);
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
  });
});

describe("Windows", () => {
  it("finds Studio's Linux by its whole name, and knows a half-made one by WSL's own state", () => {
    const listed = (name: string, state: string): string =>
      `\r\nHKEY_CURRENT_USER\\Software\\...\\Lxss\r\n    DefaultDistribution    REG_SZ    {1}\r\n\r\nHKEY_CURRENT_USER\\Software\\...\\Lxss\\{1}\r\n    State    REG_DWORD    0x1\r\n    DistributionName    REG_SZ    Ubuntu\r\n    BasePath    REG_SZ    C:\\ubuntu\r\n\r\nHKEY_CURRENT_USER\\Software\\...\\Lxss\\{2}\r\n    State    REG_DWORD    ${state}\r\n    DistributionName    REG_SZ    ${name}\r\n    BasePath    REG_SZ    \\\\?\\C:\\Users\\An Owner\\linux\r\n`;
    expect(linuxIn(listed("LoomwrightStudio", "0x1"))).toEqual({ state: "whole" });
    expect(linuxIn(listed("LoomwrightStudio", "0x3"))).toEqual({ state: "half", folder: "C:\\Users\\An Owner\\linux" });
    expect(linuxIn(listed("LoomwrightStudio-old", "0x1"))).toEqual({ state: "none" });
    expect(linuxIn("")).toEqual({ state: "none" });
  });

  it("knows the kernel by its refusal, and sends it no token", async () => {
    let refusal = '{"error":"unauthorized"}';
    const headers: unknown[] = [];
    const server = createServer((req, res) => {
      headers.push(req.headers.authorization);
      res.writeHead(401, { "WWW-Authenticate": "Bearer" }).end(refusal);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    expect(await kernelAnswers(port, 1_000, 10)).toBe(true);
    refusal = "another program";
    expect(await kernelAnswers(port, 50, 10)).toBe(false);
    expect(headers.every((h) => h === undefined)).toBe(true);
    await new Promise((done) => server.close(done));
    expect(await kernelAnswers(port, 50, 10)).toBe(false);
  });
});

describe("what the app says about the keeper it starts", () => {
  it.each([
    ["ended by itself without a word", "process.exit(0)", "ended (0)"],
    ["failed", "process.exit(7)", "ended (7)"],
    ["found another one", `process.exit(${ALREADY_KEPT})`, "ended, because one already runs"],
  ])("one that %s", async (_how, does, said) => {
    const child = spawn(process.execPath, ["-e", does], { stdio: "ignore" });
    sayHowItGoes(child, log);
    await once(child, "exit");
    expect(logged).toEqual([`the keeper is started (process ${child.pid})`, `the keeper with process ${child.pid} ${said}`]);
  });

  it("one that Windows wouldn't start", async () => {
    const child = spawn(join(dir, "nothing"), [], { stdio: "ignore" });
    sayHowItGoes(child, log);
    await new Promise((done) => child.once("error", done));
    expect(logged).toEqual(["the keeper could not be started (ENOENT)"]);
  });
});

describe("a keeper that fails on its way", () => {
  it("says why without the owner's folder, and ends as failed", async () => {
    const end = vi.fn();
    const refused = Object.assign(new Error("EPERM: operation not permitted, rename 'C:\\\\Users\\\\made-up\\\\door.json'"), { code: "EPERM", syscall: "rename" });
    await orSay(() => Promise.reject(refused), log, end);
    expect(logged).toEqual(["the keeper failed (EPERM, rename) and ends"]);
    expect(end).toHaveBeenCalledOnce();
  });

  it("says nothing when all goes well", async () => {
    const end = vi.fn();
    await orSay(() => Promise.resolve(), log, end);
    expect(logged).toEqual([]);
    expect(end).not.toHaveBeenCalled();
  });
});

describe("whether a keeper is there", () => {
  it("is not, without a door, with a damaged one, and with one that nothing listens behind", async () => {
    expect(await noKeeper(dir)).toBe(true);
    for (const text of ["{ha", "", "null", '{"name":""}']) {
      writeFileSync(join(dir, DOOR_FILENAME), text);
      expect(await noKeeper(dir)).toBe(true);
    }
    writeFileSync(join(dir, DOOR_FILENAME), JSON.stringify({ name: join(dir, "nobody.sock"), code: "x" }));
    expect(await noKeeper(dir)).toBe(true);
    const door = await openDoor(dir, () => ({ state: "starting" }));
    await new Promise((done) => door.close(done));
    expect(await noKeeper(dir)).toBe(true);
  });

  it("is, also when its kernel is stopped, and when its file can't be read now", async () => {
    const door = await openDoor(dir, () => ({ state: "stopped" }));
    expect(await noKeeper(dir)).toBe(false);
    door.close();
    rmSync(join(dir, DOOR_FILENAME));
    mkdirSync(join(dir, DOOR_FILENAME)); // reading a folder fails with another word than "not there"
    expect(await noKeeper(dir)).toBe(false);
  });
});

describe("the app looks after its keeper", () => {
  let time: number;
  let there: boolean;
  let why: string | undefined;
  let starts: number[];
  let onStart: () => void;
  const watching = (held: (goneMs: number) => Promise<string | undefined> = async () => why) =>
    createKeeperWatch({ gone: async () => !there, held, start: () => (starts.push(time), onStart()), log, now: () => time });
  const passes = async (watch: ReturnType<typeof watching>, ms: number): Promise<void> => {
    for (const until = time + ms; time < until; time += LOOK_EVERY_MS) await watch.look();
  };
  beforeEach(() => {
    time = 1_000_000;
    there = true;
    why = undefined;
    starts = [];
    onStart = () => undefined;
  });

  it("starts one that ended by itself, once, and says so", async () => {
    const watch = watching();
    onStart = () => (there = true);
    await passes(watch, 60_000);
    expect(starts).toEqual([]);
    there = false;
    const ended = time;
    await passes(watch, 60_000);
    expect(starts).toEqual([ended + GONE_FOR_MS]);
    expect(logged).toEqual([`no keeper answers, so one is started (1 of ${WAITS_MS.length})`]);
  });

  it("doesn't take a short moment without one for its end", async () => {
    const watch = watching();
    there = false;
    await watch.look();
    time += LOOK_EVERY_MS;
    await watch.look();
    there = true;
    time += LOOK_EVERY_MS;
    await watch.look();
    there = false;
    time += LOOK_EVERY_MS;
    await watch.look();
    expect(starts).toEqual([]);
  });

  it("waits longer each time and then stops, until the owner opens Studio again", async () => {
    const watch = watching();
    there = false;
    await passes(watch, 3 * 60 * 60_000);
    expect(starts).toHaveLength(WAITS_MS.length);
    starts.slice(1).forEach((at, i) => expect(at - starts[i]!).toBeGreaterThanOrEqual(WAITS_MS[i]!));
    expect(logged.at(-1)).toContain("not started again by itself");
    expect(logged).toHaveLength(WAITS_MS.length + 1);
    watch.opened();
    await passes(watch, 20_000);
    expect(starts).toHaveLength(WAITS_MS.length + 1);
  });

  it("counts anew only after one that worked for a while", async () => {
    const watch = watching();
    onStart = () => (there = true);
    for (let i = 0; i < 20; i++) {
      there = false;
      await passes(watch, 35 * 60_000);
      if (i < 3) there = false;
    }
    // Each was there for more than ten minutes, so the limit is never reached.
    expect(starts).toHaveLength(20);
    starts = [];
    onStart = () => undefined;
    for (let i = 0; i < 40; i++) {
      there = false;
      await passes(watch, 10 * 60_000);
      there = true;
      await passes(watch, STEADY_MS / 2);
    }
    expect(starts).toHaveLength(WAITS_MS.length);
  });

  it("starts none while something forbids it, says why once, and starts it afterwards", async () => {
    const watch = watching();
    there = false;
    why = "Studio may be being installed or uninstalled";
    await passes(watch, 5 * 60_000);
    expect(starts).toEqual([]);
    expect(logged).toEqual([`no keeper answers, and none is started now: ${why}`]);
    why = undefined;
    await watch.look();
    expect(starts).toHaveLength(1);
  });

  it("starts none once Studio quits, also when it was just looking", async () => {
    let answer: (why: undefined) => void = () => undefined;
    const watch = watching(() => new Promise((done) => (answer = done)));
    there = false;
    await watch.look();
    time += GONE_FOR_MS;
    const looking = watch.look();
    await vi.waitFor(() => expect(answer).not.toBeUndefined());
    await new Promise((done) => setImmediate(done));
    await watch.look(); // a second look at the same time does nothing
    watch.stop();
    answer(undefined);
    await looking;
    await passes(watch, 60_000);
    expect(starts).toEqual([]);
  });
});

describe("the app looks after its keeper, in odd cases", () => {
  it("doesn't count the time the PC slept", async () => {
    let time = 0;
    const gone: number[] = [];
    const watch = createKeeperWatch({ gone: async () => true, held: async (ms) => (gone.push(ms), "no"), start: () => undefined, log, now: () => time });
    for (const ms of [0, 5_000, 5_000, 3_600_000]) {
      time += ms;
      await watch.look();
    }
    expect(gone).toEqual([10_000, 10_000 + 2 * LOOK_EVERY_MS]);
  });

  it("leaves one that has no door yet alone, and doesn't count it", async () => {
    let time = 0;
    const starts: number[] = [];
    const watch = createKeeperWatch({ gone: async () => true, held: async () => undefined, start: () => (starts.push(time), watch.kept()), log, now: () => time });
    for (; time < 2 * 60 * 60_000; time += LOOK_EVERY_MS) await watch.look();
    expect(starts.length).toBeGreaterThan(WAITS_MS.length);
    starts.slice(1).forEach((at, i) => expect(at - starts[i]!).toBeGreaterThanOrEqual(KEPT_MS));
  });

  it("starts one soon when the one that had no door has ended after all", async () => {
    let time = 0;
    let there = false;
    const starts: number[] = [];
    const watch = createKeeperWatch({ gone: async () => !there, held: async () => undefined, start: () => (starts.push(time), watch.kept()), log, now: () => time });
    for (; time < 90_000; time += LOOK_EVERY_MS) {
      there = time >= 20_000 && time < 40_000;
      await watch.look();
    }
    expect(starts).toEqual([10_000, 50_000]);
  });

  it("starts one at most every half minute, however often Studio is opened", async () => {
    let time = 0;
    let starts = 0;
    const watch = createKeeperWatch({ gone: async () => true, held: async () => undefined, start: () => void starts++, log, now: () => time });
    for (; time < 10 * 60_000; time += LOOK_EVERY_MS) {
      watch.opened();
      await watch.look();
    }
    expect(starts).toBe(20);
  });

  const fine = { linux: "whole", installer: false, cutOff: false } as const;
  it.each([
    ["all is well", {}, 0, false],
    ["an installer runs", { installer: true }, UNSURE_MS * 10, true],
    ["an update was cut off", { cutOff: true }, 0, true],
    ["Linux isn't there", { linux: "none" }, UNSURE_MS * 10, true],
    ["Linux is half in", { linux: "half" }, UNSURE_MS * 10, true],
    ["Windows doesn't answer about Linux", { linux: "unknown" }, 0, true],
    ["Windows doesn't answer about installers", { installer: undefined }, 0, true],
    ["Windows never answers", { linux: "unknown", installer: undefined }, UNSURE_MS, false],
  ] as const)("when %s", (_what, around, goneMs, held) => {
    expect(whyNotNow({ ...fine, ...around }, goneMs) !== undefined).toBe(held);
  });
});

describe("Studio's installer in Windows' list", () => {
  const line = (name: string): string => `"System","4","Services","0","148 K"\r\n"${name}","9","Console","1","9,000 K"\r\n`;
  it.each(["Loomwright-Studio-Setup.exe", "Loomwright-Studio-Setup-own-use (1).exe", "Un_A.exe", "Uninstall Loomwright Studio.exe", "old-uninstaller.exe"])("knows %s", (name) => {
    expect(installerIn(line(name))).toBe(true);
  });
  it("and doesn't take Studio itself for it", () => {
    expect(installerIn(line("Loomwright Studio.exe"))).toBe(false);
  });
});
