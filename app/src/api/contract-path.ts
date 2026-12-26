// The one check that decides which requests leave the app. The main process runs it on every call
// (`electron/kernel-connection.ts`), and the unit tests' fake bridge runs the same one (`store/fake-bridge.ts`), so a
// request a test accepts is one the app would send.
import { CONTRACT_ROUTES } from "./contract";
import type { ApiRequest } from "./contract";

/** The routes the main process will call: `CONTRACT_ROUTES`, less the feed's upgrade (never a plain request). */
const CALLABLE = CONTRACT_ROUTES.filter((r) => r.path !== "/events/stream").map((r) => ({
  method: r.method,
  segments: r.path.split("/").slice(1),
}));

/** `.` and `..` are dot-segments: URL parsing removes them, so a param holding one would move the call off the contract route. */
const DOT_SEGMENTS: ReadonlySet<string> = new Set([".", ".."]);

/** True when URL parsing leaves `path` exactly as built (no dot-segment removed, nothing re-encoded). */
function resolvesUnchanged(path: string): boolean {
  return new URL(path, "http://127.0.0.1").pathname === path;
}

/**
 * The request's path with its params filled in, or `undefined` when it is not a contract route.
 * A param is URL-encoded, so it can never add a segment; a param that is exactly `.` or `..`
 * is refused, and so is any filled path that URL parsing would change, so the path sent is
 * always the contract route the request named.
 */
export function contractPath(req: ApiRequest): string | undefined {
  if (typeof req.path !== "string" || !req.path.startsWith("/")) return undefined;
  const segments = req.path.split("/").slice(1);
  const route = CALLABLE.find((r) => r.method === req.method && r.segments.length === segments.length && r.segments.every((s, i) => s === segments[i]));
  if (route === undefined) return undefined;
  const filled: string[] = [];
  for (const segment of route.segments) {
    if (!segment.startsWith(":")) {
      filled.push(segment);
      continue;
    }
    const value = req.params?.[segment.slice(1)];
    if (value === undefined) return undefined;
    // Coercing and encoding can both throw (a `toString` that throws; a lone
    // UTF-16 surrogate is a URIError): either is a param no route can carry.
    let text: string;
    let encoded: string;
    try {
      text = String(value);
      encoded = encodeURIComponent(text);
    } catch {
      return undefined;
    }
    if (text === "" || DOT_SEGMENTS.has(text)) return undefined;
    filled.push(encoded);
  }
  const path = `/${filled.join("/")}`;
  return resolvesUnchanged(path) ? path : undefined;
}
