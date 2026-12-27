// A talk's microphone: opened only by Start and only when macOS allows it, and closed by everything that ends a talk. The
// helper is a stand-in throughout; no test opens a microphone.
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MicrophoneState, TalkEvent } from "../src/api/contract";
import { LONGEST_MS, READY_LIMIT_MS, createTalk, helperDir, macEars, parseLine } from "./talk";
import type { Ears } from "./talk";

let dir = "";
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "studio-talk-"))));
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

function setup(state: MicrophoneState = "allowed", problem: "older" | "missing" | null = null) {
  const told: TalkEvent[] = [];
  const mic = { open: 0, opened: 0, state };
  let on: Parameters<Ears["open"]>[0] | undefined;
  const ears: Ears = {
    problem: () => problem,
    open(given) {
      on = given;
      mic.open += 1;
      mic.opened += 1;
      return { close: () => void (mic.open -= 1) };
    },
  };
  const microphone = vi.fn(async () => mic.state);
  const talk = createTalk({ ears, microphone, tell: (e) => void told.push(e) });
  return { talk, told, mic, microphone, line: (o: unknown) => on?.line(JSON.stringify(o)), gone: () => on?.gone() };
}

describe("starting", () => {
  it.each(["ask", "refused", "blocked", "none", "restart", "unknown"] as const)("%s opens nothing and says so", async (state) => {
    const t = setup(state);
    expect(await t.talk.start()).toBe(state);
    expect(t.mic.opened).toBe(0);
  });

  it.each(["older", "missing"] as const)("%s opens nothing and doesn't read the permission", async (problem) => {
    const t = setup("allowed", problem);
    expect(await t.talk.start()).toBe(problem);
    expect([t.mic.opened, t.microphone.mock.calls.length]).toEqual([0, 0]);
  });

  it("a second Start opens no second microphone", async () => {
    const t = setup();
    await Promise.all([t.talk.start(), t.talk.start()]);
    await t.talk.start();
    expect(t.mic.opened).toBe(1);
  });

  it("a Stop while macOS is still being read keeps the microphone closed", async () => {
    const t = setup();
    const starting = t.talk.start();
    t.talk.stop("stopped");
    await starting;
    expect(t.mic.opened).toBe(0);
  });
});

describe("ending", () => {
  it.each(["stopped", "locked", "asleep"] as const)("%s closes the microphone before it returns, once", async (why) => {
    const t = setup();
    await t.talk.start();
    t.talk.stop(why);
    expect(t.mic.open).toBe(0);
    t.talk.stop("stopped");
    t.line({ t: "turn", text: "said too late" });
    t.gone();
    expect(t.told).toEqual(why === "stopped" ? [] : [{ t: "ended", why }]);
    await t.talk.start();
    expect(t.mic).toMatchObject({ open: 1, opened: 2 });
  });

  it.each([
    [{ t: "failed", why: "files" }, "files"],
    [{ t: "failed", why: "permission" }, "permission"],
    [{ t: "failed", why: "sound" }, "sound"],
    [{ t: "failed", why: "anything else" }, "broken"],
  ])("the helper's %j closes it", async (line, why) => {
    const t = setup();
    await t.talk.start();
    t.line(line);
    expect([t.mic.open, t.told]).toEqual([0, [{ t: "ended", why }]]);
  });

  it("a helper that dies ends the talk", async () => {
    const t = setup();
    await t.talk.start();
    t.gone();
    expect([t.mic.open, t.told]).toEqual([0, [{ t: "ended", why: "broken" }]]);
  });

  it("the longest time, and a helper that never gets ready, end it", async () => {
    vi.useFakeTimers();
    const t = setup();
    await t.talk.start();
    vi.advanceTimersByTime(READY_LIMIT_MS);
    expect([t.mic.open, t.told.at(-1)]).toEqual([0, { t: "ended", why: "sound" }]);
    await t.talk.start();
    t.line({ t: "ready" });
    vi.advanceTimersByTime(LONGEST_MS - 1);
    expect(t.mic.open).toBe(1);
    vi.advanceTimersByTime(1);
    expect([t.mic.open, t.told.at(-1)]).toEqual([0, { t: "ended", why: "longest" }]);
  });
});

it("passes on only lines it knows", () => {
  expect(parseLine('{"t":"live","text":"what is"}')).toEqual({ t: "live", text: "what is" });
  expect(parseLine('{"t":"level","n":3,"sound":"AAAA"}')).toEqual({ t: "level", n: 3 });
  for (const line of ["", "null", "[]", "not json", '{"t":"level","n":9}', '{"t":"turn"}', '{"t":"ended","why":"stopped"}', JSON.stringify({ t: "turn", text: "x".repeat(20_001) })]) {
    expect(parseLine(line)).toBeNull();
  }
});

describe("the helper's process", () => {
  const mac = { platform: "darwin", arch: "arm64", macos: "26.6.2" } as const;
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  it("needs macOS 26, Apple silicon and the built helper", () => {
    expect(macEars({ ...mac, macos: "15.7", dir }).problem()).toBe("older");
    expect(macEars({ ...mac, arch: "x64", dir }).problem()).toBe("older");
    expect(macEars({ ...mac, platform: "linux", dir }).problem()).toBe("older");
    expect(macEars({ ...mac, dir }).problem()).toBe("missing");
    writeFileSync(join(dir, "wright-listener"), "");
    expect(macEars({ ...mac, dir }).problem()).toBeNull();
    expect(helperDir(true, "/App/Resources", "/x")).toBe("/App/Resources/listener");
    expect(helperDir(false, "/App/Resources", "/x")).toBe("/x/dist-listener");
  });

  it("is given the model, no environment and an open input, and close kills it", async () => {
    writeFileSync(join(dir, "wright-listener"), `#!/bin/bash\necho "$$ $# $1 $2 [$SECRET]" > "${dir}/seen"\nprintf '{"t":"rea'\nsleep 0.1\nprintf 'dy"}\\n'\nread -r nothing\necho closed > "${dir}/input-closed"\n`);
    chmodSync(join(dir, "wright-listener"), 0o755);
    process.env.SECRET = "from Studio";
    const lines: string[] = [];
    const gone = vi.fn();
    const ears = macEars({ ...mac, dir }).open({ line: (l) => void lines.push(l), gone });
    await vi.waitFor(() => expect(lines).toEqual(['{"t":"ready"}']), 5000);
    delete process.env.SECRET;
    const [pid, ...given] = readFileSync(join(dir, "seen"), "utf8").trim().split(" ");
    expect(given).toEqual(["2", "listen", join(dir, "smart-turn-v3.2.onnx"), "[]"]);
    expect(alive(Number(pid))).toBe(true);
    ears.close();
    await vi.waitFor(() => expect(alive(Number(pid))).toBe(false), 5000);
    expect(gone).not.toHaveBeenCalled();
    expect(existsSync(join(dir, "input-closed"))).toBe(false);
  });

  it("one that can't start is gone", async () => {
    const gone = vi.fn();
    macEars({ ...mac, dir }).open({ line: () => undefined, gone });
    await vi.waitFor(() => expect(gone).toHaveBeenCalledTimes(1), 5000);
  });
});
