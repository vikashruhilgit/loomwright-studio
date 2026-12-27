// A talk with Wright (D216, D221): opens the microphone when the owner presses Start talk, and closes it when the talk
// ends. The listening helper (`listener/`) holds the microphone and turns sound into words on this Mac; this file starts
// it, passes its words to the window, and kills it.
//
// - The microphone is open only while the helper runs, and the helper runs only during a talk. It is killed (SIGKILL,
//   nothing to wait for) on End talk, the window closing, reloading or crashing, quitting, sleep, a locked screen, the longest time
//   and any error. The helper also ends itself when its input closes, so it can't outlive a Studio that was killed.
// - No sound reaches this process, and no words are written or logged here.
// - The helper's lines are checked like any other input: an unknown or oversized one is dropped.
// - It never asks macOS. Start answers the permission's state, and the window shows what to do.
//
// Test seam, the same as `microphone.ts`: under `STUDIO_APP_FAKE_OS=1`, in an unpackaged run only, there is no helper and no
// microphone. `talk-fake.jsonl` holds the lines it would say, read as they are added; `talk-calls.json` records each start and stop.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MicrophoneState, TalkEnd, TalkEvent, TalkStart } from "../src/api/contract";

export const TALK_FAKE_FILENAME = "talk-fake.jsonl";
export const TALK_CALLS_FILENAME = "talk-calls.json";
/** The longest talk (D216). */
export const LONGEST_MS = 30 * 60_000;
/** Loading the model and trying every way to open the sound takes under 12 s. */
export const READY_LIMIT_MS = 20_000;
const LINE_LIMIT = 20_000;

/** The part that hears. */
export interface Ears {
  /** Why this Mac or this build can't listen at all. */
  problem(): "older" | "missing" | null;
  /** Starts listening. `close` ends it at once, and nothing is heard after it. */
  open(on: { readonly line: (line: string) => void; readonly gone: () => void }): { readonly close: () => void };
}

export function helperDir(isPackaged: boolean, resources: string, appPath: string): string {
  return isPackaged ? join(resources, "listener") : join(appPath, "dist-listener");
}

export function macEars(mac: { readonly platform: NodeJS.Platform; readonly arch: string; readonly macos: string; readonly dir: string }): Ears {
  const helper = join(mac.dir, "wright-listener");
  return {
    problem() {
      if (mac.platform !== "darwin" || mac.arch !== "arm64" || Number.parseInt(mac.macos, 10) < 26) return "older";
      return existsSync(helper) ? null : "missing";
    },
    open(on) {
      // Its input stays open and unused: it closes with this process, and the helper ends when it does.
      const child = spawn(helper, ["listen", join(mac.dir, "smart-turn-v3.2.onnx")], { stdio: ["pipe", "pipe", "ignore"], env: {} });
      let open = true;
      const gone = (): void => {
        if (open) on.gone();
        open = false;
      };
      child.on("error", gone);
      child.on("close", gone);
      child.stdin.on("error", () => undefined);
      child.stdout.setEncoding("utf8");
      let rest = "";
      child.stdout.on("data", (text: string) => {
        const lines = (rest + text).split("\n");
        rest = (lines.pop() ?? "").slice(0, LINE_LIMIT);
        for (const line of lines) if (open) on.line(line);
      });
      return {
        close() {
          open = false;
          child.kill("SIGKILL");
        },
      };
    },
  };
}

/** Never touches the microphone. A test adds lines to the file while Studio runs. */
export function fakeEars(dir: () => string): Ears {
  const calls: string[] = [];
  const record = (call: string): void => {
    calls.push(call);
    writeFileSync(join(dir(), TALK_CALLS_FILENAME), JSON.stringify(calls));
  };
  const read = (): string[] => {
    const file = join(dir(), TALK_FAKE_FILENAME);
    return existsSync(file) ? readFileSync(file, "utf8").split("\n").slice(0, -1) : [];
  };
  return {
    problem: () => (["older", "missing"] as const).find((p) => read()[0] === p) ?? null,
    open(on) {
      record("open");
      let next = read().length;
      on.line('{"t":"ready"}');
      const timer = setInterval(() => {
        const lines = read();
        while (next < lines.length) {
          const line = lines[next++] ?? "";
          if (line === "gone") on.gone();
          else on.line(line);
        }
      }, 25);
      return {
        close() {
          clearInterval(timer);
          record("close");
        },
      };
    },
  };
}

const FAILURES: ReadonlySet<string> = new Set(["files", "permission", "sound"]);

/** One of the helper's lines, or `null` for anything it doesn't say. */
export function parseLine(line: string): TalkEvent | null {
  let o: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(line);
    if (typeof parsed !== "object" || parsed === null) return null;
    o = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  if (o.t === "ready" || o.t === "thinking" || o.t === "noise") return { t: o.t };
  if (o.t === "level" && typeof o.n === "number" && Number.isInteger(o.n) && o.n >= 0 && o.n <= 5) return { t: "level", n: o.n };
  if ((o.t === "live" || o.t === "turn") && typeof o.text === "string" && o.text.length <= LINE_LIMIT) return { t: o.t, text: o.text };
  if (o.t === "failed") return { t: "ended", why: typeof o.why === "string" && FAILURES.has(o.why) ? (o.why as TalkEnd) : "broken" };
  return null;
}

export interface Talk {
  start(): Promise<TalkStart>;
  /** Closes the microphone before it returns. Does nothing when no talk is on. */
  stop(why: TalkEnd): void;
}

export function createTalk(parts: { readonly ears: Ears; readonly microphone: () => Promise<MicrophoneState>; readonly tell: (event: TalkEvent) => void }): Talk {
  let now: { readonly close: () => void } | undefined;
  /** Bumped by every stop, so a Start still reading the permission doesn't open the microphone after it. */
  let stops = 0;

  const stop = (why: TalkEnd): void => {
    stops += 1;
    const ending = now;
    now = undefined;
    if (ending === undefined) return;
    ending.close();
    // The window ended this one itself, or is gone. Told late, it would end the owner's next talk.
    if (why !== "stopped") parts.tell({ t: "ended", why });
  };

  return {
    stop,
    async start() {
      if (now !== undefined) return "started";
      const problem = parts.ears.problem();
      if (problem !== null) return problem;
      const mine = stops;
      const allowed = await parts.microphone();
      if (allowed !== "allowed") return allowed;
      if (now !== undefined) return "started";
      // Ended before it began: by the owner, whose window no longer waits for this, or by a lock, which must not read as a talk.
      if (mine !== stops) return "unknown";
      const longest = setTimeout(() => stop("longest"), LONGEST_MS);
      const ready = setTimeout(() => stop("sound"), READY_LIMIT_MS);
      let ended = false;
      let ears: { readonly close: () => void } | undefined;
      const talk = {
        close() {
          ended = true;
          clearTimeout(longest);
          clearTimeout(ready);
          ears?.close();
        },
      };
      now = talk;
      ears = parts.ears.open({
        line(line) {
          const event = ended ? null : parseLine(line);
          if (event === null) return;
          if (event.t === "ready") clearTimeout(ready);
          if (event.t === "ended") stop(event.why);
          else parts.tell(event);
        },
        gone: () => {
          if (!ended) stop("broken");
        },
      });
      // It can fail inside `open`, before there was anything to close.
      if (ended) ears.close();
      return "started";
    },
  };
}
