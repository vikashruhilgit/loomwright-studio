// `node --import daemon-preload.mjs <outDir>/daemon.js …`, for tests that run the built daemon as its own process.
// First the Keychain program is refused here, so no test process can reach the owner's. Then, by `TEST_HOST`:
//   mac       the Mac's host is in use on any system, so the daemon gets past the host check on Linux too
//   own       the daemon gets its host itself, as shipped
//   none:<p>  the daemon believes it runs on platform <p>, and picks its host itself
// Plain JS: it runs without vitest (tsconfig has no allowJs). Nothing in kernel/src/ knows about it.
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

for (const name of ["execFileSync", "execFile", "spawn", "spawnSync"]) {
  const real = childProcess[name];
  childProcess[name] = (file, ...rest) => {
    if (String(file).endsWith("/security")) throw new Error("the Keychain is refused in a test's daemon");
    return real(file, ...rest);
  };
}
syncBuiltinESMExports();

const mode = process.env.TEST_HOST ?? "";
if (mode === "mac") {
  const { macHost, useHost } = await import(pathToFileURL(join(dirname(process.argv[1]), "host", "index.js")).href);
  useHost(macHost());
} else if (mode.startsWith("none:")) {
  Object.defineProperty(process, "platform", { value: mode.slice("none:".length) });
} else if (mode !== "own") throw new Error("daemon-preload.mjs needs TEST_HOST");
