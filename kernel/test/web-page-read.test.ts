// D324: the page reader with real sockets on this machine. Made-up names (`*.test`) lead to the test's own server; no real
// site is asked.
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createVet } from "../src/web/addresses.js";
import { PAGE_LIMITS, PAGE_PROBLEMS, PAGE_USER_AGENT, createPageReader } from "../src/web/page-read.js";
import { createRobotsReader } from "../src/web/robots-read.js";
import { createSiteRules } from "../src/web/site-rules.js";

let server: Server;
let port = 0;
let seen: IncomingMessage[] = [];
let robots = "";
let answer: (req: IncomingMessage, res: ServerResponse) => void;
const LONG = "Long enough to be a page. ".repeat(40);

/** `home.example` is a public name that leads to a home router. */
const vet = createVet(async (host) => [{ address: host === "home.example" ? "192.168.1.1" : "8.8.8.8", family: 4 }], (host) => (host.endsWith(".test") ? port : undefined));
const read = (address: string, limits = {}) => createPageReader({ vet, rules: createSiteRules(createRobotsReader(vet)), limits: { ...PAGE_LIMITS, ...limits } })(address);
const pages = (): string[] => seen.filter((r) => r.url !== "/robots.txt").map((r) => `${r.headers.host}${r.url}`);
const html = (body: string, status = 200, headers: Record<string, string> = {}) => {
  answer = (_req, res) => void res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", ...headers }).end(body);
};

beforeEach(async () => {
  seen = [];
  robots = "";
  server = createServer((req, res) => {
    seen.push(req);
    if (req.url === "/robots.txt") res.writeHead(200, { "Content-Type": "text/plain" }).end(robots);
    else answer(req, res);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
});
afterEach(() => {
  server.closeAllConnections();
  server.close();
});

it("reads the page as its lines, says who it is, and carries nothing else", async () => {
  html(`<h1>Dates</h1><p>${LONG}</p>`, 200, { "Set-Cookie": "id=1" });
  expect(await read("http://a.test/x?q=1#part")).toMatchObject({ ok: true, marks: { place: "a.test/x", password: false, robots: false, closed: false }, lines: ["Dates", LONG.trim()] });
  await read("http://a.test/x?q=1");
  expect(pages()).toEqual(["a.test/x?q=1", "a.test/x?q=1"]);
  const last = seen.at(-1) as IncomingMessage;
  expect(last.method).toBe("GET");
  expect(Object.keys(last.headers).sort()).toEqual(["accept", "accept-encoding", "connection", "host", "user-agent"]);
  expect(last.headers["user-agent"]).toBe(PAGE_USER_AGENT);
});

it.each([
  ["ftp://a.test/", "not-web"],
  ["http://127.0.0.1/", "private-address"],
  ["http://home.example/", "rules-unread"],
  ["http://me:secret@a.test/", "site-password"],
])("%s isn't asked: %s", async (address, problem) => {
  html(LONG);
  expect(await read(address)).toMatchObject({ ok: false, problem });
  expect(seen).toEqual([]);
});

it("a site on the closed list, and a page the site's own rules close, stay unopened", async () => {
  html(LONG);
  robots = "User-agent: *\nDisallow: /private";
  expect(await read("https://www.linkedin.com/feed/")).toMatchObject({ problem: "site-refused", says: expect.stringContaining("AI agents") });
  expect(await read("http://a.test/private/x")).toMatchObject({ problem: "site-refused" });
  expect(pages()).toEqual([]);
});

it("a check for robots in place of the site's rules isn't read as no rules", async () => {
  html(LONG);
  robots = "<html><title>Just a moment...</title><p>Checking your browser</p></html>";
  expect(await read("http://a.test/x")).toMatchObject({ ok: false, problem: "rules-unread" });
  expect(pages()).toEqual([]);
});

it("follows a move, and asks every rule again for the new address", async () => {
  answer = (req, res) => void (req.url === "/start" ? res.writeHead(302, { Location: "http://b.test/end#x" }).end() : res.writeHead(200, { "Content-Type": "text/plain" }).end(LONG));
  expect(await read("http://a.test/start")).toMatchObject({ ok: true });
  expect(seen.map((r) => `${r.headers.host}${r.url}`)).toEqual(["a.test/robots.txt", "a.test/start", "b.test/robots.txt", "b.test/end"]);
});

it.each([
  ["http://127.0.0.1:1/", "private-address"],
  ["http://home.example/", "rules-unread"],
  ["https://www.linkedin.com/", "site-refused"],
  ["file:///etc/hosts", "not-web"],
  ["/login?next=/start", "needs-sign-in"],
  ["/auth/realms/x/protocol/openid-connect/auth", "needs-sign-in"],
  ["/ServiceLogin", "needs-sign-in"],
  ["/adfs/ls/", "needs-sign-in"],
  ["/session/new", "needs-sign-in"],
  ["/account/logon", "needs-sign-in"],
  ["/start", "moves-in-circles"],
])("a move to %s ends there: %s", async (to, problem) => {
  html("", 302, { Location: to });
  expect(await read("http://a.test/start")).toMatchObject({ ok: false, problem });
  expect(new Set(pages())).toEqual(new Set(["a.test/start"]));
});

it.each([
  ['<form><input name="p" type="password"></form>', "needs-sign-in"],
  ["<title>x</title><p>Just a moment...</p>", "bot-check"],
])("a page with little beside %s is marked so, for the look to judge", async (body, alone) => {
  html(body);
  expect(await read("http://a.test/x")).toMatchObject({ ok: true, marks: { alone } });
  html(`${body}<p>${LONG}</p>`);
  expect((await read("http://a.test/x") as { marks: object }).marks).not.toHaveProperty("alone");
});

it("says where a page came from in the end and what stands on it", async () => {
  answer = (req, res) => {
    if (req.url === "/start") res.writeHead(302, { Location: "http://b.test/end?s=1" }).end();
    else res.writeHead(200, { "Content-Type": "text/html" }).end(`<html><p>${LONG}</p><p>Verify you are human</p><input type="password"></html>\n`);
  };
  expect(await read("http://a.test/start")).toMatchObject({ ok: true, marks: { place: "b.test/end", password: true, robots: true, closed: true } });
});

it("a private address behind a name is refused by the reader itself too, not by the rules alone", async () => {
  html(LONG);
  const open = createPageReader({ vet, rules: async () => ({ allowed: true, verdict: "allowed" }) as never });
  expect(await open("http://home.example/")).toEqual({ ok: false, problem: "private-address" });
});

it.each([
  [401, "", {}, "needs-sign-in"],
  [404, "", {}, "gone"],
  [403, "No.", {}, "refused"],
  [403, "Please verify you are human", {}, "bot-check"],
  [503, "", { "cf-mitigated": "challenge" }, "bot-check"],
  [500, "", {}, "site-trouble"],
  [200, "x", { "Content-Type": "application/pdf" }, "not-a-page"],
  [200, "x", { "Content-Encoding": "gzip" }, "not-a-page"],
] as const)("%s %s: %s", async (status, body, headers, problem) => {
  html(body, status, headers);
  expect(await read("http://a.test/")).toEqual({ ok: false, problem });
});

it("a long page that also has a sign-in box or a form's check is a page", async () => {
  html(`<p>${LONG}</p><input type="password"><p>This form is protected by a captcha</p>`);
  expect(await read("http://a.test/")).toMatchObject({ ok: true });
});

it("keeps to the wait a site asks for, at most a day", async () => {
  html("", 429, { "Retry-After": "7200" });
  expect(await read("http://a.test/")).toEqual({ ok: false, problem: "asked-to-wait", waitMs: 7_200_000 });
  html("", 429, { "Retry-After": "99999999" });
  expect(await read("http://a.test/")).toMatchObject({ waitMs: 86_400_000 });
});

it("too big, too slow and cut off are said, never a part of the page", async () => {
  html(LONG);
  expect(await read("http://a.test/", { bytes: 100 })).toEqual({ ok: false, problem: "too-big" });
  answer = () => undefined;
  expect(await read("http://a.test/", { ms: 200 })).toEqual({ ok: false, problem: "no-answer" });
  answer = (_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html", "Content-Length": "9999" });
    res.write(LONG);
    setTimeout(() => res.destroy(), 20);
  };
  expect(await read("http://a.test/")).toEqual({ ok: false, problem: "no-answer" });
});

it("every problem has a plain sentence", () => {
  for (const { says } of Object.values(PAGE_PROBLEMS)) expect(says).toMatch(/^[A-Z].*\.$/);
});
