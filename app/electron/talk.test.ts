// A talk's microphone: opened only by Start and only when macOS allows it, and closed by everything that ends a talk. The
// helper is a stand-in throughout; no test opens a microphone.
import { appendFileSync, chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MicrophoneState, TalkEvent } from "../src/api/contract";
import { NOTICE_MS, READY_LIMIT_MS, TALK_FAKE_FILENAME, createTalk, fakeEars, helperDir, macEars, parseLine, parseSpeak } from "./talk";
import type { Ears } from "./talk";

let dir = "";
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "studio-talk-"))));
const LONGEST_MS = 30 * 60_000;
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

function setup(state: MicrophoneState = "allowed", problem: "older" | "missing" | null = null) {
  const told: TalkEvent[] = [];
  const tells: unknown[] = [];
  const chosen: { voice: { name: string; wordsPerMinute: number } | null } = { voice: { name: "Tessa", wordsPerMinute: 225 } };
  const mic = { open: 0, opened: 0, state };
  const limit: { ms: number | null } = { ms: LONGEST_MS };
  let on: Parameters<Ears["open"]>[0] | undefined;
  /** The helper that only speaks. */
  const mute = { open: 0, opened: 0 };
  const ears: Ears = {
    problem: () => problem,
    open(given) {
      on = given;
      mic.open += 1;
      mic.opened += 1;
      return { close: () => void (mic.open -= 1), tell: (line) => void tells.push(JSON.parse(line)) };
    },
    speak(given) {
      on = given;
      mute.open += 1;
      mute.opened += 1;
      return { close: () => void (mute.open -= 1), tell: (line) => void tells.push(JSON.parse(line)) };
    },
  };
  const microphone = vi.fn(async () => mic.state);
  const talk = createTalk({ ears, microphone, voice: async () => chosen.voice, longest: async () => limit.ms, tell: (e) => void told.push(e) });
  return { talk, told, tells, chosen, limit, mic, mute, microphone, line: (o: unknown) => on?.line(JSON.stringify(o)), gone: () => on?.gone() };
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
  it.each(["stopped", "locked", "asleep", "dark"] as const)("%s closes the microphone before it returns, once", async (why) => {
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

  it("a hold closes the microphone, tells nothing, and doesn't count towards the longest time", async () => {
    vi.useFakeTimers();
    const t = setup();
    const go = async (): Promise<void> => (await t.talk.start(), t.line({ t: "ready" }));
    await go();
    vi.advanceTimersByTime(LONGEST_MS / 2);
    t.talk.hold();
    expect([t.mic.open, t.told.filter((e) => e.t !== "ready")]).toEqual([0, []]);
    // The Mac locks while it is on hold, and stays locked for hours.
    t.talk.stop("locked");
    vi.advanceTimersByTime(LONGEST_MS * 4);
    // A choice made meanwhile counts from the next talk.
    t.limit.ms = null;
    await go();
    vi.advanceTimersByTime(LONGEST_MS / 2 - NOTICE_MS);
    expect([t.mic.open, t.told.at(-1)]).toEqual([1, { t: "last-minute" }]);
    vi.advanceTimersByTime(NOTICE_MS);
    expect([t.mic.open, t.told.at(-1)]).toEqual([0, { t: "ended", why: "longest" }]);
    // The next one is new, and has no limit.
    await go();
    vi.advanceTimersByTime(LONGEST_MS * 40);
    expect(t.mic.open).toBe(1);
  });

  it.each(["locked", "asleep", "dark"] as const)("%s holds a talk, and End talk on hold forgets it", async (why) => {
    vi.useFakeTimers();
    const t = setup();
    await t.talk.start();
    t.line({ t: "ready" });
    vi.advanceTimersByTime(LONGEST_MS - 1_000);
    t.talk.stop(why);
    t.talk.stop("stopped");
    await t.talk.start();
    t.line({ t: "ready" });
    vi.advanceTimersByTime(LONGEST_MS - 1);
    expect(t.mic.open).toBe(1);
  });
});

describe("speaking", () => {
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

  it("gives the voice first, and again as each answer begins; a hush waits for nothing", async () => {
    const t = setup();
    t.talk.speak({ t: "say", n: 1, i: 0, text: "Before the talk." });
    await t.talk.start();
    await settle();
    t.talk.speak({ t: "say", n: 1, i: 0, text: "Two lanes." });
    t.talk.speak({ t: "say", n: 1, i: 1, text: "One waits." });
    await settle();
    t.chosen.voice = { name: "Rishi", wordsPerMinute: 250 };
    t.talk.speak({ t: "say", n: 2, i: 0, text: "Half." });
    t.talk.speak({ t: "hush", n: 1 });
    await settle();
    expect(t.tells).toEqual([
      { t: "voice", name: "Tessa", speed: 225 },
      { t: "voice", name: "Tessa", speed: 225 },
      { t: "say", n: 1, i: 0, text: "Two lanes." },
      { t: "say", n: 1, i: 1, text: "One waits." },
      { t: "hush", n: 1 },
      { t: "voice", name: "Rishi", speed: 250 },
      { t: "say", n: 2, i: 0, text: "Half." },
    ]);
  });

  it("the end of a talk leaves nothing to be said", async () => {
    const t = setup();
    await t.talk.start();
    await settle();
    t.tells.length = 0;
    t.talk.speak({ t: "say", n: 1, i: 0, text: "Two lanes." });
    t.talk.stop("locked");
    t.talk.speak({ t: "say", n: 1, i: 1, text: "One waits." });
    await settle();
    expect([t.tells, t.talk.on()]).toEqual([[], false]);
  });

  it("a Mac with no English voice says so", async () => {
    const t = setup();
    t.chosen.voice = null;
    await t.talk.start();
    t.talk.speak({ t: "say", n: 1, i: 0, text: "Two lanes." });
    await settle();
    expect(t.told).toEqual([{ t: "voice", s: "failed", n: 1 }]);
  });

  it("takes only the three things it can do", () => {
    expect(parseSpeak({ t: "say", n: 1, i: 0, text: "Hi.", file: "/x" })).toEqual({ t: "say", n: 1, i: 0, text: "Hi." });
    expect(parseSpeak({ t: "hush", n: 1 })).toEqual({ t: "hush", n: 1 });
    for (const bad of [null, "say", { t: "say", n: 1, i: 0 }, { t: "say", n: 1, i: 0, text: " " }, { t: "say", n: 1, i: 0, text: "x".repeat(20_001) }, { t: "hush", n: -1 }, { t: "voice", n: 1, name: "Tessa" }, { t: "end", n: 1.5 }]) {
      expect(parseSpeak(bad)).toBeNull();
    }
  });
});

it("passes on only lines it knows", () => {
  expect(parseLine('{"t":"live","text":"what is"}')).toEqual({ t: "live", text: "what is" });
  expect(parseLine('{"t":"level","n":3,"sound":"AAAA"}')).toEqual({ t: "level", n: 3 });
  expect(parseLine('{"t":"about","faint":true,"noise":false,"db":-40}')).toEqual({ t: "about", faint: true, noise: false });
  expect(parseLine('{"t":"about","faint":"very"}')).toBeNull();
  expect(parseLine('{"t":"voice","s":"on","n":2,"i":0,"x":1}')).toEqual({ t: "voice", s: "on", n: 2, i: 0 });
  expect(parseLine('{"t":"voice","s":"cut","n":2}')).toEqual({ t: "voice", s: "cut", n: 2 });
  for (const line of ['{"t":"voice","s":"on","n":2}', '{"t":"voice","s":"loud","n":2}', "", "null", "[]", "not json", '{"t":"level","n":9}', '{"t":"turn"}', '{"t":"ended","why":"stopped"}', JSON.stringify({ t: "turn", text: "x".repeat(20_001) })]) {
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
    expect(helperDir(true, "/App/Resources", "/x")).toBe(join("/App/Resources", "listener"));
    expect(helperDir(false, "/App/Resources", "/x")).toBe(join("/x", "dist-listener"));
  });

  // The stand-in helper is a bash script, and the real one is a Mac program.
  it.skipIf(process.platform === "win32")("is given the model, no environment and an open input, and close kills it", async () => {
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

// Like a microphone, it hears nothing said before it opened. The window shows the talk a moment earlier ("Getting ready"), so a
// window test waits for "Listening" before it writes a line, or that line is lost now and then.
it("the stand-in for window tests hears only the lines written once it is open", async () => {
  const writes = (text: string): void => appendFileSync(join(dir, TALK_FAKE_FILENAME), `${JSON.stringify({ t: "turn", text })}\n`);
  const told: TalkEvent[] = [];
  let allow = (_: MicrophoneState): void => undefined;
  const microphone = new Promise<MicrophoneState>((done) => (allow = done));
  const talk = createTalk({ ears: fakeEars(() => dir), microphone: () => microphone, voice: async () => null, longest: async () => null, tell: (e) => void told.push(e) });
  const starting = talk.start();
  writes("Too early.");
  allow("allowed");
  await starting;
  expect(told).toEqual([{ t: "ready" }]);
  writes("In time.");
  await vi.waitFor(() => expect(told).toEqual([{ t: "ready" }, { t: "turn", text: "In time." }]));
  talk.stop("stopped");
});

describe("mute (D310)", () => {
  const say = { t: "say", n: 1, i: 0, text: "Two runs finished." };

  it("closes the microphone before it returns, and the voice goes on with a helper that only speaks", async () => {
    const t = setup();
    await t.talk.start();
    t.line({ t: "ready" });
    expect(t.talk.mute()).toBe(true);
    expect([t.mic.open, t.mute.open, t.talk.on(), t.talk.hears()]).toEqual([0, 1, true, false]);
    t.talk.speak(say);
    await vi.waitFor(() => expect(t.tells).toContainEqual(expect.objectContaining({ t: "say", text: "Two runs finished." })));
    t.line({ t: "voice", s: "on", n: (t.tells.at(-1) as { n: number }).n, i: 0 });
    expect(t.told.at(-1)).toEqual({ t: "voice", s: "on", n: 1, i: 0 });
  });

  it("nothing that helper says counts as heard, and its end is not the talk's", async () => {
    const t = setup();
    await t.talk.start();
    t.talk.mute();
    t.told.length = 0;
    for (const line of [{ t: "ready" }, { t: "live", text: "yes" }, { t: "turn", text: "Send it." }, { t: "level", n: 5 }, { t: "noise" }]) t.line(line);
    expect(t.told).toEqual([]);
    t.talk.speak(say);
    await vi.waitFor(() => expect(t.tells).toContainEqual(expect.objectContaining({ t: "say" })));
    t.gone();
    expect([t.told, t.talk.on()]).toEqual([[{ t: "voice", s: "failed", n: 1 }], true]);
    t.talk.speak({ ...say, n: 2 });
    await vi.waitFor(() => expect(t.told.at(-1)).toEqual({ t: "voice", s: "failed", n: 2 }));
  });

  it("the next start opens the microphone again, and the voice is only taken away then", async () => {
    const t = setup();
    await t.talk.start();
    t.talk.mute();
    t.mic.state = "refused";
    expect(await t.talk.start()).toBe("refused");
    expect([t.mic.open, t.mute.open]).toEqual([0, 1]);
    t.mic.state = "allowed";
    expect(await t.talk.start()).toBe("started");
    expect([t.mic.open, t.mute.open, t.talk.hears()]).toEqual([1, 0, true]);
  });

  it("pressed while the microphone is being opened, it never opens", async () => {
    const t = setup();
    await t.talk.start();
    t.talk.mute();
    const opening = t.talk.start();
    t.talk.mute();
    expect(await opening).toBe("unknown");
    expect([t.mic.open, t.mic.opened, t.mute.open]).toEqual([0, 1, 1]);
  });

  it("a hold takes the voice too, and a talk on hold can go on muted; with no talk there is nothing to mute", async () => {
    const t = setup();
    expect(t.talk.mute()).toBe(false);
    await t.talk.start();
    t.talk.mute();
    t.talk.hold();
    expect([t.mic.open, t.mute.open]).toEqual([0, 0]);
    expect(t.talk.mute()).toBe(true);
    expect([t.mic.open, t.mute.open]).toEqual([0, 1]);
    t.talk.stop("stopped");
    expect([t.mute.open, t.talk.mute()]).toEqual([0, false]);
  });

  it.each(["locked", "asleep", "dark"] as const)("%s holds a muted talk as well", async (why) => {
    const t = setup();
    await t.talk.start();
    t.talk.mute();
    t.talk.stop(why);
    expect([t.mute.open, t.told.at(-1)]).toEqual([0, { t: "ended", why }]);
    expect(t.talk.mute()).toBe(true);
  });

  it("the longest talk counts the muted time", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
    const t = setup();
    await t.talk.start();
    t.line({ t: "ready" });
    vi.advanceTimersByTime(LONGEST_MS / 2);
    t.talk.mute();
    vi.advanceTimersByTime(LONGEST_MS / 2 - NOTICE_MS);
    expect(t.told.at(-1)).toEqual({ t: "last-minute" });
    vi.advanceTimersByTime(NOTICE_MS);
    expect([t.told.at(-1), t.mute.open, t.talk.on()]).toEqual([{ t: "ended", why: "longest" }, 0, false]);
  });

  // A shell script stands in for the helper, and the real one is a Mac program.
  it.skipIf(process.platform === "win32")("the real one starts the helper with `speak` and no model", async () => {
    const helper = join(dir, "wright-listener");
    writeFileSync(helper, `#!/bin/sh\necho "$@" > "${dir}/args"\ncat > /dev/null\n`);
    chmodSync(helper, 0o755);
    const real = macEars({ platform: "darwin", arch: "arm64", macos: "26.0", dir }).speak({ line: () => undefined, gone: () => undefined });
    await vi.waitFor(() => expect(readFileSync(join(dir, "args"), "utf8")).toBe("speak\n"));
    real.close();
  });

  it("a test's stand-in that only speaks records no open microphone", () => {
    const fake = fakeEars(() => dir);
    fake.speak({ line: () => undefined, gone: () => undefined }).close();
    expect(existsSync(join(dir, "talk-calls.json"))).toBe(false);
  });
});
