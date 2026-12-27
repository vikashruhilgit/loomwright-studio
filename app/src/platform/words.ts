// One list of the words that differ between computers. A screen writes its sentence once with these in it, and never says
// Keychain, Finder, macOS or System Settings by hand: `words.test.ts` fails one that does.
//
// Read once, when the window loads: the computer doesn't change while Studio runs, and the preload has given its name
// before any screen's code runs.
import type { StudioPlatform } from "../api/contract";
import { platform } from "./platform";

export interface Words {
  /** "this Mac", "the PC". */
  readonly computer: string;
  /** The system itself, when it is the one that asks, allows or refuses. */
  readonly system: string;
  /** Where saved keys are kept: "in the Keychain", "this PC's key store". On Windows Studio keeps them encrypted for the owner's Windows user (D238), a place with no name of its own. */
  readonly keyStore: string;
  /** The app that shows files. */
  readonly files: string;
  /** The system's settings app, named so it is never taken for Studio's own Settings. */
  readonly settingsApp: string;
  /** Where the settings app keeps what opens at login. */
  readonly loginItems: string;
  /** Where Studio's small icon sits. */
  readonly statusArea: string;
  /** Why this computer can't hold a talk. */
  readonly talkNeeds: string;
  /** What to know about the memory figures, or nothing. Starts with its own space. */
  readonly memoryNote: string;
}

export const WORDS_FOR: Readonly<Record<StudioPlatform, Words>> = {
  mac: {
    computer: "Mac",
    system: "macOS",
    keyStore: "Keychain",
    files: "Finder",
    settingsApp: "System Settings",
    loginItems: "General, Login Items",
    statusArea: "Menu bar",
    talkNeeds: "It needs a Mac with Apple silicon and macOS 26 or later, which turn speech into words on the Mac itself.",
    memoryNote: " On macOS, free memory is misleading: the OS's pressure level is the measure.",
  },
  windows: {
    computer: "PC",
    system: "Windows",
    keyStore: "key store",
    files: "File Explorer",
    settingsApp: "Windows Settings",
    loginItems: "Apps, Startup",
    statusArea: "Tray",
    talkNeeds: "Studio can't talk on Windows yet.",
    memoryNote: "",
  },
};

/** This computer's words. */
export const WORDS: Words = WORDS_FOR[platform()];
