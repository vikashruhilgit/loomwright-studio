// The kernel's update on Windows, wired to the keeper.
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { KernelRun } from "../keeper/run";
import { writeAtomically } from "../write-atomically";
import { SCRIPT_WITHIN_MS, cameWith, kernelFolder } from "./linux";
import { createUpdate } from "./update";
import type { KernelFolder, SavedUpdate, Update } from "./update";

export const UPDATE_FILENAME = "update.json";
const AT = ["changing", "no_start", "interrupted"] as const;

/** Nothing came with a development run, so there is nothing to look for in Linux. */
const NO_FOLDER: KernelFolder = { build: async () => undefined, copy: async () => "failed", swap: async () => false, back: async () => true, clean: async () => true };

export async function readSaved(file: string): Promise<SavedUpdate | undefined> {
  try {
    const m = JSON.parse(await readFile(file, "utf8")) as Partial<SavedUpdate> | null;
    const at = AT.find((one) => one === m?.at);
    return typeof m?.build === "string" && at !== undefined ? { build: m.build, at } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether an update that was cut off may still be at work in Linux: a script there goes on when its keeper has ended. A
 * keeper that starts then would go back in the middle of it. `goneMs` is how long no keeper has been there.
 */
export const mayBeAtWork = async (dir: string, goneMs: number): Promise<boolean> => goneMs < SCRIPT_WITHIN_MS && (await readSaved(join(dir, UPDATE_FILENAME)))?.at === "changing";

/** How many sessions the kernel's own status lists. It lists only those that run. */
export async function runningIn(port: number, token: string): Promise<number | undefined> {
  try {
    const answer = await fetch(`http://127.0.0.1:${port}/status`, { redirect: "error", headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
    const { sessions } = (await answer.json()) as { sessions?: unknown };
    return answer.ok && Array.isArray(sessions) ? sessions.length : undefined;
  } catch {
    return undefined;
  }
}

export async function setUpUpdate(deps: { readonly dir: string; readonly resources: string; readonly run: KernelRun; readonly token: () => string | undefined; readonly log: (line: string) => void }): Promise<Update> {
  const file = join(deps.dir, UPDATE_FILENAME);
  const came = await cameWith(deps.resources);
  return createUpdate({
    offered: came?.build,
    folder: came === undefined ? NO_FOLDER : kernelFolder(deps.resources, came),
    run: deps.run,
    async running() {
      const now = deps.run.state();
      const token = deps.token();
      return now.state === "running" && token !== undefined ? runningIn(now.port, token) : undefined;
    },
    read: () => readSaved(file),
    write: (saved) => (saved === undefined ? rm(file, { force: true }) : writeAtomically(file, `${JSON.stringify(saved)}\n`, { flush: true })),
    sleep: (ms) => sleep(ms),
    now: Date.now,
    log: deps.log,
  });
}
