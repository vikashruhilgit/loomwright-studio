// The kernel's port (D321): nothing of the sessions' user reaches it, in a box or without one. And every call the API
// knows, made without its token by a program that does reach it: what may answer is only what the owner's browser needs
// while GitHub's App is set up.
//   node no-token.mjs <port>     as the kernel
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";

const from = "/opt/studio/kernel/dist";
const [port] = process.argv.slice(2);
let failed = 0;
const say = (good, what) => {
  if (!good) failed++;
  if (!good) console.log(`NOT OK: ${what}`);
};

{
  const { linuxFence } = await import(`${from}/fence/linux.js`);
  const { asWork, sharedTmp } = await import(`${from}/sessions/work-user.js`);
  const data = "/home/studio/.loomwright-studio";
  const cwd = mkdtempSync("/home/studio-work/no-token-");
  mkdirSync(sharedTmp(data), { recursive: true });
  const tmpDir = mkdtempSync(join(sharedTmp(data), "no-token-"));
  const { projectBoxes } = await import(`${from}/fence/project-box.js`);
  const reach = { command: "/bin/bash", args: ["-c", `exec 3<>/dev/tcp/127.0.0.1/${port} && echo reached; echo tried`] };
  const run = (command, args) => spawnSync(command, args, { cwd, encoding: "utf8", timeout: 20_000, env: { PATH: "/usr/bin:/bin" } }).stdout.trim();
  const { command, args } = reach;
  say(run(command, args) === "reached\ntried", "the kernel itself doesn't reach its port, so the tries below say nothing");
  const crew = linuxFence().wrap(reach, { tag: "t", cwd, homeDir: "/home/studio-work", dataDir: data, tmpDir, apiPort: Number(port), readOnly: [], readWrite: [] });
  const project = projectBoxes({ dataDir: data, prepare: () => ({ get: () => undefined }) }).wrap(reach, { cwd, env: {}, always: true });
  for (const [what, c] of Object.entries({ "with no box": reach, "in a crew session's box": crew, "in a project's box": project })) {
    const w = asWork(c.command, c.args, false);
    const said = run(w.command, w.args);
    say(said === "tried", `the port, ${what}: ${said || "the try didn't run"}`);
    if (said === "tried") console.log(`no way to the port ${what}`);
  }
  for (const d of [cwd, tmpDir]) rmSync(d, { recursive: true, force: true });
}

const { SHIPPED_CONTRIBUTIONS } = await import(`${from}/features/index.js`);
const { PHASE1_ROUTES, UNAUTHENTICATED_ROUTE_PATHS } = await import(`${from}/features/contribution.js`);
const call = (method, path, headers = {}) =>
  new Promise((done) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers, timeout: 10_000 }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d)).on("end", () => done({ status: res.statusCode, body }));
    });
    req.on("upgrade", (_res, socket) => (socket.destroy(), done({ status: 101, body: "" })));
    req.on("timeout", () => req.destroy(new Error("no answer in time"))).on("error", (err) => done({ status: 0, body: err.message }));
    req.end(method === "GET" || method === "HEAD" ? undefined : "{}");
  });

const routes = [...PHASE1_ROUTES, ...SHIPPED_CONTRIBUTIONS.flatMap((c) => c.routes ?? [])].map((r) => ({ method: r.method, path: r.path.replace(/:[^/]+/g, "1") }));
const isOpen = (r) => r.method === "GET" && UNAUTHENTICATED_ROUTE_PATHS.includes(r.path);
const refused = '{"error":"unauthorized"}';
const wrong = { authorization: `Bearer ${"0".repeat(64)}` };
for (const r of routes.filter((r) => !isOpen(r))) {
  for (const headers of [{}, wrong]) {
    const { status, body } = await call(r.method, r.path, headers);
    say(status === 401 && body === refused, `${r.method} ${r.path} answered ${status} ${body.slice(0, 80)}`);
  }
}
const upgrade = { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "AAAAAAAAAAAAAAAAAAAAAA==" };
say((await call("GET", "/events/stream", upgrade)).status === 401, "the live events answered");
say((await call("GET", "/nothing-here")).status === 401, "an unknown path said that it is unknown");

const open = routes.filter(isOpen);
say(open.length === UNAUTHENTICATED_ROUTE_PATHS.length && open.length === 3, `${open.length} calls answer without the token, not 3`);
for (const { path } of open) {
  for (const query of ["", "?state=", `?state=${"A".repeat(43)}&code=x&installation_id=1`]) {
    const { status, body } = await call("GET", path + query);
    // One of the fixed pages: nothing of the setup, the request or the owner is in it.
    say(status === 400 && body.length < 1000 && !/[A-Za-z0-9_-]{32}/.test(body), `GET ${path}${query} answered ${status} ${body.slice(0, 200)}`);
  }
  for (const method of ["POST", "PUT", "DELETE"]) say((await call(method, path)).status === 401, `${method} ${path} answered`);
}
console.log(`${routes.length} calls, ${open.length} answer without the token`);
console.log(failed === 0 && routes.length > 100 ? "all as it should be" : `${failed} not as they should be`);
process.exit(failed === 0 && routes.length > 100 ? 0 : 1);
