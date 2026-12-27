// Proves, with real processes, that a vitest run of the package in the current folder (`app` or `kernel`) ends itself:
//   cd app && node ../scripts/vitest-self-stop/prove.mjs
// Each case runs a fixture that no normal suite picks up, and ends by checking that none of its processes is left.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const FIXTURES = relative(process.cwd(), fileURLToPath(new URL("./fixtures", import.meta.url)));
const WAIT_MS = 60_000;
/** How often a run may miss what it is there to show: about 10 s each. On GitHub it failed the job four times in three days. */
const LATE_TRIES = 6;
const scratch = mkdtempSync(join(tmpdir(), "self-stop-"));
const seen = new Set();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const table = () =>
  execFileSync("ps", ["-axo", "pid=,ppid=,stat=,command="], { encoding: "utf8" })
    .split("\n")
    .map((row) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(row))
    .filter((row) => row !== null && !row[3].startsWith("Z"))
    .map(([, pid, ppid, , command]) => ({ pid: Number(pid), ppid: Number(ppid), command }));

/** Everything under `root`, itself included, remembered so the end of the case can look for it. */
function family(root) {
  const rows = table();
  const found = rows.filter((row) => row.pid === root);
  for (const parent of found) found.push(...rows.filter((row) => row.ppid === parent.pid));
  for (const row of found) seen.add(row.pid);
  return found;
}
const left = () => table().filter((row) => seen.has(row.pid));

async function until(what, check) {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`gave up waiting for ${what}`);
    await sleep(200);
  }
}

function start(command, args, env = {}) {
  const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"], detached: true });
  const run = { pid: child.pid, output: "", code: undefined };
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => (run.output += data));
  child.on("exit", (code, signal) => (run.code = signal ?? code));
  return run;
}
const vitest = (fixture) => ["vitest", "run", fixture, "--globals", "--dir", FIXTURES];
const isWorker = (row) => /vitest\/dist\/workers\//.test(row.command);
const isMain = (row) => /\.bin\/vitest|vitest\.mjs/.test(row.command) && !isWorker(row) && !/np[mx]|sh -c/.test(row.command);

/** Wait until the fixture's worker is looping, then return the run's processes. */
async function looping(run) {
  await until("the worker to start", () => family(run.pid).some(isWorker));
  await sleep(2_000);
  return family(run.pid);
}

const cases = {
  "npx is killed": async () => {
    const run = start("npx", vitest("looping"));
    await looping(run);
    process.kill(run.pid, "SIGKILL");
  },
  "vitest itself is killed": async () => {
    const run = start("npx", vitest("looping"));
    const main = (await looping(run)).find(isMain);
    if (main === undefined) throw new Error("no vitest main process found");
    process.kill(main.pid, "SIGKILL");
  },
  "a worker is stuck": async () => {
    const run = start("npx", vitest("looping"), { STUDIO_TEST_STALL_MS: "5000" });
    await looping(run);
    await until("the run to end", () => run.code !== undefined);
    if (run.code !== 1) throw new Error(`exit code ${run.code}, expected 1`);
    const line = run.output.split("\n").find((text) => text.includes("looping.test.ts is stuck"));
    if (line === undefined) throw new Error(`the stuck file is not named:\n${run.output}`);
    console.log(`     ${line}`);
  },
  "a passed file's last reports come late": async () => {
    const reporters = ["--reporter=default", `--reporter=${join(FIXTURES, "late-reports.mjs")}`];
    // Whether a report comes late is up to how the machine schedules two processes, so a run without one proves nothing
    // and is done again. A run that fails is a failure at once, late report or not.
    for (let tries = 1; ; tries += 1) {
      const run = start("npx", [...vitest("hooks"), "steady", ...reporters], { STUDIO_TEST_STALL_MS: "5000" });
      await until("the worker to start", () => family(run.pid).some(isWorker));
      await until("the run to end", () => run.code !== undefined);
      if (run.code !== 0) throw new Error(`exit code ${run.code}, expected 0:\n${run.output}`);
      if (run.output.includes("a hook's report came after its file had ended")) return;
      if (tries === LATE_TRIES) throw new Error(`no report came late in ${LATE_TRIES} runs, so this proves nothing:\n${run.output}`);
      console.log(`     no report came late in run ${tries}: once more`);
    }
  },
  "a background run outlives its shell": async () => {
    const log = join(scratch, "background.log");
    const run = start("sh", ["-c", `nohup npx ${vitest("slow").join(" ")} >'${log}' 2>&1 & sleep 3`]);
    await until("the worker to start", () => family(run.pid).some(isWorker) || run.code !== undefined);
    await until("the shell to exit", () => run.code !== undefined);
    await until("the run to pass", () => /Tests\s+1 passed/.test(readFileSync(log, "utf8").replace(/\x1b\[[0-9;]*m/g, "")));
  },
};

let failed = false;
for (const [name, prove] of Object.entries(cases)) {
  seen.clear();
  const from = Date.now();
  try {
    await prove();
    if (seen.size === 0) throw new Error("no process was seen");
    await until("every process to end", () => left().length === 0);
    console.log(`ok   ${name}: ${seen.size} processes seen, none left (${((Date.now() - from) / 1_000).toFixed(1)} s)`);
  } catch (error) {
    failed = true;
    console.log(`FAIL ${name}: ${error.message}`);
    for (const row of left()) {
      console.log(`     left: ${row.pid} ${row.command.slice(0, 120)}`);
      try {
        process.kill(row.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
  }
}
rmSync(scratch, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
