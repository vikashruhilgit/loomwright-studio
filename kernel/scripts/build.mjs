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
//
// Unset, a personal build reads the owner's own build values file (D134), so a
// routine `npm run build` keeps the Slack app with no variable to remember:
// STUDIO_BUILD_CONFIG when set, else $XDG_CONFIG_HOME/loomwright-studio/build.json,
// else ~/.config/loomwright-studio/build.json. It is outside the repository and
// never committed: `{"slack_client_id": "<id>"}`. A file that is there but not
// that shape stops the build; no file means no value. A distribution build
// (STUDIO_DISTRIBUTION=1) never reads it: the owner's app names the owner's
// workspace and must not ride into a build made for someone else. With neither,
// the build carries no Slack app and a Slack connect is refused. The value is
// never printed: the build names only where it came from.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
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

const SLACK_CLIENT_ID = /^[0-9]{1,20}\.[0-9]{1,20}$/;

/** The owner's build values file (D134): STUDIO_BUILD_CONFIG, else under XDG_CONFIG_HOME, else ~/.config. */
function ownerBuildConfigPath(env) {
  const named = (env.STUDIO_BUILD_CONFIG ?? "").trim();
  if (named !== "") return named;
  const xdg = (env.XDG_CONFIG_HOME ?? "").trim();
  return join(xdg !== "" && isAbsolute(xdg) ? xdg : join(homedir(), ".config"), "loomwright-studio", "build.json");
}

/** `{id, from}` for the Slack app this build carries, or `{id: "", from: ""}` for none. Throws on a malformed value. */
function slackClientIdSource(env) {
  const fromEnv = (env.STUDIO_SLACK_CLIENT_ID ?? "").trim();
  if (fromEnv !== "") {
    if (!SLACK_CLIENT_ID.test(fromEnv)) throw new Error("STUDIO_SLACK_CLIENT_ID is not a Slack client ID (digits.digits)");
    return { id: fromEnv, from: "STUDIO_SLACK_CLIENT_ID" };
  }
  if (distribution) return { id: "", from: "" };
  const path = ownerBuildConfigPath(env);
  if (!existsSync(path)) return { id: "", from: "" };
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error(`${path} is not readable JSON; it should be {"slack_client_id": "<digits.digits>"}`);
  }
  const id = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed.slack_client_id : undefined;
  if (id === undefined) return { id: "", from: "" };
  if (typeof id !== "string" || !SLACK_CLIENT_ID.test(id.trim())) throw new Error(`${path}: slack_client_id is not a Slack client ID (digits.digits)`);
  return { id: id.trim(), from: path };
}

// Read before the out dir is removed, so a malformed value stops the build with the last one intact.
const slack = slackClientIdSource(process.env);

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
// Before tsc, so a failed build still leaves a dir the next build may wipe.
writeFileSync(join(outDir, BUILD_MARKER), "Output of loomwright-studio kernel/scripts/build.mjs; safe to delete.\n");
execFileSync(process.execPath, [tscBin, "-p", project, "--outDir", outDir], { stdio: "inherit" });

if (slack.id !== "") writeFileSync(join(outDir, "build-config.json"), `${JSON.stringify({ slack_client_id: slack.id })}\n`);
console.log(`built ${distribution ? "distribution" : "personal"} kernel into ${outDir}${slack.id === "" ? ", with no Slack app" : `, with a Slack app (from ${slack.from})`}`);
