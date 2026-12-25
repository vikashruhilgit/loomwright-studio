// D201: whether the owner is signed in to Grok and to Cursor, and the models each then offers, for Settings › AI
// providers. Asked on that page's request only (`GET /detect/sign-ins`), never by `GET /detect`, so the other screens
// that read what this Mac has start nothing more. Cached for ten minutes; "Check again" reads anew. No prompt is sent.
//
// Each tool is asked by its own free command, and only what is named here is kept:
//   - Grok: `grok models`. Its sign-in sentence is matched whole; the models are read only after a signed-in one,
//     because a signed-out Grok lists models too.
//   - Cursor: `cursor-agent status --format json`, its `isAuthenticated` only. The same answer holds the owner's name
//     and email: they are never kept, logged or returned. Then `cursor-agent models`.
// Both exit 0 when signed out, so an exit code proves nothing. An answer that isn't one of the known ones reads
// `unknown`, never signed out (evidence: docs/design/evidence/ai-providers-mockup/README.md).
//
// Signed in here does not say a Loomwright run can use the tool: that is Loomwright's to report.
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DetectorView } from "./detector.js";
import { probeEnv } from "./machine.js";
import type { CommandResult, LoginState, MachineReading } from "./machine.js";

/** One tool's whole check (its sign-in, then its models) ends within this. */
export const SIGN_IN_TIMEOUT_MS = 20_000;
export const SIGN_IN_TTL_MS = 10 * 60_000;
const MAX_OUTPUT_BYTES = 512 * 1024;
const MAX_MODELS = 1_000;

export interface SignInModel {
  readonly id: string;
  readonly label: string;
  /** The one the tool uses when none is named. */
  readonly default: boolean;
}

export interface SignIn {
  readonly id: string;
  readonly name: string;
  /** Null when the login shell could not be read, so Studio can't tell: never the same as not installed. */
  readonly found: boolean | null;
  /** Null unless the tool was found: nothing was asked. */
  readonly login: LoginState | null;
  /** What it is signed in with, only when the tool says so in words Studio knows. */
  readonly via: "account" | null;
  /** Null when the list was not read (not signed in, or the read failed). */
  readonly models: readonly SignInModel[] | null;
}

export interface SignInsReading {
  readonly checked_at: string;
  readonly tools: readonly SignIn[];
}

interface Verdict {
  readonly login: LoginState;
  readonly via: SignIn["via"];
}

export type BoundedRunner = (file: string, args: readonly string[], options: { readonly timeoutMs: number; readonly env: NodeJS.ProcessEnv }) => Promise<CommandResult>;

/**
 * Runs one tool in its own process group, in the temp folder (so no project's settings are read), stdin closed and
 * stderr dropped. At the limit, or past the output cap, the whole group is killed (SIGKILL: a hung tool may ignore
 * anything gentler, and `cursor-agent` is a script whose child does the work) and the answer is given at once, even
 * if a stray child still holds the pipe. Never throws.
 */
export const runBounded: BoundedRunner = (file, args, options) =>
  new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    let timer: NodeJS.Timeout | undefined;
    try {
      const child = spawn(file, [...args], { cwd: tmpdir(), env: options.env, stdio: ["ignore", "pipe", "ignore"], detached: true });
      const finish = (code: number | null, timedOut: boolean, kill: boolean): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (kill && child.pid !== undefined) {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            // the group is already gone
          }
        }
        child.stdout.destroy();
        resolve({ code, stdout: code === null ? "" : Buffer.concat(chunks).toString("utf8"), timedOut });
      };
      timer = setTimeout(() => finish(null, true, true), options.timeoutMs);
      child.on("error", () => finish(null, false, false));
      child.on("close", (code) => finish(code, false, false));
      child.stdout.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_OUTPUT_BYTES) finish(null, false, true);
        else chunks.push(chunk);
      });
    } catch {
      clearTimeout(timer);
      resolve({ code: null, stdout: "", timedOut: false });
    }
  });

const UNKNOWN: Verdict = { login: "unknown", via: null };

/**
 * Grok's own sentences (1.0.97), each matched as a whole line. Its sentences about an API key or a deployment key are
 * left out, so they read `unknown`: "You are using XAI_API_KEY." is said of a made-up key too (probed 2026-12-25), so
 * it says a key is set, never that xAI accepts it.
 */
const GROK_SAYS: readonly (readonly [RegExp, Verdict])[] = [
  [/^You are not authenticated\.$/, { login: "not_logged_in", via: null }],
  [/^You are logged in with \S+\.$/, { login: "logged_in", via: "account" }],
];

/** The one verdict `grok models` states; none, or two that differ, is unknown. */
export function grokSignIn(stdout: string): Verdict {
  const said = new Set<Verdict>();
  for (const line of stdout.split("\n")) for (const [words, verdict] of GROK_SAYS) if (words.test(line.trim())) said.add(verdict);
  const [only] = said;
  return said.size === 1 && only !== undefined ? only : UNKNOWN;
}

/** `isAuthenticated` from `cursor-agent status --format json`; nothing else in it is read. */
export function cursorSignIn(stdout: string): Verdict {
  try {
    const raw = JSON.parse(stdout) as { isAuthenticated?: unknown } | null;
    if (raw?.isAuthenticated === true) return { login: "logged_in", via: null };
    if (raw?.isAuthenticated === false) return { login: "not_logged_in", via: null };
  } catch {
    // not the answer Studio knows
  }
  return UNKNOWN;
}

/** A model id as either tool prints one, and a label: printable, and never an address (`@`). */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/=,[\]-]{0,119}$/;
/** Zero-width characters: Cursor ends some names with them (4 of 398 on 2026-12-24). */
const INVISIBLE = /[\u200b-\u200d\u2060\ufeff]/g;
const LABEL = /^[\x20-\x3f\x41-\x7e]{1,120}$/;

function modelsOf(rows: readonly SignInModel[]): readonly SignInModel[] | null {
  const seen = new Set<string>();
  const kept = rows.map((r) => ({ ...r, label: r.label.replace(INVISIBLE, "").trim() })).filter((r) => MODEL_ID.test(r.id) && LABEL.test(r.label) && !seen.has(r.id) && seen.add(r.id)).slice(0, MAX_MODELS);
  return kept.length === 0 ? null : kept;
}

/** `  * grok-4.7 (default)` and `  - grok-4.6`. */
export function grokModels(stdout: string): readonly SignInModel[] | null {
  return modelsOf(
    stdout.split("\n").flatMap((line) => {
      const m = /^\s+[*-] (\S+)( \(default\))?\s*$/.exec(line);
      return m?.[1] === undefined ? [] : [{ id: m[1], label: m[1], default: m[2] !== undefined }];
    }),
  );
}

/** `gpt-5.2 - GPT-5.2` and `auto - Auto (default)`. */
export function cursorModels(stdout: string): readonly SignInModel[] | null {
  return modelsOf(
    stdout.split("\n").flatMap((line) => {
      const m = /^(\S+) - (.+?)( \(default\))?\s*$/.exec(line);
      return m?.[1] === undefined || m[2] === undefined ? [] : [{ id: m[1], label: m[2], default: m[3] !== undefined }];
    }),
  );
}

type Ask = (args: readonly string[]) => Promise<string | undefined>;

interface Tool {
  readonly id: string;
  /** The variable that signs it in without a login. The probe never passes it, so when it is set "signed out" isn't known. */
  readonly keyEnv: string;
  readonly check: (ask: Ask) => Promise<Verdict & { readonly models: SignIn["models"] }>;
}

const TOOLS: readonly Tool[] = [
  {
    id: "grok",
    keyEnv: "XAI_API_KEY",
    check: async (ask) => {
      const out = (await ask(["models"])) ?? "";
      const verdict = grokSignIn(out);
      return { ...verdict, models: verdict.login === "logged_in" ? grokModels(out) : null };
    },
  },
  {
    id: "cursor-agent",
    keyEnv: "CURSOR_API_KEY",
    check: async (ask) => {
      const verdict = cursorSignIn((await ask(["status", "--format", "json"])) ?? "");
      return { ...verdict, models: verdict.login === "logged_in" ? cursorModels((await ask(["models"])) ?? "") : null };
    },
  },
];

export interface SignInDeps {
  readonly run?: BoundedRunner;
  readonly now?: () => Date;
  readonly baseEnv?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
}

/** Asks each tool found in `machine`, both at once. Total: a failure is an `unknown`, never a throw. */
export async function readSignIns(machine: MachineReading, deps: SignInDeps = {}): Promise<SignInsReading> {
  const run = deps.run ?? runBounded;
  const env = probeEnv(deps.baseEnv ?? process.env);
  const limit = deps.timeoutMs ?? SIGN_IN_TIMEOUT_MS;
  const checked_at = (deps.now ?? (() => new Date()))().toISOString();
  const tools = await Promise.all(
    TOOLS.map(async (tool): Promise<SignIn> => {
      const cli = machine.clis.find((c) => c.id === tool.id);
      const base = { id: tool.id, name: cli?.name ?? tool.id };
      const dir = cli?.found === true ? cli.dir : null;
      if (dir === null) return { ...base, found: machine.shell_ok ? false : null, login: null, via: null, models: null };
      const deadline = performance.now() + limit;
      const ask: Ask = async (args) => {
        const left = Math.floor(deadline - performance.now());
        if (left <= 0) return undefined;
        const answer = await run(join(dir, tool.id), args, { timeoutMs: left, env });
        return answer.code === 0 && !answer.timedOut ? answer.stdout : undefined;
      };
      const said = await tool.check(ask).catch(() => ({ ...UNKNOWN, models: null }));
      const keySet = machine.env.find((e) => e.name === tool.keyEnv)?.set;
      const login = said.login === "not_logged_in" && keySet !== false ? "unknown" : said.login;
      return { ...base, found: true, login, via: said.via, models: said.models };
    }),
  );
  return { checked_at, tools };
}

const whereOf = (machine: MachineReading): string =>
  JSON.stringify([machine.shell_ok, ...TOOLS.map((t) => machine.clis.find((c) => c.id === t.id)?.dir ?? null)]);

/**
 * The cached check. It shares one read between callers, and a "Check again" during a read is answered by one started
 * after it, as `Detector` does. The cached answer is dropped early when a tool was installed, moved or removed since.
 */
export class SignIns {
  readonly #machine: DetectorView["read"];
  readonly #deps: SignInDeps;
  #last: { readonly at: number; readonly where: string; readonly reading: SignInsReading } | undefined;
  #inFlight: Promise<SignInsReading> | undefined;
  #forcedNext: Promise<SignInsReading> | undefined;

  constructor(machine: DetectorView["read"], deps: SignInDeps = {}) {
    this.#machine = machine;
    this.#deps = deps;
  }

  read(options: { readonly force?: boolean } = {}): Promise<SignInsReading> {
    const force = options.force === true;
    if (this.#inFlight !== undefined) {
      if (!force) return this.#inFlight;
      this.#forcedNext ??= this.#inFlight
        .catch(() => undefined)
        .then(() => {
          this.#forcedNext = undefined;
          return this.read({ force: true });
        });
      return this.#forcedNext;
    }
    const job = this.#read(force).finally(() => {
      this.#inFlight = undefined;
    });
    this.#inFlight = job;
    return job;
  }

  async #read(force: boolean): Promise<SignInsReading> {
    // A forced check looks for the tools again too: the owner may have just installed one.
    const { machine } = await this.#machine({ force });
    const where = whereOf(machine);
    const now = (this.#deps.now ?? (() => new Date()))().getTime();
    const last = this.#last;
    if (!force && last !== undefined && last.where === where && now >= last.at && now - last.at < SIGN_IN_TTL_MS) return last.reading;
    const reading = await readSignIns(machine, this.#deps);
    this.#last = { at: now, where, reading };
    return reading;
  }
}
