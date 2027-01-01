// A Mac played from a file, for the screen tests, in an unpackaged run only. The file is read at every question, so a test
// changes the Mac while the app looks at it. What Studio asked of it is written beside the file, one word a line.
import { appendFile, readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import type { MacReading, MacTools } from "../../src/api/mac-setup";
import type { InstalledKernel, Installed, MacSteps, SavedMacSetup, Unpacked } from "./mac-setup";

export const PLAYED_MAC_ENV = "STUDIO_APP_PLAYED_MAC";

export interface PlayedMac {
  readonly place?: "disk" | "elsewhere";
  readonly reading: MacReading;
  readonly installed?: InstalledKernel;
  readonly saved?: SavedMacSetup;
  /** How far the copy is, or how it ended. */
  readonly copy?: number | Unpacked;
  /** Left out: it is still at it. */
  readonly install?: Installed;
  readonly kernel?: boolean;
  readonly sessions?: number;
  readonly tools?: MacTools;
}

export const playedMacFile = (env: Readonly<Record<string, string | undefined>>, isPackaged: boolean): string | undefined => (isPackaged ? undefined : env[PLAYED_MAC_ENV] || undefined);

export const PLAYED_VERSION = "0.0.2+new";

export async function playedMac(file: string): Promise<MacSteps> {
  let last = JSON.parse(await readFile(file, "utf8")) as PlayedMac;
  const now = async (): Promise<PlayedMac> => {
    try {
      last = JSON.parse(await readFile(file, "utf8")) as PlayedMac;
    } catch {
      // Being written.
    }
    return last;
  };
  const asked = (what: string): Promise<void> => appendFile(`${file}.asked`, `${what}\n`);
  let saved: SavedMacSetup | undefined;
  return {
    version: PLAYED_VERSION,
    place: () => last.place ?? "applications",
    read: async () => (await now()).reading,
    installed: async () => (await now()).installed ?? "none",
    saved: async () => saved ?? (await now()).saved ?? {},
    save: async (next) => {
      saved = next;
      await asked(`save ${JSON.stringify(next)}`);
    },
    async unpack(progress, stopped) {
      await asked("unpack");
      for (; ; await sleep(50)) {
        if (stopped()) return "stopped";
        const { copy } = await now();
        if (typeof copy === "string") return copy;
        progress(copy ?? 0);
      }
    },
    async install() {
      await asked("install");
      for (; ; await sleep(50)) {
        const { install } = await now();
        if (install !== undefined) return install;
      }
    },
    installing: async () => false,
    clean: async () => undefined,
    async sessions() {
      const { kernel, sessions } = await now();
      return kernel === true ? (sessions ?? 0) : "no_kernel";
    },
    tools: async () => (await now()).tools ?? { git: false, gh: "missing", loomwright: false },
    help: (what) => asked(`help ${what}`),
  };
}
