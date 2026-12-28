// One list of the words that differ between computers, for every sentence of the kernel's that the owner or a session
// reads. A sentence is written once with these in it: `host-words.test.ts` fails one that names the Keychain, macOS or
// the Mac by hand. The app keeps its own list (`app/src/platform/words.ts`); the two say the same words.
//
// Ask when the sentence is made, not when the file loads: the host is picked after that.
import { computer } from "./current.js";
import type { Computer } from "./types.js";

export interface Words {
  /** "this Mac", "the PC". */
  readonly computer: string;
  /** The system itself. */
  readonly system: string;
  /** Where saved keys are kept: "in the Keychain", "this PC's key store". */
  readonly keyStore: string;
}

export const WORDS_FOR: Readonly<Record<Computer, Words>> = {
  mac: { computer: "Mac", system: "macOS", keyStore: "Keychain" },
  windows: { computer: "PC", system: "Windows", keyStore: "key store" },
};

/** The words of the computer the owner sits at. */
export function words(): Words {
  return WORDS_FOR[computer()];
}
