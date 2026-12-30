#!/usr/bin/env node
// Stands in for the wallet's helper in `signed-in.spec.ts`: the same calls, no chip and no question. It writes a secret
// backwards in base64, only so that a search of the disk tells the "locked" file from a plain copy. Never in the app.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const turned = (text) => [...text].reverse().join("");
createInterface({ input: process.stdin }).once("line", (line) => {
  const { call, folder, items = [], secret } = JSON.parse(line);
  const file = (item) => `${folder}/${item.item}.locked`;
  let answer = { ok: true };
  try {
    if (call === "seal") {
      mkdirSync(folder, { recursive: true });
      writeFileSync(file(items[0]), turned(secret));
    } else if (call === "open") answer.secrets = items.map((item) => turned(readFileSync(file(item), "utf8")));
    else if (call === "remove") rmSync(file(items[0]), { force: true });
    else if (call === "state") answer = { ready: true, items: existsSync(folder) ? readdirSync(folder).map((name) => name.replace(".locked", "")) : [] };
  } catch {
    answer = { ok: false, why: "missing" };
  }
  process.stdout.write(`${JSON.stringify(answer)}\n`, () => process.exit());
});
