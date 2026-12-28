// A computer for tests: keys in memory, notices in a list, no battery, no machine figures. It starts no program.
// Types only from `src/`, so the run-wide setup can use it without loading the kernel.
import { homedir, hostname, tmpdir } from "node:os";
import type { Host } from "../src/host/types.js";

export interface StandInHost extends Host {
  readonly keys: Map<string, string>;
  readonly posted: { readonly id: number; readonly title: string; readonly body: string }[];
}

export function standInHost(): StandInHost {
  const keys = new Map<string, string>();
  const posted: StandInHost["posted"] = [];
  return {
    computer: "mac",
    keys,
    posted,
    secrets: {
      read: (service) => keys.get(service),
      // Like the Mac's: an item already there is not replaced.
      add: (service, _account, secret) => {
        if (keys.has(service)) throw new Error(`the stand-in already has a key for "${service}"`);
        keys.set(service, secret);
      },
      delete: (service) => keys.delete(service),
    },
    notices: {
      choice: () => ({ kind: "click", path: "stand-in" }),
      post: async (n) => {
        posted.push({ id: n.id, title: n.title, body: n.body });
        return { status: "delivered", detail: "posted by the stand-in", posted: true };
      },
    },
    awake: () => {
      let on = false;
      return { start: () => void (on = true), stop: () => void (on = false), held: () => on };
    },
    power: { now: () => undefined, battery: async () => undefined, asleepSinceBoot: () => undefined, lastSleep: () => undefined },
    machine: {
      exec: async () => ({ ok: false, stdout: "", message: "the stand-in runs no program" }),
      os: { platform: "linux", loadavg: () => [0, 0, 0], cpus: () => 1, totalmem: () => 0, freemem: () => 0, homedir: homedir(), tmpdir: tmpdir() },
      readText: () => undefined,
      fileExists: () => false,
      now: () => new Date(),
      selfPid: process.pid,
    },
    computerName: hostname,
  };
}
