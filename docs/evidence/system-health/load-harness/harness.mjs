// Load harness for the System health sampler: drives a built kernel's HealthSampler against the real machine and the
// real active Loomwright machine-health.sh, polling like the shipped app did (page every 5 s without waiting, Dock every
// 15 s, machine watch every 10 s), and records each read's latency and how many machine-health.sh this process runs.
// Usage: node harness.mjs <build-dir> <old|new> <seconds> <out.jsonl>
import { execFileSync } from "node:child_process";
import { writeFileSync, appendFileSync } from "node:fs";
const [build, kind, secs, out] = process.argv.slice(2);
const { HealthSampler, summaryOf } = await import(`${build}/health/index.js`);
const LW = process.env.LW_INSTALL;
const ctx = (withoutProcesses) => ({ checkouts: [], sessions: [], loomwright: { status: "ok", install_path: LW, version: "18.16.1" }, withoutProcesses });
const sampler = new HealthSampler(4_000);
const read = kind === "old" ? (w) => sampler.read(ctx(w), Date.now()) : async (w) => { const s = await sampler.snapshot(ctx(w)); return Object.assign({}, s.reading, { _fresh: s.freshness }); };
writeFileSync(out, "");
const log = (o) => appendFileSync(out, JSON.stringify({ t: Date.now(), ...o }) + "\n");
const t0 = Date.now();
const end = t0 + Number(secs) * 1000;
const ask = (who, w) => {
  const s = Date.now();
  read(w).then((r) => log({ ev: "read", who, ms: Date.now() - s, source: r.source, fallback: r.fallback_reason, load1: r.load?.one ?? null, fresh: r._fresh ?? null }), (e) => log({ ev: "read", who, ms: Date.now() - s, error: String(e) }));
};
const timers = [setInterval(() => ask("page", false), 5_000), setInterval(() => ask("dock", true), 15_000), setInterval(() => ask("watch", false), 10_000)];
ask("page", false); ask("dock", true);
const me = process.pid;
const probe = setInterval(() => {
  let ps = "";
  try { ps = execFileSync("/bin/ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" }); } catch { return; }
  const rows = ps.split("\n").map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean).map((m) => ({ pid: +m[1], ppid: +m[2], cmd: m[3] }));
  const mh = rows.filter((r) => r.cmd.includes("machine-health.sh --json"));
  const mine = mh.filter((r) => r.ppid === me).length;
  const load = Number(execFileSync("/usr/sbin/sysctl", ["-n", "vm.loadavg"], { encoding: "utf8" }).trim().split(/\s+/)[1]);
  log({ ev: "probe", mine_scripts: mine, mh_all: mh.length, load1: load });
}, 1_000);
setTimeout(() => { timers.forEach(clearInterval); clearInterval(probe); setTimeout(() => process.exit(0), 35_000).unref(); }, end - t0);
