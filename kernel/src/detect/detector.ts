// D143: one cached reading of this Mac plus each ready provider's model list, for `GET /detect`. Read on demand only
// (Team's inspector and New crew member form and Loomwright's AI routing tab ask), reused for ten minutes, and refreshed when the owner clicks Check again. Two
// requests at once share one reading. Nothing runs on a timer: an idle kernel probes nothing.
import { readMachine } from "./machine.js";
import type { MachineDeps, MachineReading } from "./machine.js";
import { ModelCache, sdkModelLister } from "./models.js";
import type { ModelLister, ModelRow, ModelsReading } from "./models.js";
import { SignIns } from "./sign-ins.js";
import type { SignInDeps, SignInsReading } from "./sign-ins.js";

/** A provider whose models can be listed: its id, whether its credential is usable now, and the env a session gets. */
export interface ModelSource {
  readonly id: string;
  readonly ready: () => boolean;
  readonly env: () => Record<string, string>;
}

export interface DetectReading {
  readonly machine: MachineReading;
  /** Per provider id. */
  readonly models: Readonly<Record<string, ModelsReading>>;
}

/** What a route sees: reads only. */
export interface DetectorView {
  read(options?: { readonly force?: boolean }): Promise<DetectReading>;
  /** D201: the sign-ins of Grok and Cursor, asked apart so `read` starts neither. Absent: the routes refuse. */
  signIns?(options?: { readonly force?: boolean }): Promise<SignInsReading>;
  /** D197: the levels `model` takes on `providerId`, from the longest list read so far; `undefined` when it is not in one. Starts no read. */
  effortLevelsOf?(providerId: string, model: string): readonly string[] | undefined;
  /** The longest list of `providerId`'s models read so far; `undefined` before the first. Starts no read. */
  modelsOf?(providerId: string): readonly ModelRow[] | undefined;
}

export const DETECT_TTL_MS = 10 * 60_000;

export interface DetectorDeps {
  readonly machine?: (deps: MachineDeps) => Promise<MachineReading>;
  readonly machineDeps?: MachineDeps;
  readonly lister?: ModelLister;
  readonly signIns?: SignInDeps;
  readonly now?: () => Date;
}

export class Detector implements DetectorView {
  readonly #sources: () => readonly ModelSource[];
  readonly #deps: DetectorDeps;
  readonly #cache = new ModelCache();
  #last: { readonly at: number; readonly reading: DetectReading } | undefined;
  #inFlight: Promise<DetectReading> | undefined;
  /** A forced read asked for while another read was in flight: it starts once that one settles. */
  #forcedNext: Promise<DetectReading> | undefined;

  readonly #signIns: SignIns;

  constructor(sources: () => readonly ModelSource[], deps: DetectorDeps = {}) {
    this.#sources = sources;
    this.#deps = deps;
    this.#signIns = new SignIns((options) => this.read(options), { ...(deps.now === undefined ? {} : { now: deps.now }), ...deps.signIns });
  }

  effortLevelsOf(providerId: string, model: string): readonly string[] | undefined {
    return this.#cache.get(providerId)?.rows.find((m) => m.value === model || m.resolved === model)?.effort;
  }

  modelsOf(providerId: string): readonly ModelRow[] | undefined {
    return this.#cache.get(providerId)?.rows;
  }

  read(options: { readonly force?: boolean } = {}): Promise<DetectReading> {
    if (this.#inFlight !== undefined) {
      if (options.force !== true) return this.#inFlight;
      // "Check again" must answer a probe started after the click, not a read already under way (the owner may have
      // just installed or logged in). It queues one fresh read behind the one in flight, success or failure; further
      // forced clicks meanwhile share it, so a burst of clicks probes twice at most.
      this.#forcedNext ??= this.#inFlight
        .catch(() => undefined)
        .then(() => {
          this.#forcedNext = undefined;
          return this.read({ force: true });
        });
      return this.#forcedNext;
    }
    const now = (this.#deps.now ?? (() => new Date()))();
    if (options.force !== true && this.#last !== undefined && now.getTime() - this.#last.at < DETECT_TTL_MS && now.getTime() >= this.#last.at) {
      return Promise.resolve(this.#last.reading);
    }
    const job = this.#readFresh(now).finally(() => {
      this.#inFlight = undefined;
    });
    this.#inFlight = job;
    return job;
  }

  signIns(options: { readonly force?: boolean } = {}): Promise<SignInsReading> {
    return this.#signIns.read(options);
  }

  async #readFresh(now: Date): Promise<DetectReading> {
    const machineRead = (this.#deps.machine ?? readMachine)(this.#deps.machineDeps ?? {});
    const lister = this.#deps.lister ?? sdkModelLister;
    const at = now.toISOString();
    const models: Record<string, ModelsReading> = {};
    // One provider at a time: each list starts a CLI process, and the machine may be busy.
    for (const source of this.#sources()) {
      let ready = false;
      try {
        ready = source.ready();
      } catch {
        ready = false;
      }
      let listed = false;
      if (ready) {
        try {
          const rows = await lister(source.env());
          this.#cache.record(source.id, rows, at);
          listed = rows.length > 0;
        } catch {
          // list_failed below, with any earlier list kept
        }
      }
      const kept = this.#cache.get(source.id);
      // A good read now answers the longest list kept (which may be an earlier, longer read: its `read_at` says when).
      models[source.id] =
        listed && kept !== undefined
          ? { status: "ok", read_at: kept.read_at, rows: kept.rows }
          : { status: "unavailable", reason: ready ? "list_failed" : "provider_not_ready", read_at: kept?.read_at ?? null, rows: kept?.rows ?? [] };
    }
    const reading: DetectReading = { machine: await machineRead, models };
    this.#last = { at: now.getTime(), reading };
    return reading;
  }
}
