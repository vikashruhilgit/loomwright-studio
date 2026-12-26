// Kills what a vitest run leaves behind. Started by `plugin.mts`, which writes `+pid` and `-pid` lines to stdin as
// vitest's child processes come and go. When vitest ends, in any way, stdin closes: a worker still alive after a short
// grace (an idle one exits by itself) is killed with everything under it, and this process ends.
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline";

const GRACE_MS = 1_000;
const children = new Set();

for await (const line of createInterface({ input: process.stdin })) {
  const pid = Number(line.slice(1));
  if (line.startsWith("+")) children.add(pid);
  else children.delete(pid);
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

if ([...children].some(alive)) await new Promise((resolve) => setTimeout(resolve, GRACE_MS));
const left = [...children].filter(alive);
if (left.length > 0) {
  let table = [];
  try {
    table = execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((row) => row.trim().split(/\s+/).map(Number));
  } catch {
    // No `ps`: the workers themselves still go.
  }
  // `left` grows while it is walked, so grandchildren are found too.
  for (const pid of left) for (const [child, parent] of table) if (parent === pid) left.push(child);
  for (const pid of left) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}
