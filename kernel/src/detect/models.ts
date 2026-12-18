// D143: the Claude models a provider offers, read from the Agent SDK without spending usage. An idle session (its
// prompt is a stream that never yields, so no turn runs) is asked `initializationResult()`, whose `models` is the
// list `supportedModels()` gives once the session has started (probe 23, docs/evidence/p23-supported-models-idle.md:
// asked earlier it can answer a shorter local fallback). The session runs isolated like every kernel session
// (`settingSources: []`) on the provider's own env, then is interrupted and closed.
//
// The list can still vary between reads (probe 23 saw 5, 11 and 12 rows on one login), so `ModelCache` keeps, per
// provider, the longest list it has read, with when it read it. The app always adds Other…, so a model missing from
// the list can still be set.
//
// The `studio` CLI and every feature module must not import the SDK (kernel/test/feature-seams.test.ts): only
// `detector.ts` imports this file, and only `kernel.ts` imports `detector.ts` by value (every other module takes its
// types alone); routes reach it through `ContributedRouteRequest.detector`.
import { query } from "@anthropic-ai/claude-agent-sdk";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** One model, as a picker shows it. */
export interface ModelRow {
  /** What a session's `model` setting takes: an alias (`opus`) or a full id. */
  readonly value: string;
  /** The wire id it resolves to, when the SDK says. */
  readonly resolved: string | null;
  readonly display_name: string;
  readonly description: string;
  /** The effort levels this model takes; empty when it takes none. */
  readonly effort: readonly string[];
}

/** Lists the models a session with `env` would be offered. The seam tests replace. */
export type ModelLister = (env: Record<string, string>) => Promise<readonly ModelRow[]>;

const TEXT = /^[\x20-\x7e]{1,200}$/;

function text(value: unknown, max: number): string | null {
  return typeof value === "string" && TEXT.test(value) ? value.slice(0, max) : null;
}

/** The SDK's `ModelInfo` rows, kept to the fields a picker needs and checked: a row without a usable `value` is dropped. */
export function modelRowsOf(models: unknown): ModelRow[] {
  if (!Array.isArray(models)) return [];
  const rows: ModelRow[] = [];
  const seen = new Set<string>();
  for (const m of models) {
    if (typeof m !== "object" || m === null) continue;
    const r = m as Record<string, unknown>;
    const value = text(r.value, 120);
    if (value === null || seen.has(value)) continue;
    seen.add(value);
    const effort = Array.isArray(r.supportedEffortLevels) ? r.supportedEffortLevels.filter((e): e is string => typeof e === "string" && /^[a-z]{1,16}$/.test(e)) : [];
    rows.push({ value, resolved: text(r.resolvedModel, 120), display_name: text(r.displayName, 80) ?? value, description: text(r.description, 200) ?? "", effort });
  }
  return rows;
}

/** The real lister: an idle isolated SDK session, asked once, then closed. Throws when the session can't start in 30 s. */
export const sdkModelLister: ModelLister = async (env) => {
  const cwd = mkdtempSync(join(tmpdir(), "studio-models-"));
  let release: () => void = () => {};
  const never = new Promise<void>((resolve) => {
    release = resolve;
  });
  async function* idle(): AsyncGenerator<never> {
    await never;
  }
  // query() is called inside the try, so a synchronous throw from it still removes `cwd` (review of #529).
  let q: ReturnType<typeof query> | undefined;
  let drain: Promise<void> = Promise.resolve();
  let timer: NodeJS.Timeout | undefined;
  try {
    const session = query({ prompt: idle(), options: { settingSources: [], env, cwd, maxTurns: 1 } });
    q = session;
    drain = (async () => {
      try {
        for await (const _ of session) {
          // nothing: no turn runs, and any message is ignored
        }
      } catch {
        // interrupted or closed
      }
    })();
    const init = await Promise.race([
      session.initializationResult(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("model list: the session did not start in 30 s")), 30_000);
      }),
    ]);
    return modelRowsOf(init.models);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    release();
    if (q !== undefined) {
      try {
        await q.interrupt();
      } catch {
        // not running
      }
      try {
        q.close();
      } catch {
        // already closed
      }
      await Promise.race([drain, new Promise((r) => setTimeout(r, 3000))]);
    }
    rmSync(cwd, { recursive: true, force: true });
  }
};

export type ModelsReading =
  | { readonly status: "ok"; readonly read_at: string; readonly rows: readonly ModelRow[] }
  | { readonly status: "unavailable"; readonly reason: "provider_not_ready" | "list_failed"; readonly read_at: string | null; readonly rows: readonly ModelRow[] };

// Not a `SessionManager` session, so no row tracks the CLI child for the orphan reap: it needs none. Killed with the
// kernel (`kill -9`), the child exits by itself within about a second as its stdin closes (probe 23's kill section).

/** Per provider, the longest list read so far (probe 23: a read can come back short). In memory: a restart reads again. */
export class ModelCache {
  readonly #best = new Map<string, { readonly read_at: string; readonly rows: readonly ModelRow[] }>();

  /** Keep `rows` when it is at least as long as what is kept (a newer equal-length read wins, for fresher names). */
  record(providerId: string, rows: readonly ModelRow[], at: string): void {
    const kept = this.#best.get(providerId);
    if (rows.length === 0) return;
    if (kept === undefined || rows.length >= kept.rows.length) this.#best.set(providerId, { read_at: at, rows });
  }

  get(providerId: string): { readonly read_at: string; readonly rows: readonly ModelRow[] } | undefined {
    return this.#best.get(providerId);
  }
}
