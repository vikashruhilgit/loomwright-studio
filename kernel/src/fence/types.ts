// The key fence (D235): what stands between a session that can run commands and what Studio keeps secret. The kernel
// owns it (invariant 3): no session, playbook or charter reads or sets anything here.
//
// This interface is all the rest of the kernel knows. What a platform does behind it is its own
// (`macos.ts`; another platform adds its own file and `platformFence` picks it).

/** What one session may reach. Paths are absolute; the platform resolves links itself. */
export interface FenceScope {
  /** Marks this session's refusals, so they can be told from any other program's. Letters, digits and `-`. */
  readonly tag: string;
  /** Where the session works. */
  readonly cwd: string;
  readonly homeDir: string;
  /** Studio's own folder: closed, except for `readOnly`, `readWrite` and a `cwd` inside it. */
  readonly dataDir: string;
  /** The session's own temporary folder. */
  readonly tmpDir: string;
  /** The kernel's API port. */
  readonly apiPort: number | undefined;
  /** Folders inside `dataDir` that are this session's own. */
  readonly readOnly: readonly string[];
  readonly readWrite: readonly string[];
}

export interface FencedCommand {
  readonly command: string;
  readonly args: string[];
}

export type FenceCheck = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/** One thing the fence refused, in plain words. `serious`: it reached for a secret or for a way out. */
export interface FenceRefusal {
  readonly program: string;
  readonly what: string;
  readonly serious: boolean;
  readonly count: number;
}

/** Listens for one session's refusals. `stop` ends it and gives what it heard; it never throws. */
export interface FenceListener {
  stop(): Promise<readonly FenceRefusal[]>;
}

export interface Fence {
  /** Whether the fence really holds on this computer right now: tried with a made-up secret, not assumed. */
  check(): FenceCheck;
  wrap(command: { readonly command: string; readonly args: readonly string[] }, scope: FenceScope): FencedCommand;
  listen(tag: string): FenceListener;
}
