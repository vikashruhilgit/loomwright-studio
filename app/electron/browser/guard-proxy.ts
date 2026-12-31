// The one way out of Studio's browser (D230). Chromium looks names up itself, so a check made before a page loads proves
// nothing about the connection made after it. The browser's profile is therefore pointed at this small proxy inside
// Studio: every connection, whatever part of a page asks for it, arrives here as a name, is judged (`addresses.ts`), and
// goes to exactly the address that was judged. With no proxy running, the profile reaches nothing.
//
// It listens on this Mac only, while a page is open, and answers only the browser: each page gets a new password. It
// counts what a page brings in, reads none of it (https passes through sealed) and logs nothing.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, request as httpRequest } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { connect } from "node:net";
import type { AddressInfo, Socket } from "node:net";
import type { Duplex } from "node:stream";
import { bareHost, only } from "./addresses";
import type { Address, Vet } from "./addresses";
import type { BrowserReason } from "./types";

/** The ports of every proxy that runs now, Wright's too. */
export const guardPorts = new Set<number>();

const HOST = "127.0.0.1";
const USER = "studio";
const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-connection", "proxy-authorization", "proxy-authenticate", "upgrade", "te", "trailer"]);

export interface GuardProxy {
  readonly port: number;
  readonly username: string;
  readonly password: string;
  /** Cuts every connection there is, so nothing more arrives on them. New ones are welcome. */
  cut(): void;
  /** Cuts every connection and lets no new one in, but keeps its port, so that no other program can take it. */
  refuse(): void;
  /** The same, and lets go of its port. Only once nothing is led there any more. */
  close(): void;
}

export interface GuardProxyOptions {
  readonly vet: Vet;
  readonly onBytes: (count: number) => void;
  readonly onRefused: (host: string, reason: BrowserReason) => void;
}

export async function startGuardProxy({ vet, onBytes, onRefused }: GuardProxyOptions): Promise<GuardProxy> {
  const password = randomBytes(24).toString("hex");
  const expected = Buffer.from(`Basic ${Buffer.from(`${USER}:${password}`).toString("base64")}`);
  const sockets = new Set<Duplex>();
  let closed = false;
  const track = <T extends Duplex>(socket: T): T => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    // Page connections break all the time; the page itself shows what is missing.
    socket.on("error", () => socket.destroy());
    if (closed) socket.destroy();
    return socket;
  };
  const known = (req: IncomingMessage): boolean => {
    const given = Buffer.from(req.headers["proxy-authorization"] ?? "");
    return given.length === expected.length && timingSafeEqual(given, expected);
  };
  const dial = (addresses: readonly Address[], port: number): Socket => track(connect({ host: "judged.invalid", port, lookup: only(addresses), autoSelectFamily: true }));

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      if (!known(req)) return void res.writeHead(407, { "Proxy-Authenticate": 'Basic realm="Studio"' }).end();
      // Only the proxy form (`GET http://host/path`) is served, so a web page elsewhere can't talk to this port.
      if (!/^http:\/\//i.test(req.url ?? "")) return void res.writeHead(400).end();
      const url = new URL(req.url ?? "");
      const judged = await vet(url.hostname, Number(url.port || 80));
      if (!judged.ok) {
        onRefused(bareHost(url.hostname), judged.reason);
        return void req.socket.destroy();
      }
      const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => !HOP_BY_HOP.has(name)));
      const upstream = httpRequest({ method: req.method, path: url.pathname + url.search, headers, createConnection: () => dial(judged.addresses, judged.port) }, (answer) => {
        const back = Object.fromEntries(Object.entries(answer.headers).filter(([name, value]) => !HOP_BY_HOP.has(name) && value !== undefined));
        res.writeHead(answer.statusCode ?? 502, back);
        answer.on("data", (chunk: Buffer) => onBytes(chunk.length));
        answer.on("error", () => res.destroy());
        answer.pipe(res);
      });
      // Cut rather than answered: an answer made up here would pass for the site's own page.
      upstream.on("error", () => req.socket.destroy());
      res.on("close", () => upstream.destroy());
      req.pipe(upstream);
    })().catch(() => req.socket.destroy());
  });

  server.on("connection", track);
  server.on("connect", (req: IncomingMessage, client: Duplex, head: Buffer) => {
    void (async () => {
      if (!known(req)) return void client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="Studio"\r\nContent-Length: 0\r\n\r\n');
      const url = new URL(`http://${req.url ?? ""}`);
      const judged = await vet(url.hostname, Number(url.port || 80));
      if (!judged.ok) {
        onRefused(bareHost(url.hostname), judged.reason);
        return void client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      }
      const upstream = dial(judged.addresses, judged.port);
      upstream.once("connect", () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length > 0) upstream.write(head);
        upstream.on("data", (chunk: Buffer) => onBytes(chunk.length));
        upstream.pipe(client);
        client.pipe(upstream);
      });
      upstream.on("close", () => client.destroy());
      client.on("close", () => upstream.destroy());
    })().catch(() => client.destroy());
  });

  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, HOST, done);
  });
  const cut = (): void => {
    for (const socket of sockets) socket.destroy();
  };
  const refuse = (): void => {
    closed = true;
    cut();
  };
  const { port } = server.address() as AddressInfo;
  guardPorts.add(port);
  server.once("close", () => guardPorts.delete(port));
  return {
    port,
    username: USER,
    password,
    cut,
    refuse,
    close: () => {
      refuse();
      server.close();
    },
  };
}
