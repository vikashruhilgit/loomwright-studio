// Pages that a program on this computer serves, in the owner's ordinary tabs (D329): one exact scheme, host and port, allowed because
// the owner typed it. Each address has a store and a guard proxy of its own, and only that proxy may connect to it. So no page in any
// other tab has a way there: its own proxy refuses it, as before.
import type { KernelWhere } from "../kernel-place";
import type { Address, Vet } from "./addresses";
import { guardPorts } from "./guard-proxy";

/** The only names for this computer that count. Any other, also one that leads here, stays refused. */
const HOSTS: Readonly<Record<string, readonly Address[]>> = {
  localhost: [{ address: "127.0.0.1", family: 4 }, { address: "::1", family: 6 }],
  "127.0.0.1": [{ address: "127.0.0.1", family: 4 }],
  "[::1]": [{ address: "::1", family: 6 }],
};

export interface LocalPlace {
  /** Scheme, host and port: what was allowed. */
  readonly origin: string;
  readonly hostname: string;
  readonly port: number;
}

const portOf = (url: URL): number => Number(url.port || (url.protocol === "https:" ? 443 : 80));

/** The place of a page on this computer, or undefined for any other address. The URL parser has already turned `0x7f.1` into `127.0.0.1`. */
export function localPlace(address: string): LocalPlace | undefined {
  const url = URL.parse(address);
  if (url === null || (url.protocol !== "http:" && url.protocol !== "https:") || url.username !== "" || url.password !== "" || !Object.hasOwn(HOSTS, url.hostname)) return undefined;
  return { origin: url.origin, hostname: url.hostname, port: portOf(url) };
}

/** Whether `address` is on exactly this place. A WebSocket goes where a web address goes. */
export const isAt = (place: LocalPlace, address: string): boolean => localPlace(address.replace(/^ws(s?):/i, "http$1:"))?.origin === place.origin;

/** The ports Studio itself uses now. Undefined when that can't be told: then nothing on this computer is opened. */
export type StudiosPorts = () => Promise<ReadonlySet<number> | undefined>;

/** The kernel's ports and every guard proxy's. Undefined where the kernel isn't found, or doesn't say what else it listens on. */
export function allStudiosPorts(kernel: () => Promise<KernelWhere>): StudiosPorts {
  return async () => {
    const found = await kernel();
    return found.state === "found" && found.also !== undefined ? new Set([found.port, ...found.also, ...guardPorts]) : undefined;
  };
}

/** Why a port on this computer isn't opened, asked anew each time: Studio can take one at any moment. */
export async function studiosOwn(port: number, ports: StudiosPorts): Promise<"studio-address" | "studio-unsure" | undefined> {
  const own = await ports().catch(() => undefined);
  if (own === undefined) return "studio-unsure";
  return own.has(port) ? "studio-address" : undefined;
}

/** For the proxy of one place: that place, looked up nowhere, and otherwise what every page may reach. */
export function localVet(place: LocalPlace, ports: StudiosPorts, elsewhere: Vet): Vet {
  return async (host, port) => {
    if (host.toLowerCase() !== place.hostname || port !== place.port) return elsewhere(host, port);
    if ((await studiosOwn(port, ports)) !== undefined) return { ok: false, reason: "private-address" };
    return { ok: true, addresses: HOSTS[place.hostname] ?? [], port };
  };
}

/** `hostname` as the URL parser gives it. */
export const isThisComputer = (hostname: string): boolean => Object.hasOwn(HOSTS, hostname);
