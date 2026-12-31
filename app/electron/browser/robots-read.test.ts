// The reader with real sockets on this machine: the judge below stands in for the address rules and leads made-up names
// to the test's own server.
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createVet } from "./addresses";
import { createRobotsReader, ROBOTS_LIMITS, ROBOTS_USER_AGENT } from "./robots-read";

let server: Server;
let port = 0;
let seen: IncomingMessage[] = [];
let answer: (req: IncomingMessage, res: ServerResponse) => void;
/** `*.test` is the test's server; `home.example` is a name that leads to a home router. */
const vet = createVet(async (host) => [{ address: host === "home.example" ? "192.168.1.1" : "8.8.8.8", family: 4 }], (host) => (host.endsWith(".test") ? port : undefined));
const read = (limits = {}, origin = "http://a.test") => createRobotsReader(vet, { ...ROBOTS_LIMITS, ...limits })(origin);
const sites = () => seen.map((req) => `${req.headers.host}${req.url}`);
const redirect = (to: (hop: number) => string | undefined) => {
  answer = (_req, res) => {
    const next = to(seen.length);
    if (next === undefined) res.end("rules");
    else res.writeHead(302, { Location: next }).end();
  };
};

beforeEach(async () => {
  seen = [];
  server = createServer((req, res) => {
    seen.push(req);
    answer(req, res);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
});
afterEach(() => {
  server.closeAllConnections();
  server.close();
});

it("asks for the one file, says who it is, and carries nothing else", async () => {
  answer = (_req, res) => res.end("rules");
  expect(await read()).toEqual({ kind: "file", text: "rules", cut: false });
  expect(sites()).toEqual(["a.test/robots.txt"]);
  expect(seen[0]?.headers).toEqual({ host: "a.test", "user-agent": ROBOTS_USER_AGENT, accept: expect.any(String), "accept-encoding": "identity", connection: "close" });
});

it.each([[404, "none"], [410, "none"], [400, "unknown"], [401, "unknown"], [403, "unknown"], [429, "unknown"], [202, "unknown"], [304, "unknown"], [500, "unknown"], [503, "unknown"]])("%i means %s", async (status, kind) => {
  answer = (_req, res) => res.writeHead(status).end();
  expect(await read()).toEqual({ kind });
});

it("follows five redirects, to other sites too, and not a sixth", async () => {
  redirect((hop) => (hop <= 5 ? `http://b${hop}.test/r` : undefined));
  expect(await read()).toMatchObject({ kind: "file", text: "rules" });
  seen = [];
  redirect((hop) => `/r${hop}`);
  expect(await read()).toEqual({ kind: "unknown" });
  expect(seen.length).toBe(6);
});

it.each(["http://127.0.0.1:PORT/", "http://localhost:PORT/", "http://[::1]:PORT/", "http://169.254.169.254/", "http://home.example/", "http://user:pass@a.test/", "file:///etc/hosts", "https://www.linkedin.com/robots.txt", "http://"])("doesn't follow a redirect to %s", async (to) => {
  redirect((hop) => (hop === 1 ? to.replace("PORT", String(port)) : undefined));
  expect(await read()).toEqual({ kind: "unknown" });
  expect(seen.length).toBe(1);
});

it("doesn't ask a private address in the first place", async () => {
  answer = (_req, res) => res.end("rules");
  for (const origin of [`http://127.0.0.1:${port}`, "http://home.example"]) expect(await read({}, origin)).toEqual({ kind: "unknown" });
  expect(seen).toEqual([]);
});

const CHECK = "<!doctype html><title>Just a moment...</title><p>Verify you are human</p>";
it.each([
  ["a check for robots", CHECK, {}, "unknown"],
  ["one behind a byte order mark and blank lines", `\uFEFF\n  ${CHECK}`, {}, "unknown"],
  ["one that only its header gives away", "<html></html>", { "cf-mitigated": "challenge" }, "unknown"],
  ["one of another maker", '<html><p id="cmsg">Please enable JS and disable any ad blocker</p><script src="https://ct.captcha-delivery.com/c.js"></script></html>', {}, "unknown"],
  ["one that asks for a captcha", "<html><script>var a = 1;</script><h1>Solve the CAPTCHA to go on</h1></html>", {}, "unknown"],
  // Many small sites answer every address with their front page: they have no rules file.
  ["a front page", '<!doctype html><script src="/recaptcha.js"></script><div id="root"></div>', {}, "file"],
  ["rules with such words in a comment", "# Are you a robot? Verify you are human\nUser-agent: *\nDisallow: /", {}, "file"],
])("%s in place of the rules is read as such", async (_what, text, headers, kind) => {
  answer = (_req, res) => void res.writeHead(200, headers as Record<string, string>).end(text);
  expect(await read()).toMatchObject({ kind });
});

it("stops at the size limit and says so", async () => {
  answer = (_req, res) => res.end("x".repeat(5_000));
  expect(await read({ bytes: 1_000 })).toEqual({ kind: "file", text: "x".repeat(1_000), cut: true });
  expect(await read({ bytes: 5_000 })).toMatchObject({ cut: false });
});

it("gives up on a site that is slow, breaks off, packs its answer or isn't there", async () => {
  answer = () => undefined;
  expect(await read({ ms: 100 })).toEqual({ kind: "unknown" });
  answer = (_req, res) => void res.write("User-agent: *\n");
  expect(await read({ ms: 100 })).toEqual({ kind: "unknown" });
  answer = (_req, res) => {
    res.writeHead(200, { "Content-Length": 500 }).write("User-agent: *\n");
    setTimeout(() => res.destroy(), 20);
  };
  expect(await read()).toEqual({ kind: "unknown" });
  answer = (_req, res) => res.writeHead(200, { "Content-Encoding": "gzip" }).end("x");
  expect(await read()).toEqual({ kind: "unknown" });
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  expect(await read()).toEqual({ kind: "unknown" });
});

it("a name that is never looked up doesn't outlast the limit", async () => {
  const stuck = createRobotsReader(createVet(() => new Promise(() => undefined)), { ...ROBOTS_LIMITS, ms: 50 });
  expect(await stuck("https://slow.example")).toEqual({ kind: "unknown" });
});
