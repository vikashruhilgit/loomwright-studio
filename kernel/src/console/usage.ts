// The console's usage-window part (hk-1): the owner's window for the usage
// state of crew members and playbooks (`./usage-state.ts`).
//
//   routes  GET /usage-window    {window: {days, set_by, file_error?}}
//           PUT /usage-window    body {days}: the owner sets it (config/usage.json)
//   verb    studio usage-window [set <days>]
//
// Mechanism only (invariant 1): the kernel computes the state; the owner sets
// the window. Until the owner does, the kernel shows its proposed default and
// labels it `set_by: "default"`. The state never drives behaviour.
//
// The `studio` CLI loads this part through the feature registry, so it
// imports only CLI-safe leaves (`node:*`, `../loop/internal.js`,
// `../tools/handoff.js`, `./pause.js`, `./types.js`, `./usage-state.js`).
import { join } from "node:path";
import type { CliApiClient, CliSubcommandOutput, ContributedRoute, ContributedRouteRequest, ContributedRouteResponse, ContributedSubcommand } from "../features/contribution.js";
import { NO_REF, appendEvent } from "../loop/internal.js";
import { writeFileAtomic } from "../tools/handoff.js";
import { errorOf } from "./pause.js";
import { emptyConsolePart } from "./types.js";
import type { ConsolePart } from "./types.js";
import { MAX_USAGE_WINDOW_DAYS, USAGE_WINDOW_FILE, isWindowDays, parseUsageWindow, readUsageWindow } from "./usage-state.js";

/** Appended by `PUT /usage-window` that changed the window (payload `{old, new}`, each a number of days, `old` null when unset). */
export const USAGE_WINDOW_SET = "usage_window_set";

const answer = (req: ContributedRouteRequest): ContributedRouteResponse => ({ status: 200, body: { window: readUsageWindow(req.store.dataDir) } });

async function putRoute(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const parsed = parseUsageWindow(req.body);
  if (!parsed.ok) return { status: 400, body: { error: "invalid_input", message: parsed.message } };
  const before = readUsageWindow(req.store.dataDir);
  if (before.set_by === "owner" && before.days === parsed.days) return answer(req);
  writeFileAtomic(join(req.store.dataDir, USAGE_WINDOW_FILE), `${JSON.stringify({ days: parsed.days }, null, 2)}\n`);
  appendEvent(req.store, USAGE_WINDOW_SET, NO_REF, { old: before.set_by === "owner" ? before.days : null, new: parsed.days }, req.now().toISOString());
  return answer(req);
}

const USAGE = "studio usage-window [set <days>]";

/** The verb's line for an answer's `window`, or undefined when it is not one. */
function windowLine(window: unknown): string | undefined {
  if (typeof window !== "object" || window === null) return undefined;
  const w = window as { days?: unknown; set_by?: unknown; file_error?: unknown };
  if (!isWindowDays(w.days) || (w.set_by !== "owner" && w.set_by !== "default")) return undefined;
  const whose = w.set_by === "owner" ? "set by you" : `the proposed default; studio usage-window set <days> sets yours${typeof w.file_error === "string" ? " (config/usage.json was not used: it does not read as a setting)" : ""}`;
  return `usage window: ${w.days} days (${whose}). In use / idle / off / stale read against it; it changes only what is shown, never what runs\n`;
}

const usageWindowCommand: ContributedSubcommand = Object.freeze({
  name: "usage-window",
  help: USAGE,
  async run(args: readonly string[], client: CliApiClient, out: CliSubcommandOutput): Promise<number> {
    let request: { method: "GET" | "PUT"; body?: unknown } | undefined;
    if (args.length === 0) request = { method: "GET" };
    else if (args.length === 2 && args[0] === "set" && /^[0-9]{1,9}$/.test(args[1] ?? "")) request = { method: "PUT", body: { days: Number(args[1]) } };
    if (request === undefined) {
      out.stderr.write(`usage: ${USAGE} (days: a whole number from 1 to ${MAX_USAGE_WINDOW_DAYS})\n`);
      return 2;
    }
    const res = await client.request(request.method, "/usage-window", request.body);
    const line = res.status === 200 && typeof res.body === "object" && res.body !== null ? windowLine((res.body as { window?: unknown }).window) : undefined;
    if (line === undefined) {
      const hint = res.status === 400 ? ` (days is a whole number from 1 to ${MAX_USAGE_WINDOW_DAYS})` : "";
      out.stderr.write(`studio: kernel API answered ${res.status} to ${request.method} /usage-window: ${errorOf(res.body)}${hint}\n`);
      return 1;
    }
    out.stdout.write(line);
    return 0;
  },
});

/** `GET /usage-window`, `PUT /usage-window` and the `studio usage-window` verb; no tools, handlers or due work. */
export const usagePart: ConsolePart = Object.freeze({
  ...emptyConsolePart("usage"),
  routes: Object.freeze([
    { method: "GET", path: "/usage-window", handler: async (req) => answer(req) },
    { method: "PUT", path: "/usage-window", handler: putRoute },
  ] satisfies ContributedRoute[]),
  subcommands: Object.freeze([usageWindowCommand]),
});
