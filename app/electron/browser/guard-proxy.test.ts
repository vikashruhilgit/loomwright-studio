// The proxy on its own, with real sockets on this machine: who it answers, where it connects, and how it is cut off.
import { createServer, request } from "node:http";
import type { IncomingHttpHeaders, Server } from "node:http";
import { connect, createServer as createNet } from "node:net";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { Vet } from "./addresses";
import { guardPorts, startGuardProxy } from "./guard-proxy";
import type { GuardProxy } from "./guard-proxy";

let site: Server;
let sitePort = 0;
let got: IncomingHttpHeaders | undefined;
let proxy: GuardProxy;
let bytes = 0;
let refused: [string, string][] = [];
/** `good.example` is judged to be the test's server; everything else is private. The name exists nowhere, so arriving proves the judged address was used. */
const vet: Vet = async (host) => (host === "good.example" ? { ok: true, addresses: [{ address: "127.0.0.1", family: 4 }], port: sitePort } : { ok: false, reason: "private-address" });

beforeEach(async () => {
  bytes = 0;
  refused = [];
  got = undefined;
  site = createServer((req, res) => {
    got = req.headers;
    res.writeHead(200, { "Set-Cookie": ["a=1", "b=2"] }).end("0123456789");
  });
  await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
  sitePort = (site.address() as AddressInfo).port;
  proxy = await startGuardProxy({ vet, onBytes: (n) => (bytes += n), onRefused: (host, reason) => refused.push([host, reason]) });
});
afterEach(() => {
  proxy.close();
  site.closeAllConnections();
  site.close();
});

const auth = (): string => `Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString("base64")}`;
/** One plain request through the proxy: its status and body, or "cut". */
const get = (path: string, authorization: string | undefined): Promise<string> =>
  new Promise((resolve) => {
    const req = request({ host: "127.0.0.1", port: proxy.port, path, agent: false, headers: { Host: "good.example", ...(authorization === undefined ? {} : { "Proxy-Authorization": authorization }) } }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += String(chunk)));
      res.on("end", () => resolve(`${res.statusCode} ${body}`));
    });
    req.on("error", () => resolve("cut"));
    req.end();
  });
/** Opens a tunnel and answers its first line, and what a request inside it brings back. */
const tunnel = (to: string, authorization: string): Promise<string> =>
  new Promise((resolve) => {
    let text = "";
    const socket = connect(proxy.port, "127.0.0.1", () => socket.write(`CONNECT ${to} HTTP/1.1\r\nHost: ${to}\r\nProxy-Authorization: ${authorization}\r\n\r\n`));
    socket.on("data", (chunk) => {
      if (text === "" && String(chunk).includes(" 200 ")) socket.write("GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
      text += String(chunk);
    });
    socket.on("close", () => resolve(text));
    socket.on("error", () => undefined);
  });

it("carries a request to the judged address, keeps every cookie, counts the bytes and drops its own password", async () => {
  expect(await get("http://good.example/", auth())).toBe("200 0123456789");
  expect(bytes).toBe(10);
  expect(got?.host).toBe("good.example");
  expect(got).not.toHaveProperty("proxy-authorization");
});

it("carries a sealed connection the same way", async () => {
  expect(await tunnel("good.example:443", auth())).toMatch(/^HTTP\/1\.1 200 .*0123456789/s);
  expect(bytes).toBeGreaterThan(10);
});

it("cuts off a refused address, plain or sealed, and says which", async () => {
  expect(await get("http://127.0.0.1/", auth())).toBe("cut");
  expect(await tunnel("bad.example:443", auth())).toMatch(/^HTTP\/1\.1 403/);
  expect(refused).toEqual([["127.0.0.1", "private-address"], ["bad.example", "private-address"]]);
  expect(got).toBeUndefined();
});

it("cuts a request whose site doesn't answer, and never makes up a page", async () => {
  site.close();
  expect(await get("http://good.example/", auth())).toBe("cut");
});

it("answers nobody without this page's password, and no ordinary web request", async () => {
  for (const wrong of [undefined, "Basic c3R1ZGlvOg==", "Basic x"]) expect(await get("http://good.example/", wrong)).toMatch(/^407/);
  expect(await tunnel("good.example:443", "Basic x")).toMatch(/^HTTP\/1\.1 407/);
  expect(await get("/", auth())).toMatch(/^400/);
  expect(got).toBeUndefined();
});

it("closing it cuts what is open and lets nothing new in", async () => {
  site.removeAllListeners("request");
  const waiting = get("http://good.example/", auth());
  await new Promise<void>((done) => site.once("request", () => done()));
  proxy.close();
  expect(await waiting).toBe("cut");
  expect(await get("http://good.example/", auth())).toBe("cut");
});

it("refusing cuts what is open and lets nothing new in, and no other program can take the port until it is closed", async () => {
  site.removeAllListeners("request");
  const waiting = get("http://good.example/", auth());
  await new Promise<void>((done) => site.once("request", () => done()));
  proxy.refuse();
  expect(await waiting).toBe("cut");
  expect(await get("http://good.example/", auth())).toBe("cut");
  const take = (): Promise<string> =>
    new Promise((done) => {
      const other = createNet();
      other.once("error", (error: NodeJS.ErrnoException) => done(String(error.code)));
      other.listen(proxy.port, "127.0.0.1", () => other.close(() => done("taken")));
    });
  expect([await take(), guardPorts.has(proxy.port)]).toEqual(["EADDRINUSE", true]);
  proxy.close();
  await expect.poll(take).toBe("taken");
  expect(guardPorts.has(proxy.port)).toBe(false);
});
