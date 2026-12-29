/**
 * Requests no page gets, told by what Chromium itself writes on them. A page can't leave these headers out.
 * - A background worker outlives its page and could answer for a site later without the site being asked.
 * - A page fetched ahead opens as the site sent it, without what Studio adds to every page.
 */
export function unasked(headers: Readonly<Record<string, string>>): "worker" | "ahead" | undefined {
  for (const [name, value] of Object.entries(headers)) {
    if (/^service-worker$/i.test(name)) return "worker";
    if (/^(?:sec-)?purpose$/i.test(name) && /\bprefetch\b/i.test(value)) return "ahead";
  }
  return undefined;
}

/** A page packed by its site with headers of its own (a signed exchange): it too would open without what Studio adds. */
export const isPacked = (types: readonly string[]): boolean => types.some((type) => /^\s*application\/signed-exchange\b/i.test(type));
