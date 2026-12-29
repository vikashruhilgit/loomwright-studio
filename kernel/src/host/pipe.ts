// The host at the other end of the kernel's own input and output: on Windows, a program there that starts this kernel in
// Studio's Linux (D238). One JSON object a line, each way. The messages are in docs/architecture/host.md.
//
// Saved keys come in once, at the start, and stay in this process's memory: never in a file, an argument, an
// environment or a log. So no line is ever logged, only what was wrong with it.
import { hostname } from "node:os";
import type { Readable, Writable } from "node:stream";
import { WRITE_ARG } from "../auth/keychain.js";
import type { AwakeHold } from "../health/keep-awake.js";
import type { BatteryReading } from "../health/power.js";
import { REAL_DEPS } from "../health/sample.js";
import type { ComputerReading } from "../health/types.js";
import { deepLinkFor } from "../notifications/record.js";
import type { DeliveryOutcome } from "../notifications/notifier.js";
import type { Host } from "./types.js";

export const HOST_PIPE_VERSION = 1;
/** A longer line is dropped whole. Every saved key together is a few tens of KB. */
export const MAX_LINE_BYTES = 1024 * 1024;
/** How long the start waits for the keys. */
export const KEYS_TIMEOUT_MS = 30_000;
/** How long an answer to a notification or an awake request is waited for. */
export const ANSWER_TIMEOUT_MS = 10_000;
/** An older reading of the power or the figures is no longer the computer's: it reads as "not known". */
export const READING_FRESH_MS = 60_000;
/** How long one "rest" of the host's holds new sessions back. It asks again every few seconds while it waits. */
export const REST_MS = 30_000;
/** How soon a refused awake request is made again. */
const AWAKE_RETRY_MS = 60_000;

/** The host gave no keys: it closed the pipe, or said nothing in time. */
export class HostPipeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HostPipeError";
  }
}

export interface HostPipeOptions {
  readonly input: Readable;
  readonly output: Writable;
  /** One line of what went wrong, never a line's content. */
  readonly log: (line: string) => void;
  readonly keysTimeoutMs?: number;
  readonly answerTimeoutMs?: number;
  /** The kernel's clock (tests). */
  readonly now?: () => number;
}

export interface HostPipe {
  /** The host, once it has sent the keys. */
  readonly host: Promise<Host>;
  /** Resolves when the pipe is gone, from either end. */
  readonly closed: Promise<void>;
  /** Tells the host that the kernel answers on `port`. `running`: how many sessions run now, for the answer to a "rest". */
  readonly ready: (port: number, pid: number, running?: () => number) => void;
  /** Until when the host asked for no new session, because it is about to replace the kernel. Undefined: it didn't. */
  readonly restingUntil: () => Date | undefined;
}

/** Calls `onLine` with each whole line of `input` up to `max` bytes, and `onLong` once for each longer one. */
function readLines(input: Readable, max: number, onLine: (line: string) => void, onLong: () => void): void {
  let parts: Buffer[] = [];
  let size = 0;
  let long = false;
  const take = (part: Buffer): void => {
    size += part.length;
    if (size <= max) parts.push(part);
    else if (!long) {
      long = true;
      parts = [];
      onLong();
    }
  };
  input.on("data", (chunk: Buffer | string) => {
    let rest = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    for (let end = rest.indexOf(10); end !== -1; end = rest.indexOf(10)) {
      take(rest.subarray(0, end));
      if (!long) onLine(Buffer.concat(parts).toString("utf8"));
      parts = [];
      size = 0;
      long = false;
      rest = rest.subarray(end + 1);
    }
    take(rest);
  });
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** `{service: value}` with only names and values the kernel itself could have saved. */
function keysOf(v: unknown): Map<string, string> | undefined {
  if (!isRecord(v)) return undefined;
  const entries = Object.entries(v);
  if (!entries.every(([service, value]) => WRITE_ARG.test(service) && typeof value === "string" && WRITE_ARG.test(value))) return undefined;
  return new Map(entries as [string, string][]);
}

/** `v` as T when `ok` says so, null for null, and `undefined` for anything else (a missing field too). */
function orNull<T>(v: unknown, ok: (v: unknown) => v is T): T | null | undefined {
  return v === null || ok(v) ? v : undefined;
}
const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const isAmount = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const isPercent = (v: unknown): v is number => isAmount(v) && v <= 100;
const isTime = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(v) && Number.isFinite(Date.parse(v));

interface PowerMessage {
  readonly battery: BatteryReading;
  readonly asleep_ms: number | null;
  readonly sleep: { readonly slept_at: string; readonly woke_at: string } | null;
}

function powerOf(m: Record<string, unknown>): PowerMessage | undefined {
  const lid_closed = orNull(m.lid_closed, isBool);
  const plugged_in = orNull(m.plugged_in, isBool);
  const battery_percent = orNull(m.battery_percent, isPercent);
  const minutes_left = orNull(m.minutes_left, isAmount);
  const asleep_ms = orNull(m.asleep_ms, isAmount);
  const slept_at = orNull(m.slept_at, isTime);
  const woke_at = orNull(m.woke_at, isTime);
  if (lid_closed === undefined || plugged_in === undefined || battery_percent === undefined || minutes_left === undefined || asleep_ms === undefined || slept_at === undefined || woke_at === undefined || !isBool(m.charging)) return undefined;
  return {
    // `capabilities` are the Mac's own bits.
    battery: { lid_closed, plugged_in, battery_percent, capabilities: null, minutes_left: minutes_left === null || minutes_left < 1 ? null : Math.round(minutes_left), charging: m.charging },
    asleep_ms,
    sleep: slept_at === null || woke_at === null ? null : { slept_at, woke_at },
  };
}

function computerOf(m: Record<string, unknown>, at: string): ComputerReading | undefined {
  const cpu_percent = orNull(m.cpu_percent, isPercent);
  const memory_free_mb = orNull(m.memory_free_mb, isAmount);
  const memory_low = orNull(m.memory_low, isBool);
  const { memory_total_mb, disks } = m;
  if (cpu_percent === undefined || memory_free_mb === undefined || memory_low === undefined || !isAmount(memory_total_mb) || memory_total_mb === 0 || !Array.isArray(disks) || disks.length > 64) return undefined;
  const read: ComputerReading["disks"][number][] = [];
  for (const d of disks as unknown[]) {
    if (!isRecord(d) || typeof d.name !== "string" || !/^[^\p{C}]{1,60}$/u.test(d.name) || !isAmount(d.free_mb) || !isAmount(d.total_mb)) return undefined;
    read.push({ name: d.name, free_mb: d.free_mb, total_mb: d.total_mb });
  }
  return { at, cpu_percent, memory_total_mb, memory_free_mb, memory_low, disks: read };
}

export function openHostPipe(options: HostPipeOptions): HostPipe {
  const { input, output, log } = options;
  const answerTimeoutMs = options.answerTimeoutMs ?? ANSWER_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  let open = true;
  let close!: () => void;
  const closed = new Promise<void>((done) => {
    close = () => {
      open = false;
      done();
    };
  });
  // The newest of each, and when it came. A clock that went back makes neither old nor new: only the distance counts.
  let power: { readonly at: number; readonly value: PowerMessage } | undefined;
  let figures: { readonly at: number; readonly value: ComputerReading } | undefined;
  const fresh = <T>(r: { readonly at: number; readonly value: T } | undefined): T | undefined => (r !== undefined && Math.abs(now() - r.at) < READING_FRESH_MS ? r.value : undefined);
  let giveKeys: ((keys: Map<string, string>) => void) | undefined;
  let restingUntil: number | undefined;
  let running: (() => number) | undefined;

  const send = (message: Record<string, unknown>): void => {
    if (open) output.write(`${JSON.stringify(message)}\n`);
  };

  // What waits for a `done`, by id.
  let lastId = 0;
  const waiting = new Map<number, (ok: boolean) => void>();
  const ask = (message: Record<string, unknown>, answered: (ok: boolean) => void): number => {
    lastId += 1;
    const id = lastId;
    waiting.set(id, answered);
    send({ ...message, id });
    return id;
  };
  // Every `askSoon` still waiting. One reaction on `closed` serves them all: one each would stay there until the pipe closes.
  const soon = new Set<() => void>();
  void closed.then(() => soon.forEach((giveUp) => giveUp()));
  /** `ask`, answered `undefined` when nothing comes in time or the pipe closes. */
  const askSoon = (message: Record<string, unknown>): Promise<boolean | undefined> =>
    new Promise((done) => {
      if (!open) return done(undefined);
      const settle = (ok: boolean | undefined): void => {
        clearTimeout(timer);
        soon.delete(giveUp);
        done(ok);
      };
      const giveUp = (): void => {
        waiting.delete(id);
        settle(undefined);
      };
      const timer = setTimeout(giveUp, answerTimeoutMs);
      timer.unref();
      soon.add(giveUp);
      const id = ask(message, settle);
    });

  readLines(
    input,
    MAX_LINE_BYTES,
    (line) => {
      let m: unknown;
      try {
        m = JSON.parse(line);
      } catch {
        return log("host pipe: dropped a line that is not JSON");
      }
      if (isRecord(m) && m.type === "keys" && giveKeys !== undefined) {
        const keys = keysOf(m.keys);
        if (keys === undefined) return log("host pipe: dropped keys of the wrong shape");
        return giveKeys(keys);
      }
      if (isRecord(m) && (m.type === "power" || m.type === "computer")) {
        const at = now();
        const value = m.type === "power" ? powerOf(m) : computerOf(m, new Date(at).toISOString());
        if (value === undefined) return log(`host pipe: dropped a "${m.type}" message of the wrong shape`);
        if ("battery" in value) power = { at, value };
        else figures = { at, value };
        return;
      }
      if (isRecord(m) && m.type === "rest" && typeof m.on === "boolean") {
        // New sessions are held back before the running ones are counted, so none can start in between.
        restingUntil = m.on ? now() + REST_MS : undefined;
        if (!m.on || running === undefined) return;
        try {
          return send({ type: "resting", running: running() });
        } catch {
          return log("host pipe: the running sessions could not be counted");
        }
      }
      if (isRecord(m) && m.type === "done" && typeof m.id === "number" && typeof m.ok === "boolean") {
        const answered = waiting.get(m.id);
        waiting.delete(m.id);
        if (answered !== undefined) return answered(m.ok);
        // Asked, but no longer waited for: the answer came too late.
        if (Number.isInteger(m.id) && m.id > 0 && m.id <= lastId) return;
      }
      log("host pipe: dropped a line the kernel did not expect");
    },
    () => log(`host pipe: dropped a line longer than ${MAX_LINE_BYTES} bytes`),
  );
  for (const event of ["end", "close", "error"]) input.on(event, close);
  output.on("error", close);
  output.on("close", close);

  const host = new Promise<Host>((resolve, reject) => {
    const timer = setTimeout(() => reject(new HostPipeError("the host sent no keys in time")), options.keysTimeoutMs ?? KEYS_TIMEOUT_MS);
    giveKeys = (keys) => {
      giveKeys = undefined;
      clearTimeout(timer);
      resolve(makeHost(keys));
    };
    void closed.then(() => {
      clearTimeout(timer);
      reject(new HostPipeError("the host closed the pipe before it sent the keys"));
    });
  });
  send({ type: "hello", version: HOST_PIPE_VERSION });

  function makeHost(keys: Map<string, string>): Host {
    /** What the host is known to hold; `keys` is that with the changes it has not answered yet. */
    const held = new Map(keys);
    const unanswered = new Map<string, number>();
    const change = (service: string, message: Record<string, unknown>, value: string | undefined): void => {
      const put = (to: Map<string, string>, v: string | undefined): void => void (v === undefined ? to.delete(service) : to.set(service, v));
      put(keys, value);
      unanswered.set(service, (unanswered.get(service) ?? 0) + 1);
      ask(message, (ok) => {
        const left = (unanswered.get(service) ?? 1) - 1;
        unanswered.set(service, left);
        if (ok) return put(held, value);
        log(`host pipe: the host did not ${value === undefined ? "remove" : "save"} the key "${service}"`);
        // So the kernel never goes on as if a key were saved, or gone, that is not.
        if (left === 0) put(keys, held.get(service));
      });
    };

    const awakeFor = new Set<object>();
    let awake: "off" | "asked" | "on" = "off";
    let askedAt = Number.NEGATIVE_INFINITY;
    const awakeHold = (): AwakeHold => {
      const me = {};
      return {
        start: (now) => {
          awakeFor.add(me);
          if (awake !== "off" || (now >= askedAt && now - askedAt < AWAKE_RETRY_MS)) return;
          awake = "asked";
          askedAt = now;
          void askSoon({ type: "awake", on: true }).then((ok) => {
            if (awake === "asked") awake = ok === true ? "on" : "off";
          });
        },
        stop: () => {
          if (!awakeFor.delete(me) || awakeFor.size > 0) return;
          askedAt = Number.NEGATIVE_INFINITY;
          awake = "off";
          void askSoon({ type: "awake", on: false });
        },
        held: () => awakeFor.has(me) && awake === "on",
      };
    };

    return {
      // The program at the other end runs on Windows (D238): there is no other yet.
      computer: "windows",
      secrets: {
        read: (service) => keys.get(service),
        add: (service, account, secret) => {
          // Names the field, never the value.
          for (const [field, value] of [["service", service], ["account", account], ["secret", secret]] as const) {
            if (!WRITE_ARG.test(value)) throw new RangeError(`the key was not saved: its ${field} has a character that can't be kept`);
          }
          if (!open) throw new Error(`the key "${service}" was not saved: the host is gone`);
          if (keys.has(service)) throw new Error(`the key "${service}" was not saved: there is one already`);
          change(service, { type: "key-add", service, account, value: secret }, secret);
        },
        delete: (service) => {
          if (!open) throw new Error(`the key "${service}" was not removed: the host is gone`);
          if (!keys.has(service)) return false;
          change(service, { type: "key-delete", service }, undefined);
          return true;
        },
      },
      notices: {
        choice: () => ({ kind: "click", path: "the host" }),
        post: async (n): Promise<DeliveryOutcome> => {
          const ok = await askSoon({ type: "notice", title: n.title, body: n.body, link: deepLinkFor(n.id) });
          if (ok === true) return { status: "delivered", detail: "posted by the host", posted: true };
          return { status: "failed", detail: ok === false ? "the host could not post it" : "the host did not answer", posted: false };
        },
      },
      awake: awakeHold,
      power: {
        now: () => {
          const p = fresh(power)?.battery;
          return p === undefined ? undefined : { lid_closed: p.lid_closed, plugged_in: p.plugged_in, battery_percent: p.battery_percent, capabilities: null };
        },
        battery: async () => fresh(power)?.battery,
        asleepSinceBoot: () => fresh(power)?.asleep_ms ?? undefined,
        lastSleep: () => fresh(power)?.sleep ?? undefined,
        // A host that never says anything of the power is not waited for.
        awaited: () => power !== undefined && fresh(power) === undefined,
      },
      // This Linux's own figures, and beside them the whole computer's.
      machine: { ...REAL_DEPS, computer: () => fresh(figures) ?? null },
      // Loomwright's scripts run beside the kernel, so the name is this Linux's.
      computerName: hostname,
    };
  }

  return {
    host,
    closed,
    ready: (port, pid, count) => {
      running = count;
      send({ type: "ready", port, pid });
    },
    restingUntil: () => (restingUntil !== undefined && open && now() < restingUntil ? new Date(restingUntil) : undefined),
  };
}
