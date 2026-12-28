#!/usr/bin/env node
// Builds the wallet helper (wallet/) into dist-wallet/, which electron-builder copies into the app. Apple's compiler, no package.
// Anywhere but a Mac it says so and builds nothing; Studio then has no wallet. `--strict` makes that an error.
//
// `--tests` also builds two that never go into the app, into node_modules/.cache: `wallet-stand-in`, with a key and an answer
// of its own, and `wallet-no-question`, which goes to the real chip without a finger. `electron/wallet/helper.test.ts` uses them.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const cache = join(root, "node_modules", ".cache");
const run = (args) => execFileSync("/usr/bin/xcrun", args, { cwd: join(root, "wallet"), stdio: ["ignore", "inherit", "inherit"] });
const skip = (why) => {
  console.log(`wallet: not built, ${why}. This build has no wallet.`);
  process.exit(process.argv.includes("--strict") ? 1 : 0);
};
if (process.platform !== "darwin") skip("this is not a Mac");
try {
  execFileSync("/usr/bin/xcrun", ["--find", "swiftc"], { stdio: "ignore" });
} catch {
  skip("Apple's compiler is not installed");
}

const build = (out, chip, extra = []) => {
  run(["swiftc", "-O", "-swift-version", "5", "-enable-bare-slash-regex", "-target", "arm64-apple-macosx14.0", "Store.swift", "main.swift", chip, ...extra, "-o", out, ..."-sectcreate __TEXT __info_plist Info.plist".split(" ").flatMap((a) => ["-Xlinker", a])]);
  // Signed here, not by electron-builder, which gives every program in the app the same rights: this one gets none.
  run(["codesign", "--force", "--sign", "-", "--options", "runtime", out]);
};
// Everything in this folder goes into the app, so nothing older stays in it.
rmSync(join(root, "dist-wallet"), { recursive: true, force: true });
mkdirSync(join(root, "dist-wallet"), { recursive: true });
mkdirSync(cache, { recursive: true });
build(join(root, "dist-wallet", "wright-wallet"), "Chip.swift");
if (process.argv.includes("--tests")) {
  build(join(cache, "wallet-stand-in"), "tests/StandIn.swift");
  build(join(cache, "wallet-no-question"), "Chip.swift", ["-D", "NO_QUESTION"]);
}
