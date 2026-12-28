// What only the computer Studio runs on can do. Types only.
import type { KeychainDeleter, KeychainReader, KeychainWriter } from "../auth/keychain.js";
import type { AwakeHold } from "../health/keep-awake.js";
import type { BatteryReading, PowerReading } from "../health/power.js";
import type { HealthDeps } from "../health/sample.js";
import type { OsSleepRead } from "../loop/system-wake.js";
import type { DeliveryOutcome, NotifierChoice } from "../notifications/notifier.js";

/** The computer the owner sits at. On Windows the kernel itself runs in a Linux of Studio's own (D238). */
export type Computer = "mac" | "windows";

export interface Host {
  /** Names the computer in the kernel's sentences (`words.ts`), and says which rules of that computer hold. */
  readonly computer: Computer;
  /** Saved keys, by service name. Answers at once, and keeps nothing in a file of Studio's. */
  readonly secrets: KeychainReader & KeychainWriter & KeychainDeleter;
  readonly notices: {
    /** What a post would use now. */
    readonly choice: () => NotifierChoice;
    /** Posts once. A failed post is an outcome, never a throw. */
    readonly post: (n: { readonly id: number; readonly title: string; readonly body: string }) => Promise<DeliveryOutcome>;
  };
  /** A new "stay awake" request, not started. */
  readonly awake: () => AwakeHold;
  /** Each answers `undefined` for what the computer does not say. */
  readonly power: {
    readonly now: () => PowerReading | undefined;
    /** `now` and the battery's own estimate, without blocking. */
    readonly battery: () => Promise<BatteryReading | undefined>;
    /** Ms asleep since the computer started. */
    readonly asleepSinceBoot: () => number | undefined;
    readonly lastSleep: OsSleepRead;
    /**
     * Only on a computer that sends these by itself, so asking costs nothing. True while what it sent last is too old to
     * use, as right after a sleep: then each answers `undefined`, and `loop/system-wake.ts` waits a little for the new one.
     */
    readonly awaited?: () => boolean;
  };
  /** What System health reads the machine through. */
  readonly machine: HealthDeps;
  /** The computer's name as Loomwright's scripts see it: a run's claim is matched by it. */
  readonly computerName: () => string;
}

/** Studio has nothing to keep keys with on this kind of computer, so it does not run there. */
export class NoHostError extends Error {
  constructor(platform: string) {
    super(`Studio can't run on this kind of computer yet (${platform}): it has no safe place to keep your keys here`);
    this.name = "NoHostError";
  }
}
