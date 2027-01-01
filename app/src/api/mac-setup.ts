// The first start on another Mac, from a DMG (D344): what the main process (`electron/setup/mac-setup.ts`) tells the window.
// Apart from `contract.ts`, because no kernel is involved.

/** What Studio needs free: both parts twice while they are copied, and room to begin. Chosen, not measured. */
export const MAC_NEEDS_GB = 3;

export interface MacReading {
  /** As macOS says it: "26.1". */
  readonly macos: string;
  /** `null`: macOS didn't say, which is never a no. */
  readonly free_gb: number | null;
}

/** What the crew works with. `signed_out`: the tool is there and has no account. */
export interface MacTools {
  readonly git: boolean;
  readonly gh: "ready" | "signed_out" | "missing";
  readonly loomwright: boolean;
}

/** `damaged`: the archive isn't the one it was made as. */
export type MacStop = "damaged" | "space" | "copy" | "start";

export interface MacFailure {
  readonly why: MacStop;
  /** When, as ISO time. */
  readonly when: string;
  readonly code: string;
  /** The installer's last words. */
  readonly said?: string;
}

/** Nothing on the Mac has changed before `copying`. */
export type MacSetupState =
  | { readonly step: "none" }
  | { readonly step: "checking" }
  /** Studio was opened from the DMG (`disk`) or from some other folder, and can't set itself up from there. */
  | { readonly step: "move"; readonly from: "disk" | "elsewhere" }
  /** Waits for the owner's one yes. `space`: there isn't enough, so there is nothing to say yes to. */
  | { readonly step: "ready"; readonly mac: MacReading; readonly space: boolean }
  | { readonly step: "copying"; readonly percent: number }
  | { readonly step: "starting" }
  | { readonly step: "failed"; readonly failure: MacFailure }
  /** The kernel runs. What is still missing can wait. */
  | { readonly step: "missing"; readonly tools: MacTools };

/**
 * `go`: the yes, or try again. `check`: look again. `quit`. `open`: on to Studio. The rest each open the way to one thing:
 * macOS's own question for `git`, the page of `gh`, and the page of `loomwright`.
 */
export const MAC_SETUP_ACTIONS = ["go", "check", "quit", "open", "git", "gh", "loomwright"] as const;
export type MacSetupAction = (typeof MAC_SETUP_ACTIONS)[number];

export interface MacSetupBridge {
  get(): Promise<MacSetupState>;
  press(action: MacSetupAction): Promise<void>;
  onState(listener: (state: MacSetupState) => void): () => void;
}
