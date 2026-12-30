// Who a web address belongs to. The main process sorts sign-ins by it, and the window says by it which tabs a press reaches: both must
// mean the same.
import { getDomain } from "tldts";

/**
 * Whose host it is: `shop.test` for `www.shop.test`, `shop.co.uk` for `www.shop.co.uk`, and `a.github.io` for itself, by the official
 * list of endings that others register names under. Chromium groups by the same list. Where a company isn't on it, its customers'
 * pages (`a.atlassian.net` and `b.atlassian.net`) count as one site.
 */
export function siteOf(host: string): string {
  const name = host.replace(/^\./, "");
  // A dot at the end would make one site of all that have it.
  if (host.includes(":") || name.split(".").includes("")) return host;
  return getDomain(name, { allowPrivateDomains: true, validateHostname: false }) ?? name;
}
/** Undefined for anything that isn't a web address. */
export function siteAt(address: string): string | undefined {
  const url = URL.parse(address);
  return url !== null && /^https?:$/.test(url.protocol) && !url.hostname.endsWith(".") ? siteOf(url.hostname) : undefined;
}
