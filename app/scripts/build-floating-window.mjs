#!/usr/bin/env node
// Builds the small part that asks macOS what Electron can't for the window above other apps (floating-window/) into
// dist-floating-window/, which electron-builder copies into the app. Apple's compiler, no package.
// Anywhere but a Mac it says so and builds nothing; Studio then doesn't float. `--strict` makes that an error.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const run = (args) => execFileSync("/usr/bin/xcrun", args, { cwd: join(root, "floating-window"), stdio: ["ignore", "inherit", "inherit"] });
const skip = (why) => {
  console.log(`floating window: not built, ${why}. This build doesn't float above other apps.`);
  process.exit(process.argv.includes("--strict") ? 1 : 0);
};
if (process.platform !== "darwin") skip("this is not a Mac");
try {
  execFileSync("/usr/bin/xcrun", ["--find", "clang"], { stdio: "ignore" });
} catch {
  skip("Apple's compiler is not installed");
}

const dir = join(root, "dist-floating-window");
const out = join(dir, "floating-window.node");
// Everything in this folder goes into the app, so nothing older stays in it.
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
run(["clang", "-O2", "-Wall", "-Werror", "-fobjc-arc", "-fvisibility=hidden", "-target", "arm64-apple-macosx14.0", "-bundle", "-undefined", "dynamic_lookup", "-framework", "AppKit", "window.m", "-o", out]);
// Signed here like the other two parts: a library has no rights of its own.
run(["codesign", "--force", "--sign", "-", "--options", "runtime", out]);
