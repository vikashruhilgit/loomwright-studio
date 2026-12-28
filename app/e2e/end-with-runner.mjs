// Started by `electron-harness.ts`. It is told of every test app: "+<pid>" when one starts, "-<pid>" when it has ended. Its input
// closes when the test process is gone, for any reason, and then it ends the apps that are left.
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline";

const apps = new Set();
createInterface({ input: process.stdin })
  .on("line", (line) => {
    const pid = Number(line.slice(1));
    if (line.startsWith("+")) apps.add(pid);
    else apps.delete(pid);
  })
  .on("close", () => {
    for (const pid of apps) {
      // On Windows Playwright starts the app through a shell, so everything below that one goes too.
      if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(pid), "/t", "/f"], { windowsHide: true });
      else {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // It ended by itself.
        }
      }
    }
    process.exit();
  });
