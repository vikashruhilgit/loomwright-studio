// Runs the first start's test (`e2e/windows-first-start.spec.ts`) on a Windows CI machine, from outside of it. Whole jobs
// have stood still there, with no log left and no limit of the test's or of GitHub's obeyed.
//
//   node app/scripts/windows-proof/first-start.mjs machine <file> writes which machine this is, before anything uses WSL
//   node app/scripts/windows-proof/first-start.mjs begin          starts the test, and what watches it, and ends
//   node app/scripts/windows-proof/first-start.mjs until <text>   waits until the test has said it, and prints what it says
//   node app/scripts/windows-proof/first-start.mjs end            waits for the end and has the test's own result
//   node app/scripts/windows-proof/first-start.mjs try            tries the limit itself, on a program that never ends
//
// Each wait is a step of the workflow, and GitHub keeps which step a job was in also when the machine is gone. Past its
// limit the test is ended with everything it started. What ran by then, and the logs, are in the folder `KEPT`.
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, totalmem, version } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { TooLong, endAll, finish, start, step } from "../../../windows/linux/proof.mjs";
import { LOG } from "./studio.mjs";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const KEPT = process.env.FIRST_START_KEPT ?? join(APP, "test-results-first-start");
const SAID = join(KEPT, "test.txt");
const RESULT = join(KEPT, "result.txt");
/** How much of what the test said the steps before have printed. */
const SHOWN = join(KEPT, "shown.txt");
/** More than the test's own 12 minutes. */
const LIMIT_S = 750;
/** Looking and ending have limits of their own, which come after. */
const ALL_S = LIMIT_S + 180;

const { PSModulePath: _newer, ...env } = process.env;
const TEST = [process.execPath, "node_modules/@playwright/test/cli.js", "test", "e2e/windows-first-start.spec.ts", "--workers=1"];
const read = (path) => (existsSync(path) ? readFileSync(path, "utf8") : "");

/** One look at the machine. Whatever doesn't answer is given up on, and that is said too. */
async function keep(name, seconds, command, ...args) {
  let said;
  try {
    said = await step(name, seconds, () => finish(command, args));
  } catch (err) {
    said = `no answer: ${err.message}`;
  }
  writeFileSync(join(KEPT, name), `${said}\n`);
}
const powershell = (script) => ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script];

async function evidence() {
  // Elsewhere only the limit is tried, and the log there would be the owner's own.
  if (process.platform !== "win32") return keep("programs.txt", 10, "ps", "-axo", "pid,ppid,lstart,command");
  if (existsSync(LOG)) copyFileSync(LOG, join(KEPT, "kernel-and-keeper.txt"));
  await keep("programs.txt", 40, ...powershell("Get-CimInstance Win32_Process | Sort-Object CreationDate | ForEach-Object { \"$($_.CreationDate.ToString('HH:mm:ss')) $($_.ProcessId) by $($_.ParentProcessId) $($_.Name) $($_.CommandLine)\" }"));
  await keep("wsl.txt", 20, "wsl.exe", "-l", "-v");
  await keep("windows.txt", 40, ...powershell("Get-WinEvent -LogName System,Application -MaxEvents 80 -ErrorAction SilentlyContinue | ForEach-Object { \"$($_.TimeCreated.ToString('HH:mm:ss')) $($_.ProviderName) $($_.Id) $($_.Message -replace '\\s+',' ')\" }; exit 0"));
}

/** Runs `command` to its end or to the limit, whichever comes first, and writes how it ended. */
async function watch(seconds, command) {
  const out = openSync(SAID, "a");
  let result;
  try {
    result = await step("the test", seconds, () => {
      const child = start(command[0], command.slice(1), ["ignore", out, out]);
      return new Promise((done, fail) => {
        child.once("error", fail);
        child.once("exit", (code, signal) => done(code ?? signal));
      });
    });
  } catch (err) {
    result = err instanceof TooLong ? "too long" : `not started (${err.message})`;
  }
  if (result !== 0) await evidence();
  endAll();
  // Said last: from here on nothing of it runs.
  writeFileSync(RESULT, `${result}`);
  // Programs that WSL or Windows won't end don't keep this one.
  process.exit(0);
}

/**
 * GitHub says that machines of one hardware family stop as a whole once WSL2 runs on them, and then nothing they still
 * hold can be read. So this is kept before, of good runs too, to compare. It starts no program.
 */
function machine(file) {
  const { PROCESSOR_IDENTIFIER, ImageOS, ImageVersion, RUNNER_NAME } = process.env;
  const said = [
    `processor: ${cpus()[0]?.model.trim() ?? "not known"} (${PROCESSOR_IDENTIFIER ?? "not known"}), ${cpus().length} threads`,
    `memory: ${Math.round(totalmem() / 1024 ** 3)} GB`,
    `system: ${version()}, image ${ImageOS ?? "not known"} ${ImageVersion ?? ""}`.trim(),
    `machine: ${RUNNER_NAME ?? "not known"}, ${new Date().toISOString()}`,
  ].join("\n");
  writeFileSync(file, `${said}\n`);
  console.log(said);
}

/** Prints what the test said since the step before. */
function show() {
  const said = read(SAID);
  process.stdout.write(said.slice(Number(read(SHOWN) || 0)));
  writeFileSync(SHOWN, `${said.length}`);
  return said;
}

async function until(there) {
  for (const late = Date.now() + ALL_S * 1000; ; await sleep(500)) {
    // Read before the output, so nothing said just before the end is missed.
    const ended = read(RESULT) || undefined;
    const said = show();
    if (there(said, ended)) return;
    if (ended !== undefined) throw new Error(`the test ended (${ended}) before that`);
    if (Date.now() > late) throw new Error("neither the test nor what watches it answers");
  }
}

function begin(seconds, command) {
  rmSync(KEPT, { recursive: true, force: true });
  mkdirSync(KEPT, { recursive: true });
  const log = openSync(join(KEPT, "watch.txt"), "a");
  spawn(process.execPath, [fileURLToPath(import.meta.url), "watch", `${seconds}`, ...command], { cwd: APP, detached: true, stdio: ["ignore", log, log], windowsHide: true, env }).unref();
}

/** A program that never ends and has started another: past the limit both have to be gone, and what ran has to be known. */
async function tryLimit() {
  const never = "setTimeout(() => {}, 600000)";
  begin(5, [process.execPath, "-e", `const c = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(never)}], { stdio: "inherit" }); console.log("pids " + process.pid + " " + c.pid); ${never}`]);
  await until((_said, ended) => ended === "too long");
  const pids = /pids (\d+) (\d+)/.exec(read(SAID)).slice(1);
  const runs = (pid) => {
    try {
      process.kill(Number(pid), 0);
      return true;
    } catch {
      return false;
    }
  };
  await sleep(1000);
  // On a Mac or Linux only the first is ended: the whole of it is for Windows.
  const left = pids.filter(runs);
  if (left.length > (process.platform === "win32" ? 0 : 1)) throw new Error(`still running after the limit: ${left}`);
  if (!pids.every((pid) => read(join(KEPT, "programs.txt")).includes(pid))) throw new Error("what ran wasn't kept");
  console.log("\nok: past the limit it was ended with what it had started, and what ran was kept");
  if (process.platform !== "win32") for (const pid of left) process.kill(Number(pid));
}

const [what, ...rest] = process.argv.slice(2);
try {
  if (what === "machine") machine(rest[0]);
  else if (what === "begin") begin(LIMIT_S, TEST);
  else if (what === "watch") await watch(Number(rest[0]), rest.slice(1));
  else if (what === "until") await until((said) => said.includes(rest[0]));
  else if (what === "end") await until((_said, ended) => ended === "0");
  else if (what === "try") await tryLimit();
  else throw new Error(`unknown: ${what}`);
} catch (err) {
  console.error(`\nFAILED: ${err.message}`);
  process.exit(1);
}
