// Throwaway pages for the tests of the owner's own tabs, on names under `.test` that lead to this server alone.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { BROWSER_TEST_ENV } from "../../electron/browser/test-seam";

export interface OwnPages {
  readonly env: Readonly<Record<string, string>>;
  readonly port: number;
  /** `METHOD host/path` of every request, in order. */
  readonly asked: string[];
  /** The names of the cookies that came with each request for `/echo`. `/cookies` sets two, `strict` and `lax`. */
  readonly brought: string[];
  readonly close: () => Promise<void>;
}

export async function startOwnPages(pages: Readonly<Record<string, string>>, more: Readonly<Record<string, readonly string[]>> = {}): Promise<OwnPages> {
  const asked: string[] = [];
  const brought: string[] = [];
  const server = createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0] ?? "";
    asked.push(`${req.method} ${req.headers.host}${path}`);
    const body = pages[path];
    if (path === "/echo") brought.push((req.headers.cookie ?? "").split("; ").map((one) => one.split("=")[0]).sort().join(" "));
    if (path === "/cookies") res.setHeader("Set-Cookie", ["strict=1; SameSite=Strict; Path=/", "lax=1; SameSite=Lax; Path=/"]);
    if (path === "/to-two") return void res.writeHead(302, { Location: "http://two.test/echo" }).end();
    if (path === "/file") return void res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Disposition": "attachment; filename=x.bin" }).end("x");
    if (path === "/packed") return void res.writeHead(200, { "Content-Type": "application/signed-exchange;v=b3", "X-Content-Type-Options": "nosniff" }).end("x");
    if (path === "/pdf") return void res.writeHead(200, { "Content-Type": "application/pdf" }).end("%PDF-1.4");
    if (path === "/worker.js") return void res.writeHead(200, { "Content-Type": "text/javascript" }).end("");
    // One that never answers, and one that never ends.
    if (path === "/never") return;
    if (path === "/endless") return void res.writeHead(200, { "Content-Type": "text/html" }).write(`<!doctype html><title>Endless</title><h1>Begins</h1>${" ".repeat(2_048)}`);
    if (path === "/to-this-computer") return void res.writeHead(302, { Location: "http://127.0.0.1:9/" }).end();
    res.writeHead(body === undefined ? 404 : 200, { "Content-Type": "text/html", "Permissions-Policy": "picture-in-picture=(" }).end(`<!doctype html>${path === "/no-title" ? "" : `<title>Page ${path}</title>`}${body ?? "missing"}`);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return {
    env: { [BROWSER_TEST_ENV]: JSON.stringify({ hosts: { "one.test": port, "two.test": port, ...more } }) },
    port,
    asked,
    brought,
    close: () => new Promise((done) => {
      server.closeAllConnections();
      server.close(() => done());
    }),
  };
}
