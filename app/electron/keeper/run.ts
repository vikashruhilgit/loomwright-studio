// Starts the kernel, is its host (docs/architecture/host.md), and starts it again when it ends. It knows nothing of
// Windows or Electron: `index.ts` gives it those.
import type { Readable, Writable } from "node:stream";
import type { SavedKeys } from "./keys";

/** The version of the pipe's messages (`HOST_PIPE_VERSION` in `kernel/src/host/pipe.ts`). */
const PIPE_VERSION = 1;
/** A failing kernel is started at most this often, as under launchd. */
export const START_EVERY_MS = 60_000;
/** Linux starts, then the kernel, which may first have to change its database. */
export const READY_WITHIN_MS = 180_000;
export const POWER_EVERY_MS = 15_000;
export const COMPUTER_EVERY_MS = 10_000;
const MAX_LINE_LENGTH = 1024 * 1024;
/** How long the kernel's answer to "rest" is waited for. One from before there was a "rest" never answers. */
export const REST_ANSWER_MS = 5_000;
/** A kernel that is asked to end closes its database first. */
export const END_WITHIN_MS = 60_000;

/** The kernel's process: what `spawn` gives. */
export interface KernelProcess {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable;
  once(event: "error", listener: () => void): unknown;
  once(event: "close", listener: (status: number | null) => void): unknown;
  kill(): unknown;
}

export interface RunDeps {
  readonly start: () => KernelProcess;
  readonly keys: SavedKeys;
  /** Whether Studio's kernel, and nothing else, answers on this port from Windows. */
  readonly answers: (port: number) => Promise<boolean>;
  readonly notice: (notice: { readonly title: string; readonly body: string; readonly link: string }) => Promise<boolean>;
  /** Keeps the PC awake or lets it sleep. Answers whether that is so. */
  readonly awake: (on: boolean) => boolean;
  readonly power: () => Promise<Readonly<Record<string, unknown>>>;
  readonly computer: () => Promise<Readonly<Record<string, unknown>>>;
  /** What the kernel writes to its log. */
  readonly output: (text: Buffer) => void;
  /** One line of the keeper's own. Never a key and never a message. */
  readonly log: (line: string) => void;
  readonly now?: () => number;
}

export type RunState = { readonly state: "running"; readonly port: number } | { readonly state: "starting" | "stopped" };

export interface KernelRun {
  state(): RunState;
  /** Starts the kernel unless it runs or is about to: also after it ended for good. */
  begin(): void;
  /** Sends the power again: something in it changed. */
  powerChanged(): void;
  /** False once a kernel said that it speaks another version of the pipe. The next one that is started may fit. */
  fits(): boolean;
  /** Holds new sessions back for half a minute, or lets them start again. Answers how many still run, or undefined when the kernel doesn't say. */
  rest(on: boolean): Promise<number | undefined>;
  /** Ends the kernel in its own good time, and starts no other. */
  stop(): Promise<void>;
  /** Starts the kernel once, after `stop`. True when it runs; when it doesn't, no other is started. */
  attempt(): Promise<boolean>;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string";

/** Calls `onLine` with each whole line. Answers false once a line is too long to be one of the kernel's. */
function lineReader(onLine: (line: string) => void): (text: string) => boolean {
  let rest = "";
  return (text) => {
    const lines = (rest + text).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) onLine(line);
    return rest.length <= MAX_LINE_LENGTH;
  };
}

export function createKernelRun(deps: RunDeps): KernelRun {
  const now = deps.now ?? Date.now;
  let state: RunState = { state: "stopped" };
  let sendPower: () => void = () => undefined;
  let fits = true;
  let again: NodeJS.Timeout | undefined;
  let endNow: (() => void) | undefined;
  let whenEnded: (() => void) | undefined;
  let tried: ((runs: boolean) => void) | undefined;
  let sendRest: ((on: boolean) => void) | undefined;
  let rested: ((running: number) => void) | undefined;

  const startOnce = (): void => {
    const startedAt = now();
    again = undefined;
    state = { state: "starting" };
    // Said before it is tried: WSL can hang, and then nothing else tells that the keeper got this far.
    deps.log("the kernel is being started");
    let child: KernelProcess;
    let over = false;
    const timers: NodeJS.Timeout[] = [];

    const ended = (status: number | null): void => {
      if (over) return;
      over = true;
      timers.forEach(clearTimeout);
      sendPower = () => undefined;
      sendRest = undefined;
      endNow = undefined;
      deps.awake(false);
      if (whenEnded !== undefined || tried !== undefined) {
        state = { state: "stopped" };
        whenEnded?.();
        tried?.(false);
        whenEnded = tried = undefined;
        return;
      }
      if (status === 0) {
        // The kernel's own word that starting it again can't help, or that it was asked to stop.
        state = { state: "stopped" };
        deps.log("the kernel ended and is not started again. Opening Studio tries once more");
        return;
      }
      state = { state: "starting" };
      const wait = Math.max(1000, startedAt + START_EVERY_MS - now());
      deps.log(`the kernel ended (${status ?? "no status"}); it is started again in ${Math.round(wait / 1000)} s`);
      again = setTimeout(startOnce, wait);
    };
    /** Ends a kernel that is no use. Its pipe closes with it, so in Linux it stops too. */
    const giveUp = (why: string): void => {
      if (over) return;
      deps.log(why);
      child.stdin.destroy();
      child.kill();
      ended(null);
    };

    try {
      child = deps.start();
    } catch {
      deps.log("the kernel could not be started");
      return ended(null);
    }
    child.once("error", () => giveUp("the kernel could not be started"));
    child.once("close", ended);
    child.stdin.on("error", () => undefined);
    child.stderr.on("data", deps.output);
    endNow = () => {
      child.stdin.end();
      timers.push(setTimeout(() => giveUp("the kernel didn't end by itself"), END_WITHIN_MS));
    };
    timers.push(setTimeout(() => giveUp("the kernel was not ready in time"), READY_WITHIN_MS));

    const send = (message: Readonly<Record<string, unknown>>): void => {
      if (!over) child.stdin.write(`${JSON.stringify(message)}\n`);
    };
    /** Sends a reading now and then every `ms`. One that fails is left out, and the kernel calls it "not known". */
    const report = (type: string, read: () => Promise<Readonly<Record<string, unknown>>>, ms: number): (() => void) => {
      const once = (): void => void read().then((fields) => send({ type, ...fields }), () => undefined);
      timers.push(setInterval(once, ms));
      once();
      return once;
    };

    const act = async (m: Record<string, unknown>): Promise<boolean> => {
      if (m.type === "key-add" && isText(m.service) && isText(m.value)) return deps.keys.set(m.service, m.value);
      if (m.type === "key-delete" && isText(m.service)) return deps.keys.set(m.service, undefined);
      if (m.type === "notice" && isText(m.title) && isText(m.body) && isText(m.link)) return deps.notice({ title: m.title, body: m.body, link: m.link });
      if (m.type === "awake" && typeof m.on === "boolean") return deps.awake(m.on);
      deps.log("the kernel asked for something this Studio doesn't know");
      return false;
    };

    let greeted = false;
    const take = (line: string): void => {
      if (over) return;
      let m: unknown;
      try {
        m = JSON.parse(line);
      } catch {
        m = undefined;
      }
      if (!isRecord(m)) return deps.log("a line from the kernel was dropped: it is not a message");
      if (m.type === "hello" && !greeted) {
        greeted = true;
        fits = m.version === PIPE_VERSION;
        if (!fits) {
          giveUp("the kernel and this Studio don't fit together: one of them is too old");
          return;
        }
        send({ type: "keys", keys: deps.keys.all() });
        sendPower = report("power", deps.power, POWER_EVERY_MS);
        report("computer", deps.computer, COMPUTER_EVERY_MS);
      } else if (m.type === "ready" && typeof m.port === "number") {
        const { port } = m;
        void deps.answers(port).then((yes) => {
          if (over) return;
          if (!yes) return giveUp("Windows can't reach the kernel on its port");
          clearTimeout(timers[0]);
          state = { state: "running", port };
          sendRest = (on) => send({ type: "rest", on });
          deps.log("the kernel is running");
          tried?.(true);
          tried = undefined;
        });
      } else if (m.type === "resting" && typeof m.running === "number") {
        rested?.(m.running);
      } else if (typeof m.id === "number") {
        const { id } = m;
        void act(m).then((ok) => send({ type: "done", id, ok }), () => send({ type: "done", id, ok: false }));
      } else deps.log("a message from the kernel was dropped: it is not known here");
    };
    const read = lineReader(take);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (text: string) => {
      if (!over && !read(text)) giveUp("the kernel sent a line that is too long");
    });
  };

  return {
    state: () => state,
    begin: () => {
      if (state.state === "stopped") startOnce();
    },
    powerChanged: () => sendPower(),
    fits: () => fits,
    rest: (on) =>
      new Promise((done) => {
        sendRest?.(on);
        if (!on || sendRest === undefined) return done(undefined);
        const settle = (running?: number): void => {
          clearTimeout(timer);
          rested = undefined;
          done(running);
        };
        const timer = setTimeout(settle, REST_ANSWER_MS);
        rested = settle;
      }),
    stop: () =>
      new Promise((done) => {
        clearTimeout(again);
        again = undefined;
        if (endNow === undefined) {
          state = { state: "stopped" };
          return done();
        }
        whenEnded = done;
        endNow();
      }),
    attempt: () =>
      new Promise((done) => {
        tried = done;
        startOnce();
      }),
  };
}
