#!/usr/bin/env node
// For a person at the Mac, once: does a real finger open the wallet's files, and does one touch open two of them? It uses the
// helper that goes into the app, a made-up login and a folder of its own that it removes. It asks three times.
//
//   node scripts/build-wallet.mjs && node scripts/wallet-check.mjs
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const program = fileURLToPath(new URL("../dist-wallet/wright-wallet", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "wallet-check-"));
const call = (given, ms) =>
  new Promise((done, fail) => {
    const child = spawn(program, [], { stdio: ["pipe", "pipe", "inherit"], env: {} });
    let said = "";
    child.once("error", fail);
    child.stdout.on("data", (text) => (said += text));
    child.once("close", () => done(JSON.parse(said || '{"ok":false,"why":"no answer"}')));
    if (ms !== undefined) setTimeout(() => child.kill("SIGKILL"), ms);
    child.stdin.write(`${JSON.stringify({ ...given, folder: join(dir, "wallet") })}\n`);
  });
const LOGIN = { item: "made-up-login", site: "https://made-up.test" };
const SAVED = { item: "signed-in" };
const say = (yes, right, wrong) => {
  console.log(yes ? `ok   ${right}` : `FAIL ${wrong}`);
  if (!yes) process.exitCode = 1;
};
const secret = Buffer.from("made up").toString("base64");
try {
  console.log("state:", JSON.stringify(await call({ call: "state" })));
  for (const item of [LOGIN, SAVED]) console.log("lock:", JSON.stringify(await call({ call: "seal", items: [item], secret })));
  console.log("1. Touch the sensor. The question should name made-up.test and offer no password.");
  const both = await call({ call: "open", items: [LOGIN, SAVED] });
  say(both.ok && both.secrets.every((s) => s === secret), "one touch opened both", `one touch: ${both.why}`);
  console.log("2. Press Cancel this time.");
  const no = await call({ call: "open", items: [SAVED] });
  say(no.ok === false && no.why === "cancelled", "Cancel opened nothing", no.ok ? "it was allowed with a touch: run it again and press Cancel" : `cancel: ${no.why}`);
  console.log("3. Touch nothing. Studio locks after four seconds: does the question go away by itself?");
  await call({ call: "open", items: [SAVED] }, 4000);
  console.log("     It should be gone now. If it is still there, press Cancel and say so.");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
