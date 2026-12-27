// The Mac: today's code for each part, unchanged. The one file that puts the Mac's own modules together.
import { hostname } from "node:os";
import { securityCliKeychain, securityCliKeychainDeleter, securityCliKeychainWriter } from "../auth/keychain.js";
import { caffeinateHold } from "../health/keep-awake.js";
import { readAsleepSinceBoot, readBattery, readPower } from "../health/power.js";
import { REAL_DEPS } from "../health/sample.js";
import { readOsSleep } from "../loop/system-wake.js";
import { chooseNotifier, postNotification } from "../notifications/notifier.js";
import type { Host } from "./types.js";

export function macHost(): Host {
  return {
    computer: "mac",
    secrets: { ...securityCliKeychain(), ...securityCliKeychainWriter(), ...securityCliKeychainDeleter() },
    notices: { choice: () => chooseNotifier(), post: (n) => postNotification(n, "") },
    awake: () => caffeinateHold(),
    power: { now: readPower, battery: readBattery, asleepSinceBoot: readAsleepSinceBoot, lastSleep: readOsSleep },
    machine: REAL_DEPS,
    computerName: hostname,
  };
}
