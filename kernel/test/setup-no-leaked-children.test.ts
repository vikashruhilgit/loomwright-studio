// The leaked-child guard (`setup-no-leaked-children.ts`): it sees a child spawned through the kernel's own
// `import { spawn } from "node:child_process"` binding, including a detached script's grandchild, and kills it.
import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { takeLeakedChildren } from "./setup-no-leaked-children.js";

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("the leaked-child guard", () => {
  it("names and kills a child still running after the test, and a detached script's leftover grandchild", async () => {
    const plain = spawn("/bin/sleep", ["30"], { stdio: "ignore" });
    // The S1 shape: a detached script that exits at once, leaving its own `sleep` in its process group.
    const script = spawn("/bin/sh", ["-c", "/bin/sleep 30 & exit 0"], { detached: true, stdio: "ignore" });
    await new Promise((resolve) => script.once("exit", resolve));
    const pid = script.pid as number;
    expect(groupAlive(pid)).toBe(true);
    const leaked = await takeLeakedChildren(100);
    expect(leaked).toEqual([`/bin/sleep 30 (pid ${plain.pid})`, `/bin/sh -c /bin/sleep 30 & exit 0 (pid ${pid}, its process group)`]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(groupAlive(pid)).toBe(false);
    expect(plain.signalCode ?? (await new Promise((resolve) => plain.once("exit", (_c, s) => resolve(s))))).toBe("SIGKILL");
  });

  it("passes a child that exits within the grace", async () => {
    spawn("/bin/sleep", ["0.2"], { stdio: "ignore" });
    expect(await takeLeakedChildren(2_000)).toEqual([]);
  });
});
