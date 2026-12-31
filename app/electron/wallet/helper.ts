// The wallet's locked files, reached through a small helper of this system's own (D247). On a Mac that is `app/wallet`: Apple's
// encryption, with a key in the Mac's chip that only the owner's finger opens. Nothing outside the helper knows of the
// chip, the finger or how a file looks, so another system can bring a helper that answers the same calls.
//
// - Only the main process may use it (`browser/signed-in.ts` and `logins.ts` do), never the window, the kernel or a session: there is no
//   channel and no API route to it.
// - One process for each call, and it ends with the answer. `lock` takes back an `open` that is running and drops those that wait.
// - Calls run one after another, so two never ask the owner at once.
// - A secret goes through the helper's pipes only: not an argument, a log line or an error. The caller overwrites the
//   `Buffer` it gets when it is done. The text it arrived in can't be overwritten; JavaScript clears it when it likes.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

/** `site` is a login's exact address, as `https://example.com`. It is locked in with the login and named in the question. */
export interface WalletItem {
  readonly item: string;
  readonly site?: string;
}

const REASONS = ["bad_request", "missing", "refused", "failed", "unavailable", "cancelled", "not_recognised", "locked_out"] as const;
/**
 * Why a call didn't work. `refused`: the file doesn't open. It was changed, belongs to another item or site, or was locked
 * before the owner's fingers on this computer changed. The chip may also have failed, so it is no reason to delete the file unasked. `unavailable`: this computer can't, or not now.
 */
export type WalletRefusal = (typeof REASONS)[number];
export type WalletAnswer<T = object> = ({ readonly ok: true } & T) | { readonly ok: false; readonly why: WalletRefusal };

export interface WalletHelper {
  /** Whether it can open anything now, and the names of what is there. Asks nobody. */
  state(): Promise<{ readonly ready: true; readonly items: readonly string[] } | { readonly ready: false; readonly why: WalletRefusal; readonly items: readonly string[] }>;
  /** Locks a secret away, in place of an older one. Asks nobody. */
  seal(item: WalletItem, secret: Uint8Array): Promise<WalletAnswer>;
  /** Asks the owner once and opens all of them, or none. At most one may have a site. With a `signal`, that takes it back and `lock` doesn't. */
  open(items: readonly WalletItem[], signal?: AbortSignal): Promise<WalletAnswer<{ readonly secrets: readonly Buffer[] }>>;
  /** Takes back every `open` without a signal of its own that runs or waits; each answers `cancelled`. What is being written or removed is finished. With `everyone`, also those with one. */
  lock(everyone?: true): void;
  remove(item: string): Promise<WalletAnswer>;
  /** Removes everything. Asks nobody. */
  wipe(): Promise<WalletAnswer>;
}

const QUICK_MS = 15_000;
/** The owner may take a while; after this the question goes away. */
const ASK_MS = 120_000;
const MAX_ANSWER = 64 << 20;

export function walletProgram(isPackaged: boolean, resources: string, appPath: string): string {
  return join(isPackaged ? join(resources, "wallet") : join(appPath, "dist-wallet"), "wright-wallet");
}

/** Memory of its own: `Buffer.from` puts small ones in a block that other parts of the app share, and may send on. */
function unshared(base64: string): Buffer {
  const secret = Buffer.alloc(Buffer.byteLength(base64, "base64"));
  secret.write(base64, "base64");
  return secret;
}

/** `folder` holds the locked files: `wallet` in the app's own folder, which a fenced session can't read. `env` is for the tests' stand-in. */
export function createWalletHelper(given: { readonly program: string; readonly folder: string; readonly env?: NodeJS.ProcessEnv }): WalletHelper {
  let waiting: Promise<unknown> = Promise.resolve();
  const never = new AbortController().signal;
  let round = new AbortController();
  let everyones = new AbortController();

  function run(call: object, signal: AbortSignal, limit: number): Promise<Record<string, unknown>> {
    const no = (why: WalletRefusal) => ({ ok: false, why });
    if (signal.aborted) return Promise.resolve(no("cancelled"));
    if (!existsSync(given.program)) return Promise.resolve(no("unavailable"));
    return new Promise((resolve) => {
      const start = () => spawn(given.program, [], { stdio: ["pipe", "pipe", "ignore"], env: given.env ?? {} });
      let child: ReturnType<typeof start>;
      try {
        child = start();
      } catch {
        // A damaged program fails here, not in `error`.
        return resolve(no("failed"));
      }
      // With no file handles left, Node gives a child without pipes and says why in `error` later.
      if ((child.stdin as unknown) == null || (child.stdout as unknown) == null) {
        child.once("error", () => undefined);
        return resolve(no("failed"));
      }
      const chunks: Buffer[] = [];
      let size = 0;
      let over = false;
      const end = (answer: Record<string, unknown>): void => {
        over = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
        child.kill("SIGKILL");
        for (const chunk of chunks) chunk.fill(0);
        resolve(answer);
      };
      const stop = (): void => end(no("cancelled"));
      const timer = setTimeout(() => end(no(limit === ASK_MS ? "cancelled" : "failed")), limit);
      signal.addEventListener("abort", stop);
      child.once("error", () => end(no("failed")));
      child.stdin.on("error", () => undefined);
      child.stdout.on("data", (chunk: Buffer) => {
        if (over) return void chunk.fill(0);
        chunks.push(chunk);
        size += chunk.length;
        if (size > MAX_ANSWER) end(no("failed"));
      });
      child.once("close", () => {
        let answer: unknown;
        const said = Buffer.concat(chunks);
        try {
          answer = JSON.parse(said.toString("utf8"));
        } catch {
          // The reason may quote what was read, so it is dropped.
        }
        said.fill(0);
        end(typeof answer === "object" && answer !== null ? (answer as Record<string, unknown>) : no("failed"));
      });
      // Left open: the helper ends when it closes, with Studio or with this call.
      child.stdin.write(`${JSON.stringify({ ...call, folder: given.folder })}\n`);
    });
  }

  function ask(call: object, limit = QUICK_MS, signal = never): Promise<Record<string, unknown>> {
    const answer = waiting.then(() => run(call, signal, limit));
    // Without what it says: the next call may be long in coming, and until then an opened secret would stay in memory.
    // One that fails must not take the later ones with it.
    waiting = answer.then(() => undefined, () => undefined);
    return answer;
  }
  const why = (answer: Record<string, unknown>): WalletRefusal => REASONS.find((r) => r === answer.why) ?? "failed";
  const plain = (answer: Record<string, unknown>): WalletAnswer => (answer.ok === true ? { ok: true } : { ok: false, why: why(answer) });
  const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);

  return {
    async state() {
      const answer = await ask({ call: "state" });
      const items = texts(answer.items);
      return answer.ready === true ? { ready: true, items } : { ready: false, why: why(answer), items };
    },
    seal: async (item, secret) => plain(await ask({ call: "seal", items: [item], secret: Buffer.from(secret.buffer, secret.byteOffset, secret.byteLength).toString("base64") })),
    async open(items, signal = round.signal) {
      const answer = await ask({ call: "open", items }, ASK_MS, AbortSignal.any([signal, everyones.signal]));
      if (answer.ok !== true) return { ok: false, why: why(answer) };
      const secrets = texts(answer.secrets).map(unshared);
      return secrets.length === items.length ? { ok: true, secrets } : { ok: false, why: "failed" };
    },
    lock(everyone) {
      if (everyone) {
        everyones.abort();
        everyones = new AbortController();
      }
      round.abort();
      round = new AbortController();
    },
    remove: async (item) => plain(await ask({ call: "remove", items: [{ item }] })),
    wipe: async () => plain(await ask({ call: "wipe" })),
  };
}
