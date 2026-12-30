// The app and the kernel share no code, so a limit the page shows is written twice. This reads the kernel's own
// source, so the two can't drift (the pattern of `../menubar/kernel-mirror.test.ts`).

import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { DOING_REPORTS } from "./doing-model";
import { MAX_SENT_DRAFTS } from "./requirement-groups";

const KERNEL = `${dirname(fileURLToPath(import.meta.url))}/../../../../kernel/src`;

it("the page lets the owner send as many drafts as the kernel takes (D195)", () => {
  const kernel = readFileSync(`${KERNEL}/loomwright/draft-requirements.ts`, "utf8");
  expect(/export const MAX_THREAD_DRAFTS = (\d+);/.exec(kernel)?.[1]).toBe(String(MAX_SENT_DRAFTS));
});

it("Refresh on How Loomwright is doing asks for the reports the kernel reads there (D286)", () => {
  const kernel = readFileSync(`${KERNEL}/loomwright/doing.ts`, "utf8") + readFileSync(`${KERNEL}/loomwright/doing-parts.ts`, "utf8");
  const listed = /export const DOING_REPORTS = \[([A-Z_, ]+)\]/.exec(kernel)?.[1]?.split(", ") ?? [];
  const name = (id: string): string | undefined => new RegExp(`export const ${id} = "([a-z-]+)"`).exec(kernel)?.[1];
  expect(listed.map(name)).toEqual([...DOING_REPORTS]);
});
