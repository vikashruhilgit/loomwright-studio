// Pages of this computer: which addresses count, and what the proxy of one of them connects to, with real sockets.
import { createServer, request } from "node:http";
import type { Server } from "node:http";
import { connect } from "node:net";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createVet } from "./addresses";
import { guardPorts, startGuardProxy } from "./guard-proxy";
import type { GuardProxy } from "./guard-proxy";
import { allStudiosPorts, isAt, localPlace, localVet, studiosOwn } from "./local-pages";
import type { LocalPlace } from "./local-pages";

const place = (address: string): LocalPlace => localPlace(address) as LocalPlace;

describe("which addresses are of this computer", () => {
  it.each([
    ["http://localhost:5173/a?b", "http://localhost:5173", 5173],
    ["http://LOCALHOST/", "http://localhost", 80],
    ["https://localhost", "https://localhost", 443],
    ["http://127.0.0.1:8080", "http://127.0.0.1:8080", 8080],
    ["http://127.1:8080", "http://127.0.0.1:8080", 8080],
    ["http://[0:0:0:0:0:0:0:1]:3000/", "http://[::1]:3000", 3000],
  ])("%s", (address, origin, port) => expect(localPlace(address)).toMatchObject({ origin, port }));

  it.each(["http://127.0.0.2:3000", "http://0.0.0.0:3000", "http://[::]:3000", "http://[::ffff:127.0.0.1]:3000", "http://app.localhost:3000", "http://localhost.:3000", "http://studio.local", "http://192.168.1.4:3000", "http://10.0.0.1", "http://tidewater.example", "http://me:pw@localhost:3000", "ftp://localhost", "ws://localhost:3000", "file:///etc/hosts", "localhost", ""])(
    "%s doesn't count",
    (address) => expect(localPlace(address)).toBeUndefined(),
  );

  it("one yes is for one scheme, host and port, and a WebSocket goes where its page is", () => {
    const at = place("http://localhost:5173/");
    expect(["http://localhost:5173/x", "ws://localhost:5173/hmr"].map((address) => isAt(at, address))).toEqual([true, true]);
    for (const address of ["https://localhost:5173/", "wss://localhost:5173/", "http://localhost:5174/", "http://127.0.0.1:5173/", "http://[::1]:5173/", "http://localhost/", "http://localhost.:5173/", "https://tidewater.example/"]) expect(isAt(at, address)).toBe(false);
  });
});

describe("Studio's own ports", () => {
  it("are the kernel's, each other one it names, and every guard proxy's", async () => {
    guardPorts.add(4100);
    const ports = await allStudiosPorts(async () => ({ state: "found", port: 4317, also: [47253] }))();
    guardPorts.delete(4100);
    expect([...(ports ?? [])]).toEqual(expect.arrayContaining([4317, 47253, 4100]));
    expect(ports?.has(5173)).toBe(false);
  });
  it.each([
    ["isn't found", async () => ({ state: "unreachable", reason: "daemon_not_running" }) as const],
    ["doesn't say what else it listens on", async () => ({ state: "found", port: 4317 }) as const],
    ["can't be asked", () => Promise.reject(new Error("no answer"))],
  ])("can't be told where the kernel %s, so nothing opens", async (_how, kernel) => expect(await studiosOwn(5173, allStudiosPorts(kernel))).toBe("studio-unsure"));
});

describe("the proxy of one address", () => {
  let site: Server;
  let other: Server;
  let sitePort = 0;
  let otherPort = 0;
  let asked = 0;
  let own: ReadonlySet<number> | undefined;
  const proxies: GuardProxy[] = [];
  const listen = async (server: Server, host = "127.0.0.1"): Promise<number> => {
    await new Promise<void>((done) => server.listen(0, host, done));
    return (server.address() as AddressInfo).port;
  };
  /** Every name leads to this computer, as a hostile one would. */
  const everywhere = createVet(async () => [{ address: "127.0.0.1", family: 4 }]);
  const start = async (vet = everywhere): Promise<GuardProxy> => {
    const proxy = await startGuardProxy({ vet, onBytes: () => undefined, onRefused: () => undefined });
    proxies.push(proxy);
    return proxy;
  };
  const forPlace = (address: string): Promise<GuardProxy> => start(localVet(place(address), async () => own && new Set([...own, ...guardPorts]), everywhere));
  const head = ({ username, password }: GuardProxy): string => `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
  const get = (proxy: GuardProxy, to: string): Promise<string> =>
    new Promise((resolve) => {
      const req = request({ host: "127.0.0.1", port: proxy.port, path: to, agent: false, headers: { Host: new URL(to).host, "Proxy-Authorization": head(proxy) } }, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += String(chunk)));
        res.on("end", () => resolve(body));
      });
      req.on("error", () => resolve("cut"));
      req.end();
    });
  /** As a WebSocket and `https` go. */
  const tunnel = (proxy: GuardProxy, to: string): Promise<string> =>
    new Promise((resolve) => {
      let text = "";
      const socket = connect(proxy.port, "127.0.0.1", () => socket.write(`CONNECT ${to} HTTP/1.1\r\nHost: ${to}\r\nProxy-Authorization: ${head(proxy)}\r\n\r\n`));
      socket.on("data", (chunk) => {
        if (text === "" && String(chunk).includes(" 200 ")) socket.write("GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
        text += String(chunk);
      });
      socket.on("close", () => resolve(text));
      socket.on("error", () => undefined);
    });

  beforeEach(async () => {
    asked = 0;
    own = new Set();
    site = createServer((_req, res) => ((asked += 1), res.end("the page")));
    other = createServer((_req, res) => ((asked += 1), res.end("another")));
    [sitePort, otherPort] = [await listen(site), await listen(other)];
  });
  afterEach(() => {
    for (const proxy of proxies.splice(0)) proxy.close();
    for (const server of [site, other]) {
      server.closeAllConnections();
      server.close();
    }
  });

  it("leads to that address, by each of the names it can have", async () => {
    for (const host of ["localhost", "127.0.0.1"]) {
      const proxy = await forPlace(`http://${host}:${sitePort}`);
      expect(await get(proxy, `http://${host}:${sitePort}/`)).toBe("the page");
      expect(await tunnel(proxy, `${host}:${sitePort}`)).toContain("the page");
    }
  });

  it("leads to one that listens on ::1 alone", async () => {
    const six = createServer((_req, res) => res.end("six"));
    const port = await listen(six, "::1");
    try {
      for (const host of ["localhost", "[::1]"]) expect(await get(await forPlace(`http://${host}:${port}`), `http://${host}:${port}/`)).toBe("six");
    } finally {
      six.close();
    }
  });

  it("leads to no other address of this computer, whatever it is called", async () => {
    const proxy = await forPlace(`http://localhost:${sitePort}`);
    for (const to of [`localhost:${otherPort}`, `127.0.0.1:${sitePort}`, `[::1]:${sitePort}`, `localhost.:${sitePort}`, `app.localhost:${sitePort}`, `rebound.example:${sitePort}`, `0.0.0.0:${sitePort}`, `[::ffff:127.0.0.1]:${sitePort}`]) {
      expect(await get(proxy, `http://${to}/`), to).toBe("cut");
      expect(await tunnel(proxy, to), to).toMatch(/^HTTP\/1\.1 403 /);
    }
    expect(asked).toBe(0);
  });

  it("the proxy of any other tab leads nowhere here, also while the address is allowed", async () => {
    await forPlace(`http://localhost:${sitePort}`);
    const proxy = await start();
    for (const to of [`localhost:${sitePort}`, `127.0.0.1:${sitePort}`, `rebound.example:${sitePort}`]) {
      expect(await get(proxy, `http://${to}/`)).toBe("cut");
      expect(await tunnel(proxy, to)).toMatch(/^HTTP\/1\.1 403 /);
    }
    expect(asked).toBe(0);
  });

  it("a port that Studio takes later is refused at the next connection, and so is any while Studio can't tell", async () => {
    const proxy = await forPlace(`http://localhost:${sitePort}`);
    expect(await get(proxy, `http://localhost:${sitePort}/`)).toBe("the page");
    own = new Set([sitePort]);
    expect(await get(proxy, `http://localhost:${sitePort}/`)).toBe("cut");
    expect(await tunnel(proxy, `localhost:${sitePort}`)).toMatch(/^HTTP\/1\.1 403 /);
    own = undefined;
    expect(await get(proxy, `http://localhost:${sitePort}/`)).toBe("cut");
    expect(asked).toBe(1);
  });

  it("the guard proxies are Studio's own ports, and stop being so when they end", async () => {
    const first = await start();
    expect(guardPorts.has(first.port)).toBe(true);
    const proxy = await forPlace(`http://127.0.0.1:${first.port}`);
    expect(await tunnel(proxy, `127.0.0.1:${first.port}`)).toMatch(/^HTTP\/1\.1 403 /);
    first.close();
    await expect.poll(() => guardPorts.has(first.port)).toBe(false);
  });
});
