// Every call the kernel's API knows, made without its token by a session in its box. The box has the network, so a
// session can reach the port: what may answer is only what the owner's browser needs while GitHub's App is set up.
//   node no-token.mjs <port>            as the kernel: starts itself in a box
//   node no-token.mjs <port> inside     there
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";

const from = "/opt/studio/kernel/dist";
const [port, inside] = process.argv.slice(2);

if (inside === undefined) {
  const { linuxFence } = await import(`${from}/fence/linux.js`);
  const { asWork, sharedTmp } = await import(`${from}/sessions/work-user.js`);
  const data = "/home/studio/.loomwright-studio";
  const cwd = mkdtempSync("/home/studio-work/no-token-");
  mkdirSync(sharedTmp(data), { recursive: true });
  const tmpDir = mkdtempSync(join(sharedTmp(data), "no-token-"));
  const c = linuxFence().wrap({ command: process.execPath, args: ["/opt/no-token.mjs", port, "inside"] }, { tag: "t", cwd, homeDir: "/home/studio-work", dataDir: data, tmpDir, apiPort: Number(port), readOnly: [], readWrite: [] });
  const w = asWork(c.command, c.args, false);
  const { status } = spawnSync(w.command, w.args, { cwd, stdio: "inherit", timeout: 100_000 });
  for (const d of [cwd, tmpDir]) rmSync(d, { recursive: true, force: true });
  process.exit(status ?? 1);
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

let failed = 0;
const say = (good, what) => {
  if (!good) failed++;
  if (!good) console.log(`NOT OK: ${what}`);
};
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
