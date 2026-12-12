// Builds the kernel with tsc. Plain Node, no dependency, no shell.
//
//   node scripts/build.mjs [--out-dir <dir>]
//
// STUDIO_DISTRIBUTION=1 selects tsconfig.distribution.json, which leaves the
// subscription-token provider out of the output (D29); otherwise the personal
// build (tsconfig.build.json). The out dir (default: dist) is removed first, so
// a stale personal-build file can never survive into a distribution build.
// A relative --out-dir resolves against kernel/, whatever the cwd. What may be
// removed is decided by scripts/out-dir-guard.mjs.
//
// STUDIO_SLACK_CLIENT_ID, when set, is the client ID of the Slack app this
// build connects through (D76). It is written to <out dir>/build-config.json,
// never into the repository; a value that is not digits.digits stops the build.
// Unset, the build carries no Slack app and a Slack connect is refused.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUILD_MARKER, resolveBuildOutDir } from "./out-dir-guard.mjs";

const kernelDir = fileURLToPath(new URL("..", import.meta.url));

function parseOutDirArg(argv) {
  let outDir = "dist";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out-dir") {
      const value = argv[i + 1];
      if (value === undefined || value === "") throw new Error("--out-dir needs a value");
      outDir = value;
      i++;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return outDir;
}

const outDir = resolveBuildOutDir(kernelDir, parseOutDirArg(process.argv.slice(2)));

const distribution = process.env.STUDIO_DISTRIBUTION === "1";
const project = join(kernelDir, distribution ? "tsconfig.distribution.json" : "tsconfig.build.json");
const tscBin = join(dirname(createRequire(import.meta.url).resolve("typescript/package.json")), "bin", "tsc");

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
// Before tsc, so a failed build still leaves a dir the next build may wipe.
writeFileSync(join(outDir, BUILD_MARKER), "Output of loomwright-studio kernel/scripts/build.mjs; safe to delete.\n");
execFileSync(process.execPath, [tscBin, "-p", project, "--outDir", outDir], { stdio: "inherit" });
const slackClientId = (process.env.STUDIO_SLACK_CLIENT_ID ?? "").trim();
if (slackClientId !== "") {
  if (!/^[0-9]{1,20}\.[0-9]{1,20}$/.test(slackClientId)) throw new Error("STUDIO_SLACK_CLIENT_ID is not a Slack client ID (digits.digits)");
  writeFileSync(join(outDir, "build-config.json"), `${JSON.stringify({ slack_client_id: slackClientId })}\n`);
}
console.log(`built ${distribution ? "distribution" : "personal"} kernel into ${outDir}${slackClientId === "" ? "" : ", with a Slack app"}`);
