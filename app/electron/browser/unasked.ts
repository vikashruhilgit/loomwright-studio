/**
 * Requests no page gets, told by what Chromium itself writes on them; a page can't write or leave out these headers.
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
