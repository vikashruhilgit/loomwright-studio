// A talk with Wright (D216, D221): opens the microphone when the owner presses Start talk, and closes it when the talk
// ends. The listening helper (`listener/`) holds the microphone and turns sound into words on this Mac; this file starts
// it, passes its words to the window, and kills it. The same helper speaks Wright's answers: sentences come from the window and go
// to its input, so killing it silences the voice too.
//
// - The microphone is open only while the helper runs, and the helper runs only during a talk. It is killed (SIGKILL,
//   nothing to wait for) on hold, End talk, the window closing, reloading or crashing, quitting, sleep, a dark or locked screen, the
//   longest time and any error. The helper also ends itself when its input closes, so it can't outlive a Studio that was killed.
// - Muted (D310), that helper is killed as well, and another run of the same program only speaks: it never opens a microphone, and
//   of its lines only those about the voice count. If it stops working, the voice has failed and the talk goes on.
// - No sound reaches this process, and no words are written or logged here.
// - The helper's lines are checked like any other input: an unknown or oversized one is dropped.
// - It never asks macOS. Start answers the permission's state, and the window shows what to do.
//
// Test seam, the same as `microphone.ts`: under `STUDIO_APP_FAKE_OS=1`, in an unpackaged run only, there is no helper and no
// microphone. `talk-fake.jsonl` holds the lines it would say, read as they are added; `talk-calls.json` records each time the microphone opens and closes, and
// `talk-spoken.jsonl` what it was told to say.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MicrophoneState, TalkEnd, TalkEvent, TalkSpeak, TalkStart } from "../src/api/contract";

export const TALK_FAKE_FILENAME = "talk-fake.jsonl";
export const TALK_CALLS_FILENAME = "talk-calls.json";
export const TALK_SPOKEN_FILENAME = "talk-spoken.jsonl";
/** How long before the longest time the window is told. */
export const NOTICE_MS = 60_000;
/** Loading the model and trying every way to open the sound takes under 12 s. */
export const READY_LIMIT_MS = 20_000;
const LINE_LIMIT = 20_000;

/** One talk's helper. `tell` writes a line to it; `close` ends it, its ears and its voice, at once. */
interface Helper {
  readonly close: () => void;
  readonly tell: (line: string) => void;
}

/** The part that hears, and speaks. */
export interface Ears {
  /** Why this Mac or this build can't listen at all. */
  problem(): "older" | "missing" | null;
  /** Starts listening. `close` ends it at once, and nothing is heard after it. */
  open(on: HelperSays): Helper;
  /** Only speaks. It never opens the microphone (D310). */
  speak(on: HelperSays): Helper;
}
interface HelperSays {
  readonly line: (line: string) => void;
  readonly gone: () => void;
}

export function helperDir(isPackaged: boolean, resources: string, appPath: string): string {
  return isPackaged ? join(resources, "listener") : join(appPath, "dist-listener");
}

export function macEars(mac: { readonly platform: NodeJS.Platform; readonly arch: string; readonly macos: string; readonly dir: string }): Ears {
  const helper = join(mac.dir, "wright-listener");
  const run = (args: readonly string[], on: HelperSays): Helper => {
    // Its input takes what Wright says. It closes with this process, and the helper ends when it does.
    const child = spawn(helper, [...args], { stdio: ["pipe", "pipe", "ignore"], env: {} });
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
      tell: (line) => void (open && child.stdin.write(`${line}\n`)),
    };
  };
  return {
    problem() {
      if (mac.platform !== "darwin" || mac.arch !== "arm64" || Number.parseInt(mac.macos, 10) < 26) return "older";
      return existsSync(helper) ? null : "missing";
    },
    open: (on) => run(["listen", join(mac.dir, "smart-turn-v3.2.onnx")], on),
    speak: (on) => run(["speak"], on),
  };
}

/** Never touches the microphone. A test adds lines to the file while Studio runs. It hears everything until a line says `deaf`. */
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
  const run = (on: HelperSays, hears: boolean): Helper => {
    if (hears) record("open");
    let next = read().length;
    let deaf = false;
    on.line('{"t":"ready"}');
    const timer = setInterval(() => {
      const lines = read();
      while (next < lines.length) {
        const line = lines[next++] ?? "";
        if (line === "gone") on.gone();
        else if (line === "deaf") deaf = true;
        else on.line(line);
      }
    }, 25);
    return {
      close() {
        clearInterval(timer);
        if (hears) record("close");
      },
      tell(line) {
        const { t, n } = JSON.parse(line) as { t: string; n: number };
        if (t === "ring") setTimeout(() => on.line(JSON.stringify({ t: "voice", s: "done", n })), 0);
        if (t === "watched" && !deaf) setTimeout(() => on.line(JSON.stringify({ t, n, ok: true })), 0);
        if (t !== "watch" && t !== "watched" && t !== "ring") appendFileSync(join(dir(), TALK_SPOKEN_FILENAME), `${line}\n`);
      },
    };
  };
  return {
    problem: () => (["older", "missing"] as const).find((p) => read()[0] === p) ?? null,
    open: (on) => run(on, true),
    speak: (on) => run(on, false),
  };
}

const FAILURES: ReadonlySet<string> = new Set(["files", "permission", "sound"]);

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** What the window asked the voice for, or `null` for anything else. */
export function parseSpeak(part: unknown): TalkSpeak | null {
  if (typeof part !== "object" || part === null) return null;
  const { t, n, i, text } = part as Record<string, unknown>;
  if (!isCount(n)) return null;
  if (t === "end" || t === "hush") return { t, n };
  return t === "say" && isCount(i) && typeof text === "string" && text.trim() !== "" && text.length <= LINE_LIMIT ? { t, n, i, text } : null;
}

/** The helper's answer whether it heard everything since `watch` (D243). */
export function parseWatched(line: string): { readonly n: number; readonly ok: boolean } | null {
  try {
    const o = JSON.parse(line) as Record<string, unknown> | null;
    return o?.t === "watched" && isCount(o.n) && typeof o.ok === "boolean" ? { n: o.n, ok: o.ok } : null;
  } catch {
    return null;
  }
}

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
  if (o.t === "about" && typeof o.faint === "boolean" && typeof o.noise === "boolean") return { t: "about", faint: o.faint, noise: o.noise };
  if ((o.t === "live" || o.t === "turn") && typeof o.text === "string" && o.text.length <= LINE_LIMIT) return { t: o.t, text: o.text };
  if (o.t === "voice" && isCount(o.n)) {
    if (o.s === "on" && isCount(o.i)) return { t: "voice", s: "on", n: o.n, i: o.i };
    if (o.s === "done" || o.s === "cut" || o.s === "failed") return { t: "voice", s: o.s, n: o.n };
  }
  if (o.t === "failed") return { t: "ended", why: typeof o.why === "string" && FAILURES.has(o.why) ? (o.why as TalkEnd) : "broken" };
  return null;
}

export interface Talk {
  start(): Promise<TalkStart>;
  /** Closes the microphone before it returns. Does nothing when no talk is on. */
  stop(why: TalkEnd): void;
  /** Closes the microphone before it returns, and the next `start` goes on with the same talk. */
  hold(): void;
  /** Closes the microphone before it returns, and the voice goes on; the next `start` opens it again. A talk on hold goes on muted. `false`: there is no talk. */
  mute(): boolean;
  /** A sentence for Wright's voice, or its end (`TalkSpeak`, untrusted). Does nothing when no talk is on. */
  speak(part: unknown): void;
  /** Studio's own lines, in the same voice; `own` tells how they are getting on, by the number answered here. `undefined` when no talk is on. */
  say(lines: readonly string[]): number | undefined;
  /** The tone that says the phrase was heard, answered like `say`. */
  ring(): number | undefined;
  /** Ends them. */
  hush(n: number): void;
  /** `watch`: from now on, the helper notices whether it hears everything. `watched`: it answers that, by `gate.watched`. */
  watch(t: "watch" | "watched", n: number): void;
  /** Whether a talk is on, or about to be, muted or not. */
  on(): boolean;
  /** Whether the microphone is open. */
  hears(): boolean;
}

/** What stands between the helper and the window (D243, `voice-approval.ts`). */
export interface TalkGate {
  /** Before the microphone opens: for a new talk, or one that was on hold. Answers why it may not open, or `null`. */
  begin(fresh: boolean): Promise<TalkStart | null>;
  /** What the window is told of `event`, or `null` for nothing. */
  hears(event: TalkEvent): TalkEvent | null;
  /** How Studio's own lines are getting on. */
  voiced(event: { readonly s: "on"; readonly n: number; readonly i: number } | { readonly s: "done" | "cut" | "failed"; readonly n: number }): void;
  /** Whether everything since `watch` was heard. */
  watched(answer: { readonly n: number; readonly ok: boolean }): void;
  /** A sentence of the window's, as it may be said. */
  aloud(text: string): string;
  /** The microphone closed. */
  end(): void;
  /** The window's voice waits. */
  busy(): boolean;
}
const OPEN: TalkGate = { begin: async () => null, hears: (event) => event, voiced: () => undefined, watched: () => undefined, aloud: (text) => text, end: () => undefined, busy: () => false };

/** What puts a talk on hold instead of ending it (D221). */
const HOLDS: ReadonlySet<string> = new Set(["locked", "asleep", "dark"] satisfies TalkEnd[]);

export function createTalk(parts: { readonly ears: Ears; readonly microphone: () => Promise<MicrophoneState>; readonly voice: () => Promise<{ readonly name: string; readonly wordsPerMinute: number } | null>; /** The longest talk, `null` for no limit. */ readonly longest: () => Promise<number | null>; readonly tell: (event: TalkEvent) => void; readonly gate?: TalkGate }): Talk {
  const gate = parts.gate ?? OPEN;
  let now: { /** The microphone is open. */ readonly hears: boolean; readonly close: () => void; readonly speak: (part: TalkSpeak | { readonly t: "ring"; readonly n: number }) => void; readonly watch: (t: "watch" | "watched", n: number) => void } | undefined;
  // The voice takes one row of rising numbers. The window's are moved up by one for each of Studio's own between them.
  let top = 0;
  let shift = 0;
  /** The window's number for each of those, `null` for Studio's own. */
  const whose = new Map<number, number | null>();
  /** Bumped by every stop, so a Start still reading the permission doesn't open the microphone after it. */
  let stops = 0;
  /** How long this talk had the microphone before its last hold. Time on hold doesn't count towards the longest. */
  let used = 0;
  let longest: number | null = null;
  let held = false;
  /** Starts that haven't opened the microphone yet, and what lets them go when a stop comes first. */
  const starting = new Set<() => void>();

  const stop = (why: TalkEnd | "hold"): void => {
    stops += 1;
    for (const release of starting) release();
    const ending = now;
    now = undefined;
    // Sleep and a lock come together, so the second finds a talk that is on hold already.
    held = why === "hold" || HOLDS.has(why) ? held || ending !== undefined : false;
    if (ending === undefined) return;
    ending.close();
    gate.end();
    if (why === "hold") return;
    // The window ended this one itself, or is gone. Told late, it would end the owner's next talk.
    if (why !== "stopped") parts.tell({ t: "ended", why });
  };

  const hearing = (): boolean => now?.hears === true;
  /** Starts the helper: the one that listens and speaks, or the one that only speaks. */
  const launch = (hears: boolean): void => {
    const opened = performance.now();
    const left = longest === null ? null : Math.max(0, longest - used);
    const ends = left === null ? undefined : setTimeout(() => stop("longest"), left);
    const notice = left === null ? undefined : setTimeout(() => parts.tell({ t: "last-minute" }), Math.max(0, left - NOTICE_MS));
    const ready = hears ? setTimeout(() => stop("sound"), READY_LIMIT_MS) : undefined;
    let ended = false;
    /** The one that only speaks stopped working. */
    let silent = false;
    /** The answer that isn't over yet. */
    let saying: number | undefined;
    let ears: Helper | undefined;
    // The voice is read as each answer begins, so a change in Settings counts from the next one. In order, except `hush`.
    let spoken = Promise.resolve();
    let answer = -1;
    const readVoice = async (n?: number): Promise<void> => {
      const chosen = await parts.voice().catch(() => null);
      if (ended) return;
      if (chosen !== null) ears?.tell(JSON.stringify({ t: "voice", name: chosen.name, speed: chosen.wordsPerMinute }));
      else if (n !== undefined) voiced({ t: "voice", s: "failed", n });
    };
    const voiced = (event: Extract<TalkEvent, { t: "voice" }>): void => {
      if (event.s !== "on" && event.n === saying) saying = undefined;
      const n = whose.get(event.n);
      if (n === null) gate.voiced(event);
      else if (n !== undefined) parts.tell({ ...event, n });
    };
    const lost = (): void => {
      if (ended || silent) return;
      silent = true;
      if (saying !== undefined) voiced({ t: "voice", s: "failed", n: saying });
    };
    now = {
      hears,
      close() {
        ended = true;
        used += performance.now() - opened;
        clearTimeout(ends);
        clearTimeout(notice);
        clearTimeout(ready);
        ears?.close();
      },
      watch: (t: "watch" | "watched", n: number) => ears?.tell(JSON.stringify({ t, n })),
      speak(part: TalkSpeak | { readonly t: "ring"; readonly n: number }) {
        if (part.t === "hush" || part.t === "ring") return ears?.tell(JSON.stringify(part));
        spoken = spoken.then(async () => {
          if (ended) return;
          if (part.t === "say") saying = part.n;
          if (silent) return part.t === "say" ? voiced({ t: "voice", s: "failed", n: part.n }) : undefined;
          if (part.n !== answer) await readVoice((answer = part.n));
          if (!ended) ears?.tell(JSON.stringify(part));
        });
      },
    };
    const says: HelperSays = {
      line(line) {
        const watched = ended || !hears ? null : parseWatched(line);
        if (watched !== null) return gate.watched(watched);
        const event = ended ? null : parseLine(line);
        if (event === null) return;
        if (event.t === "voice") return voiced(event);
        // It has no microphone, so whatever else it says is nothing that was heard.
        if (!hears) return event.t === "ended" ? lost() : undefined;
        if (event.t === "ready") clearTimeout(ready);
        if (event.t === "ended") return stop(event.why);
        const told = gate.hears(event);
        if (told !== null) parts.tell(told);
      },
      gone: () => {
        if (!hears) lost();
        else if (!ended) stop("broken");
      },
    };
    ears = hears ? parts.ears.open(says) : parts.ears.speak(says);
    // It can fail inside `open`, before there was anything to close.
    if (ended) ears.close();
    // Loading a voice takes a moment, so it is done before there is anything to say.
    else spoken = readVoice();
  };

  return {
    stop,
    hold: () => stop("hold"),
    on: () => now !== undefined || starting.size > 0,
    speak(part) {
      const checked = parseSpeak(part);
      if (checked === null || now === undefined || gate.busy()) return;
      const n = checked.n + shift;
      top = Math.max(top, n);
      whose.set(n, checked.n);
      now.speak(checked.t === "say" ? { ...checked, n, text: gate.aloud(checked.text) } : { ...checked, n });
    },
    say(lines) {
      if (now === undefined) return undefined;
      const n = (top += 1);
      shift += 1;
      whose.set(n, null);
      lines.forEach((text, i) => now?.speak({ t: "say", n, i, text }));
      now.speak({ t: "end", n });
      return n;
    },
    ring() {
      if (now === undefined) return undefined;
      const n = (top += 1);
      shift += 1;
      whose.set(n, null);
      now.speak({ t: "ring", n });
      return n;
    },
    hush: (n) => now?.speak({ t: "hush", n }),
    watch: (t, n) => now?.watch(t, n),
    hears: hearing,
    mute() {
      if (now === undefined && !held) return false;
      stops += 1;
      // Not opened yet: it stays off.
      for (const release of starting) release();
      const ending = now;
      if (ending?.hears !== false) {
        now = undefined;
        ending?.close();
        launch(false);
      }
      gate.end();
      held = false;
      return true;
    },
    async start() {
      if (hearing()) return "started";
      const problem = parts.ears.problem();
      if (problem !== null) return problem;
      const before = stops;
      const fresh = now === undefined && !held;
      let release = (): void => undefined;
      const stopped = new Promise<null>((done) => (release = () => done(null)));
      starting.add(release);
      let limit: number | null;
      let refusal: TalkStart | null;
      try {
        const allowed = await parts.microphone();
        if (allowed !== "allowed") return allowed;
        // A talk that goes on keeps the limit it began with.
        limit = fresh ? await parts.longest() : longest;
        // It may wait for macOS, which asks the owner something. A stop doesn't wait with it.
        refusal = before !== stops ? null : await Promise.race([gate.begin(fresh), stopped]);
      } finally {
        starting.delete(release);
      }
      if (hearing()) return "started";
      // Ended before it began: by the owner, whose window no longer waits for this, or by a lock, which must not read as a talk.
      if (before !== stops) return "unknown";
      if (refusal !== null) return refusal;
      if (fresh) {
        [used, longest] = [0, limit];
        // A new helper, and it may be a new window that counts from one again.
        [top, shift] = [0, 0];
        whose.clear();
      }
      held = false;
      // Until here a muted talk's voice went on.
      const muted = now;
      now = undefined;
      muted?.close();
      launch(true);
      return "started";
    },
  };
}
