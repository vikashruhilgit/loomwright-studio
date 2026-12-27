// The microphone permission (D216, D221): what macOS says about it, the one question, and the two pages of System
// Settings the Talk page points at. Nothing here opens the microphone, and the window is still refused every web
// permission (`main.ts`): this part only settles whether Studio may listen once talking is built.
//
// - macOS asks once per app, and only after the owner's press. Studio asks only while macOS says it was never asked.
// - A refusal changed later in System Settings needs a restart, by Electron's docs. So "allowed", in a run that has
//   seen a refusal, is answered as `restart`.
// - "No microphone" comes from macOS's own list of sound devices. An app's made-up device (a call app's, for
//   example) doesn't count. When the list can't be read, Studio doesn't claim that there is none.
// - The renderer sends no argument: the page to open is a name fixed here, never an address from the window.
//
// Test seam, the same as `settings.ts`: under `STUDIO_APP_FAKE_OS=1`, in an unpackaged run only, macOS is never asked and
// nothing is opened. `microphone-fake.json` says what macOS would answer; each question and page is recorded in
// `microphone-calls.json`.
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { MicrophoneState } from "../src/api/contract";

export const MICROPHONE_FAKE_FILENAME = "microphone-fake.json";
export const MICROPHONE_CALLS_FILENAME = "microphone-calls.json";
const DEVICES_LIMIT_MS = 10_000;

/** The System Settings pages Studio may open, by name. */
export const SETTINGS_PAGES = Object.freeze({
  microphone: "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Microphone",
  voices: "x-apple.systempreferences:com.apple.Accessibility-Settings.extension?AX_FEATURE_SPOKENCONTENT",
});
export type SettingsPage = keyof typeof SETTINGS_PAGES;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** `system_profiler SPAudioDataType -json`: is there a real device that takes sound in? Throws on any other shape. */
export function hasMicrophone(text: string): boolean {
  const parsed: unknown = JSON.parse(text);
  const groups = isRecord(parsed) ? parsed.SPAudioDataType : undefined;
  if (!Array.isArray(groups)) throw new Error("unexpected list of sound devices");
  return groups
    .flatMap((group: unknown): unknown[] => (isRecord(group) && Array.isArray(group._items) ? group._items : []))
    .some((d) => isRecord(d) && Number(d.coreaudio_device_input ?? 0) > 0 && d.coreaudio_device_transport !== "coreaudio_device_type_virtual");
}

/** The part that touches macOS. */
export interface MicrophoneOs {
  /** macOS's own word: `not-determined`, `granted`, `denied`, `restricted` or `unknown`. Never asks. */
  status(): string | Promise<string>;
  /** Shows macOS's question. */
  ask(): Promise<unknown>;
  /** Rejects when macOS's list can't be read. */
  hasMicrophone(): Promise<boolean>;
  open(page: SettingsPage): Promise<void>;
}

/** What `systemPreferences` and `shell` give; passed in so this file loads without Electron. */
export interface MacParts {
  readonly platform: NodeJS.Platform;
  readonly getMediaAccessStatus: (kind: "microphone") => string;
  readonly askForMediaAccess: (kind: "microphone") => Promise<boolean>;
  readonly openExternal: (url: string) => Promise<void>;
}

export function macMicrophone(mac: MacParts): MicrophoneOs {
  const onMac = mac.platform === "darwin";
  return {
    status: () => (onMac ? mac.getMediaAccessStatus("microphone") : "unknown"),
    ask: async () => (onMac ? mac.askForMediaAccess("microphone") : false),
    hasMicrophone: () =>
      new Promise((resolve, reject) => {
        execFile("/usr/sbin/system_profiler", ["SPAudioDataType", "-json"], { timeout: DEVICES_LIMIT_MS }, (err, stdout) => {
          if (err !== null) return reject(err);
          try {
            resolve(hasMicrophone(stdout));
          } catch (cause) {
            reject(cause instanceof Error ? cause : new Error("unreadable list of sound devices"));
          }
        });
      }),
    open: async (page) => {
      if (!onMac) throw new Error("not a Mac");
      await mac.openExternal(SETTINGS_PAGES[page]);
    },
  };
}

/** Never touches macOS. `answer` is what the owner would press; a test can rewrite the file while Studio runs. */
export function fakeMicrophone(dir: () => string): MicrophoneOs {
  const calls: string[] = [];
  const file = (): string => join(dir(), MICROPHONE_FAKE_FILENAME);
  const read = async (): Promise<{ status: string; answer: string; microphone: boolean }> => {
    const stored: unknown = await readFile(file(), "utf8").then((text) => JSON.parse(text) as unknown, () => ({}));
    return { status: "not-determined", answer: "granted", microphone: true, ...(isRecord(stored) ? stored : {}) };
  };
  const record = async (call: string): Promise<void> => {
    calls.push(call);
    await mkdir(dir(), { recursive: true });
    await writeFile(join(dir(), MICROPHONE_CALLS_FILENAME), JSON.stringify(calls));
  };
  return {
    status: async () => (await read()).status,
    ask: async () => {
      await record("ask");
      const now = await read();
      await writeFile(file(), JSON.stringify({ ...now, status: now.answer }));
    },
    hasMicrophone: async () => (await read()).microphone,
    open: (page) => record(`open ${page}`),
  };
}

export interface Microphone {
  /** Reads macOS's word once as Studio starts, so a refusal changed before the page is first opened still counts. */
  start(): Promise<void>;
  /** Reads only. */
  get(): Promise<MicrophoneState>;
  /** Shows macOS's question if it was never answered, and answers the state after it. */
  ask(): Promise<MicrophoneState>;
  /** Whether macOS took the request to open the page. */
  openSettings(page: SettingsPage): Promise<boolean>;
}

export function createMicrophone(os: MicrophoneOs): Microphone {
  let refusedInThisRun = false;
  let asking: Promise<MicrophoneState> | undefined;

  const readStatus = async (): Promise<string> => {
    try {
      const status = await os.status();
      if (status === "denied") refusedInThisRun = true;
      return status;
    } catch {
      console.warn("loomwright-studio: could not read the microphone permission");
      return "unknown";
    }
  };
  const get = async (): Promise<MicrophoneState> => {
    const status = await readStatus();
    if (status === "restricted") return "blocked";
    if (status === "denied") return "refused";
    if (status !== "granted" && status !== "not-determined") return "unknown";
    if (status === "granted" && refusedInThisRun) return "restart";
    const found = await os.hasMicrophone().catch(() => {
      console.warn("loomwright-studio: could not list this Mac's sound devices");
      return true;
    });
    if (!found) return "none";
    return status === "granted" ? "allowed" : "ask";
  };

  return {
    start: async () => void (await readStatus()),
    get,
    ask() {
      // One question at a time: a second press waits for the first one's answer.
      asking ??= (async () => {
        const before = await get();
        if (before !== "ask") return before;
        try {
          await os.ask();
        } catch {
          console.warn("loomwright-studio: macOS could not ask for the microphone");
        }
        return get();
      })().finally(() => (asking = undefined));
      return asking;
    },
    async openSettings(page) {
      try {
        await os.open(page);
        return true;
      } catch {
        console.warn("loomwright-studio: could not open System Settings");
        return false;
      }
    },
  };
}
