#!/usr/bin/env node
// Builds the listening helper (listener/) into dist-listener/, beside its model and that model's licence. electron-builder
// copies the folder into the app as it is. It uses Apple's own compiler and adds no package.
//
// - Only on a Mac with macOS 26's SDK. Anywhere else (Linux CI, an older Xcode) it says so and builds nothing; Studio then
//   answers "Talking isn't available". `--strict` makes that an error, for the CI job that must build it.
// - The model is the pinned file in the repository. Its checksum is compared before every copy.
// - `--tests` also builds the helper's tests, and runs those that need no speech files.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const from = join(root, "listener");
const to = join(root, "dist-listener");
const cache = join(root, "node_modules", ".cache");
const strict = process.argv.includes("--strict");
const tests = process.argv.includes("--tests");
const MODEL = "smart-turn-v3.2.onnx";
const MODEL_SHA256 = "2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f";
const SHARED = ["FinishCheck.swift", "Hearing.swift", "Transcriber.swift", "Mouth.swift", "CutIn.swift", "Listener.swift", "Speaker.swift", "Microphone.swift"];
const SHIMS = ["Catch.m", "Voice.m"];
const FLAGS = ["-O", "-Xcc", "-DACCELERATE_NEW_LAPACK", "-target", "arm64-apple-macosx26.0"];

const skip = (why) => {
  console.log(`listener: not built, ${why}. Talking to Wright is off in this build.`);
  process.exit(strict ? 1 : 0);
};
const sha = (...parts) => parts.reduce((h, p) => h.update(p), createHash("sha256")).digest("hex");
const run = (file, args) => execFileSync(file, args, { cwd: from, stdio: ["ignore", "inherit", "inherit"] });

if (process.platform !== "darwin") skip("this is not a Mac");
let sdk = "";
try {
  sdk = execFileSync("/usr/bin/xcrun", ["--sdk", "macosx", "--show-sdk-version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
} catch {
  skip("Apple's compiler is not installed");
}
if (Number.parseInt(sdk, 10) < 26) skip(`it needs the macOS 26 SDK and this is ${sdk}`);

const model = readFileSync(join(from, MODEL));
if (sha(model) !== MODEL_SHA256) {
  console.error(`listener: ${MODEL} is not the pinned file`);
  process.exit(1);
}
mkdirSync(to, { recursive: true });
mkdirSync(cache, { recursive: true });
copyFileSync(join(from, MODEL), join(to, MODEL));
copyFileSync(join(from, "smart-turn-LICENSE"), join(to, "smart-turn-LICENSE"));

const build = (main, folder, name, extra = []) => {
  const files = [...SHARED, main, ...SHIMS, "Catch.h", "Voice.h", "Info.plist", "entitlements.plist"];
  const stamp = sha(sdk, FLAGS.join(" "), readFileSync(fileURLToPath(import.meta.url)), ...files.map((f) => readFileSync(join(from, f))));
  const out = join(folder, name);
  const stampFile = join(cache, `${name}.sha256`);
  if (existsSync(out) && existsSync(stampFile) && readFileSync(stampFile, "utf8") === stamp) return out;
  const objects = SHIMS.map((shim) => join(cache, `listener-${shim}.o`));
  SHIMS.forEach((shim, i) => run("/usr/bin/xcrun", ["clang", "-c", "-O2", "-fobjc-arc", "-target", "arm64-apple-macosx26.0", shim, "-o", objects[i]]));
  run("/usr/bin/xcrun", ["swiftc", ...FLAGS, "-import-objc-header", "Catch.h", ...SHARED, main, ...objects, "-framework", "ApplicationServices", "-o", out, ...extra]);
  // Signed here, not by electron-builder, which gives every program in the app the same rights: this one gets the microphone only.
  run("/usr/bin/codesign", ["--force", "--sign", "-", "--options", "runtime", "--entitlements", "entitlements.plist", out]);
  writeFileSync(stampFile, stamp);
  return out;
};
build("main.swift", to, "wright-listener", ["-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist", "-Xlinker", "Info.plist"]);
if (tests) {
  // Not in dist-listener: that folder goes into the app.
  const out = build("tests/main.swift", cache, "listener-tests");
  run(out, [join(to, MODEL)]);
  execFileSync(out, [join(to, MODEL), "wait"], { input: "", timeout: 10_000 });
  console.log("ok   the helper ends when Studio's end of its input closes");
}
