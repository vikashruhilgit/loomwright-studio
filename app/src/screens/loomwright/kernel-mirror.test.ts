// The app and the kernel share no code, so a limit the page shows is written twice. This reads the kernel's own
// source, so the two can't drift (the pattern of `../menubar/kernel-mirror.test.ts`).

import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { MAX_SENT_DRAFTS } from "./requirement-groups";

const KERNEL = `${dirname(fileURLToPath(import.meta.url))}/../../../../kernel/src`;

it("the page lets the owner send as many drafts as the kernel takes (D195)", () => {
  const kernel = readFileSync(`${KERNEL}/loomwright/draft-requirements.ts`, "utf8");
  expect(/export const MAX_THREAD_DRAFTS = (\d+);/.exec(kernel)?.[1]).toBe(String(MAX_SENT_DRAFTS));
});
