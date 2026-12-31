// What the owner typed in the address field: an address to open, or words to search for (D263).
import { isIP } from "node:net";
import type { SearchEngine } from "../../src/api/contract";
import { bareHost } from "./addresses";
import { isThisComputer } from "./local-pages";

/** Each engine's own page for a search. The words go at the end. */
const SEARCH_PAGES: Readonly<Record<SearchEngine, string>> = {
  duckduckgo: "https://duckduckgo.com/?q=",
  google: "https://www.google.com/search?q=",
  bing: "https://www.bing.com/search?q=",
  brave: "https://search.brave.com/search?q=",
  ecosia: "https://www.ecosia.org/search?q=",
};

/** A search with this engine, which Studio makes of the owner's words. */
export const isSearch = (address: string, engine: SearchEngine): boolean => address.startsWith(SEARCH_PAGES[engine]);

/** Written like a place: `name.example`, `localhost`, a number address, each with or without a port. */
function namesPlace(text: string): boolean {
  if (/\s|^[^/?#]*@/.test(text)) return false;
  try {
    const host = bareHost(new URL(`https://${text}`).hostname);
    // `42`, `16:9` and `4.5/10` are numbers, though a browser reads each as an address. Only the short forms of this computer's own are taken for one.
    if (/^\d+(?:\.\d+){0,2}\.?(?:[:/?#\\]|$)/.test(text)) return host.startsWith("127.") && /[.:/?#]/.test(text);
    return host === "localhost" || isIP(host) !== 0 || /\.(?:xn--[a-z0-9-]+|[a-z]{2,})$/.test(host);
  } catch {
    return false;
  }
}

/** Whether an address holds a name or a password, or can't be read, which is no reason to send it off either. */
function holdsName(address: string): boolean {
  try {
    const { username, password } = new URL(address);
    return username !== "" || password !== "";
  } catch {
    return true;
  }
}

/** `https://`, but `http://` for a place on this computer: what runs there rarely has a certificate. */
const withScheme = (text: string): string => (isThisComputer(URL.parse(`http://${text}`)?.hostname ?? "") ? `http://${text}` : `https://${text}`);

/** The address to open. A place on this computer or its network is one too, so it never goes to a search engine. */
export function addressFor(typed: string, engine: SearchEngine): string | undefined {
  const text = typed.trim();
  if (text === "") return undefined;
  // `about:`, `file:`, `javascript:` and the like are kept as they are: the check that follows refuses them.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) || /^(?:about|blob|data|file|javascript|view-source):/i.test(text)) return text;
  // A name and password before a site, and a name in the owner's own network with its port: neither goes to a search engine.
  if (/^[^\s/:@]+:(?:\S.*)?@\S+$/.test(text) || /^(?=[^:]*[a-z])[a-z0-9-]+:\d{1,5}(?:[/?#]\S*)?$/i.test(text)) return withScheme(text);
  // A name and password among other words, and a file of the owner's.
  const secret = /(?:^|\s)([^\s/:@]+:\S*@\S+)/.exec(text)?.[1];
  const signIn = secret === undefined || secret.includes("://") ? secret : `https://${secret}`;
  if (signIn !== undefined && holdsName(signIn)) return signIn;
  if (/^(?:~?\/|[a-z]:[\\/]|\\\\)/i.test(text)) return `file:${text}`;
  if (/^::1(?:[/?#]|$)/.test(text)) return "http://[::1]";
  if (isIP(text) === 6) return withScheme(`[${text}]`);
  return namesPlace(text) ? withScheme(text) : SEARCH_PAGES[engine] + encodeURIComponent(text);
}
