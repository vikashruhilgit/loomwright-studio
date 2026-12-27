// Runs inside Linux: the built kernel on a stand-in for the computer. Its access token is the first line on stdin and
// stays in memory. When stdin closes, the kernel stops. No model, no real secret.
import { homedir, tmpdir } from "node:os";
import { createInterface } from "node:readline";

const built = (path) => import(new URL(`../../../kernel/dist/${path}`, import.meta.url).href);
const { useHost } = await built("host/current.js");
const { startKernel } = await built("kernel.js");

const lines = createInterface({ input: process.stdin });
const closed = new Promise((resolve) => lines.once("close", resolve));
const token = await new Promise((resolve) => lines.once("line", resolve));
const secrets = new Map([["loomwright-studio-api", token.trim()]]);

// The kernel has no host for Linux of its own yet, and rightly refuses to start without one. This one keeps secrets in
// memory, starts no program, and says it knows nothing about power or the machine.
useHost({
  secrets: {
    read: (service) => secrets.get(service),
    add: (service, _account, value) => void secrets.set(service, value),
    delete: (service) => secrets.delete(service),
  },
  notices: {
    choice: () => ({ kind: "none", reason: "a stand-in for a check" }),
    post: async () => ({ status: "unsupported", detail: "a stand-in for a check", posted: false }),
  },
  awake: () => ({ start: () => undefined, stop: () => undefined, held: () => false }),
  power: { now: () => undefined, battery: async () => undefined, asleepSinceBoot: () => undefined, lastSleep: () => undefined },
  machine: {
    exec: async () => ({ ok: false, stdout: "", message: "a stand-in for a check" }),
    os: { platform: process.platform, loadavg: () => [0, 0, 0], cpus: () => 1, totalmem: () => 0, freemem: () => 0, homedir: homedir(), tmpdir: tmpdir() },
    readText: () => undefined,
    fileExists: () => false,
    now: () => new Date(),
    selfPid: process.pid,
  },
  computerName: () => "studio-check",
});

const kernel = await startKernel({ dataDir: process.argv[2], port: Number(process.argv[3]), authProviderId: "api-key" });
console.log("kernel ready");

await closed;
await kernel.stop();
console.log("kernel stopped");
process.exit(0);
