// Which addresses Studio's browser may reach (D230). Only http and https, and only the public internet: never this Mac
// (Studio's kernel included), its own network, or an address set aside for private or special use.
//
// A name is judged by what it resolves to, and the connection is then made to exactly those addresses
// (`guard-proxy.ts`), so a name can't answer "public" to the check and "private" to the connection.
import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import type { LookupFunction } from "node:net";
import { networkInterfaces } from "node:os";
import type { BrowserReason } from "./types.js";

export interface Address {
  readonly address: string;
  readonly family: number;
}
export type Lookup = (host: string) => Promise<readonly Address[]>;

/** How long a name may take. Whoever answers for a site can also not answer, and nothing else here would end the wait. */
export const LOOKUP_MS = 10_000;

export const systemLookup: Lookup = (host) => dnsLookup(host, { all: true });

/** Hands a connection the judged addresses, so nothing is looked up a second time. */
export const only = (addresses: readonly Address[]): LookupFunction => (_host, _options, done) => done(null, addresses.map((a) => ({ ...a })));

const REFUSED_V4 = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) REFUSED_V4.addSubnet(net, prefix, "ipv4");

/** IPv6 is judged the other way round: only the public block, less the parts of it that are not the public internet. */
const PUBLIC_V6 = new BlockList();
PUBLIC_V6.addSubnet("2000::", 3, "ipv6");
const REFUSED_V6 = new BlockList();
for (const [net, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) REFUSED_V6.addSubnet(net, prefix, "ipv6");
/** A network with no IPv4 of its own reaches it through these, the IPv4 address in the last 32 bits. */
const NAT64 = new BlockList();
NAT64.addSubnet("64:ff9b::", 96, "ipv6");

/** The networks this Mac sits on right now. With IPv6 a home's machines have public addresses, so ranges alone miss them. */
export function ownNetworks(interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces()): BlockList {
  const own = new BlockList();
  for (const entry of Object.values(interfaces).flatMap((list) => list ?? [])) {
    const family = entry.family === "IPv6" ? "ipv6" : "ipv4";
    const prefix = Number(entry.cidr?.split("/")[1] ?? Number.NaN);
    own.addAddress(entry.address, family);
    // A prefix this short is a tunnel's "everything", not a network of neighbours.
    if (prefix >= (family === "ipv6" ? 48 : 8)) own.addSubnet(entry.address, prefix, family);
  }
  return own;
}

/** The IPv4 address in the last 32 bits of an IPv6 one. */
function embeddedV4(address: string): string {
  const tail = new URL(`http://[${address}]/`).hostname.slice(1, -1).split(":").slice(-2).map((part) => Number.parseInt(part === "" ? "0" : part, 16));
  const [high = 0, low = 0] = tail;
  return [high >> 8, high & 255, low >> 8, low & 255].join(".");
}

export function isPublicAddress(address: string, own: BlockList = ownNetworks()): boolean {
  const family = isIP(address);
  if (family === 4) return !REFUSED_V4.check(address, "ipv4") && !own.check(address, "ipv4");
  // A scoped address (`fe80::1%en0`) is always a local one.
  if (family !== 6 || address.includes("%")) return false;
  if (NAT64.check(address, "ipv6")) return isPublicAddress(embeddedV4(address), own);
  return PUBLIC_V6.check(address, "ipv6") && !REFUSED_V6.check(address, "ipv6") && !own.check(address, "ipv6");
}

/** A URL's host without the brackets of an IPv6 one, nor the final dots a name may carry. */
export const bareHost = (hostname: string): string => hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "").toLowerCase();

/** What the address alone settles, before any name is looked up. The URL parser has already turned `0x7f.1` into `127.0.0.1`. */
export function refuseAddress(text: string): BrowserReason | undefined {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "not-web";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "not-web";
  // A name and password inside an address: a sign-in nobody approved, and a way to disguise the real site.
  if (url.username !== "" || url.password !== "") return "site-password";
  const host = bareHost(url.hostname);
  if (isIP(host) !== 0) return isPublicAddress(host) ? undefined : "private-address";
  return host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ? "private-address" : undefined;
}

export type Vetted = { readonly ok: true; readonly addresses: readonly Address[]; readonly port: number } | { readonly ok: false; readonly reason: BrowserReason };
export type Vet = (host: string, port: number) => Promise<Vetted>;

/** Rejects when the name takes too long. The system's own search can't be called off: it ends by itself, and nobody waits for its answer. */
function inTime<T>(answer: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("too slow")), LOOKUP_MS);
  });
  return Promise.race([answer, late]).finally(() => clearTimeout(timer));
}

/** `testPort` is the test seam's (`test-seam.ts`): a made-up name's own local port. Absent in every packaged build. */
export function createVet(lookup: Lookup, testPort: (host: string) => number | undefined = () => undefined): Vet {
  return async (rawHost, port) => {
    const host = bareHost(rawHost);
    const local = testPort(host);
    if (local !== undefined) return { ok: true, addresses: [{ address: "127.0.0.1", family: 4 }], port: local };
    let addresses: readonly Address[];
    const literal = isIP(host);
    try {
      addresses = literal === 0 ? await inTime(lookup(host)) : [{ address: host, family: literal }];
    } catch {
      return { ok: false, reason: "not-found" };
    }
    if (addresses.length === 0) return { ok: false, reason: "not-found" };
    // One private answer among public ones refuses the name: an honest site has no reason to mix them.
    const own = ownNetworks();
    if (!addresses.every(({ address }) => isPublicAddress(address, own))) return { ok: false, reason: "private-address" };
    return { ok: true, addresses, port };
  };
}
