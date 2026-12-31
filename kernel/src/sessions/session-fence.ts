// D235: which sessions the key fence goes around, what each may reach, and what the owner is told. Used by the session
// manager's one spawn (`#spawnFor`), so every start and every resume attempt passes here.
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ChildEnv } from "../auth/types.js";
import { FENCE_SOURCE, readFenceSetting } from "../fence/setting.js";
import type { Fence, FenceRefusal, FenceScope, FencedCommand } from "../fence/types.js";
import { appendEvent } from "../loop/internal.js";
import { recordNotification } from "../notifications/record.js";
import type { Store } from "../store/store.js";
import { SessionError } from "./types.js";
import { sharedTmp, starterFault } from "./work-user.js";
import type { ProjectBox } from "./work-user.js";
import type { ToolPolicy } from "./types.js";

/** A session that ran commands with no fence around it, and why: `loomwright_run` or `owner_off`. */
export const SESSION_UNFENCED_EVENT = "session_unfenced";
/** What the fence refused one session: `{refused: [{program, what, serious, count}]}`. */
export const FENCE_REFUSED_EVENT = "session_fence_refused";

/** Whether a session under `policy` can start a program at all. The gate decides each call; this only asks if one could pass. */
export function canRunCommands(policy: Pick<ToolPolicy, "allowedTools" | "allowedBashPrefixes" | "loomwrightScripts">): boolean {
  return policy.allowedBashPrefixes.some((p) => p.trim() !== "") || (policy.loomwrightScripts ?? []).length > 0 || policy.allowedTools.some((t) => t === "Bash" || t === "Monitor");
}

export interface FencedLaunch {
  readonly command: string;
  readonly args: string[];
  readonly env: ChildEnv;
  /** Once, after the CLI has exited: stop listening, tell what was refused, remove the temporary folder. Never throws. */
  end(): Promise<void>;
}

export interface FenceRequest {
  readonly store: Store;
  readonly fence: Fence;
  readonly sessionId: number;
  /** The id Claude keeps this conversation under. */
  readonly conversation: string;
  readonly agent: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env: ChildEnv;
  readonly cwd: string;
  readonly homeDir: string;
  readonly stateDir: string;
  /** The API's port; `"unknown"` when there is an API whose port isn't known yet, so it could not be closed. */
  readonly apiPort: number | "unknown" | undefined;
  /** Whether the session's key was handed over; without one it signs in with the Mac's own login, from the Keychain. */
  readonly hasCredential: boolean;
  readonly now: () => Date;
}

/** Git writes a new branch's upstream into the settings file the fence closes, and `git checkout -b x origin/main` fails on it: so it doesn't try. */
function withoutBranchTracking(env: ChildEnv): ChildEnv {
  const n = Number(env["GIT_CONFIG_COUNT"] ?? "0");
  const at = Number.isSafeInteger(n) && n >= 0 ? n : 0;
  return { ...env, GIT_CONFIG_COUNT: String(at + 1), [`GIT_CONFIG_KEY_${at}`]: "branch.autoSetupMerge", [`GIT_CONFIG_VALUE_${at}`]: "false" };
}

/** For the owner. */
export const starterGone = (fault: string): string => `Studio's Linux is damaged: ${fault}. So Studio starts no session, no Loomwright run and no command in a project. An update of Studio brings a new one`;

function refuse(req: Pick<FenceRequest, "store" | "agent" | "sessionId" | "now">, why: string): never {
  recordNotification(
    req.store,
    {
      source: FENCE_SOURCE,
      title: `${req.agent} was not started`,
      body: `Studio couldn't put the fence around your saved keys: ${why}. This session can run commands, so Studio didn't start it without the fence. To start such sessions without it: Settings, Kernel, Saved keys`,
      sessionId: req.sessionId,
    },
    req.now(),
  );
  throw new SessionError("fence_unavailable", `the fence around Studio's saved keys can't be used: ${why}`);
}

/** In Studio's Linux nothing starts without the starter, whatever the owner's switch says. */
export function refuseWithoutStarter(store: Store, agent: string, now: Date): void {
  const fault = starterFault();
  if (fault === undefined) return;
  recordNotification(store, { source: FENCE_SOURCE, title: `${agent} was not started`, body: starterGone(fault) }, now);
  throw new SessionError("fence_unavailable", `nothing can be started: ${fault}`);
}

/** Tries the fence, and answers the API's port. Throws when the fence doesn't hold. */
function checkedPort(req: Pick<FenceRequest, "store" | "agent" | "sessionId" | "now" | "fence" | "apiPort">): number | undefined {
  if (req.apiPort === "unknown") refuse(req, "Studio is still starting");
  const checked = req.fence.check(req.apiPort);
  if (!checked.ok) refuse(req, checked.reason);
  return req.apiPort;
}

/**
 * D321: a Loomwright run or command in its project's box, or `undefined` when the owner turned the boxes off, or work
 * from then still runs there. Its
 * environment stays whole: its lanes read the key there, and only programs of the same project can.
 */
export function projectBoxLaunch(req: Omit<FenceRequest, "conversation" | "env" | "homeDir" | "stateDir" | "hasCredential"> & { readonly env: NodeJS.ProcessEnv }, box: ProjectBox | undefined): FencedCommand | undefined {
  if (box === undefined) refuse(req, "there is no box for its project");
  let open: boolean;
  try {
    open = box.mode(req.cwd) === "open";
  } catch (err) {
    refuse(req, err instanceof Error ? err.message : String(err));
  }
  if (open && readFenceSetting(req.store.dataDir) === "off") return undefined;
  checkedPort(req);
  if (open) return undefined;
  try {
    return box.wrap({ command: req.command, args: req.args }, { cwd: req.cwd, env: req.env, signsIn: true, session: true, always: true });
  } catch (err) {
    refuse(req, err instanceof Error ? err.message : String(err));
  }
}

/** The launch with the fence around it, or `undefined` when the owner turned the fence off. Throws when it can't hold. */
export function fenceLaunch(req: FenceRequest): FencedLaunch | undefined {
  if (readFenceSetting(req.store.dataDir) === "off") return undefined;
  const apiPort = checkedPort(req);
  if (!req.hasCredential) refuse(req, process.platform === "darwin" ? "the session signs in with this Mac's own Claude login, which is in the Keychain the fence closes. Choose an API key in Settings" : "the session would sign in with a Claude login of its own, which its box doesn't have. Choose an API key in Settings");
  const tmp = mkdtempSync(join(sharedTmp(req.store.dataDir), `studio-${req.sessionId}-`));
  const tag = `studio-fence-${req.sessionId}-${tmp.slice(-6)}`;
  const gh = req.env["GH_CONFIG_DIR"];
  const scope: FenceScope = {
    tag,
    conversation: req.conversation,
    cwd: req.cwd,
    homeDir: req.homeDir,
    dataDir: req.store.dataDir,
    tmpDir: tmp,
    apiPort,
    readOnly: gh === undefined ? [] : [dirname(gh)],
    readWrite: [req.stateDir],
  };
  let wrapped: FencedCommand;
  try {
    wrapped = req.fence.wrap({ command: req.command, args: req.args }, scope);
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true });
    refuse(req, err instanceof Error ? err.message : String(err));
  }
  const listener = req.fence.listen(tag);
  let ended = false;
  return {
    ...wrapped,
    // Everything that would write a shared temporary or cache folder writes the session's own instead.
    env: { ...withoutBranchTracking(req.env), TMPDIR: `${tmp}/`, CLAUDE_CODE_TMPDIR: tmp, npm_config_cache: join(tmp, "npm") },
    async end() {
      if (ended) return;
      ended = true;
      try {
        tell(req, await listener.stop());
      } catch {
        // The store is closing: the refusals held all the same.
      }
      try {
        rmSync(tmp, { recursive: true, force: true });
      } catch {
        // macOS clears its temporary folder itself.
      }
    },
  };
}

function tell(req: FenceRequest, refused: readonly FenceRefusal[]): void {
  if (refused.length === 0) return;
  const at = req.now();
  appendEvent(req.store, FENCE_REFUSED_EVENT, { sessionId: req.sessionId, taskId: null }, { refused }, at.toISOString());
  const serious = refused.filter((r) => r.serious);
  if (serious.length === 0) return;
  recordNotification(
    req.store,
    {
      source: FENCE_SOURCE,
      title: `Studio stopped ${req.agent} at the fence`,
      body: `Refused, nothing was read:\n${serious.slice(0, 5).map((r) => `- ${r.program} ${r.what}`).join("\n")}${serious.length > 5 ? `\n- and ${serious.length - 5} more` : ""}\nIt can be an ordinary command looking around. If you didn't expect it, read what session ${req.sessionId} was asked to do.`,
      sessionId: req.sessionId,
    },
    at,
  );
}
