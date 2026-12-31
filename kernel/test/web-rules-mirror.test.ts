// D324: the kernel's own page reader keeps the rules of Wright's browsing. The kernel and the app share no code, so these
// files are copies, and a rule changed in one place alone fails here.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const plain = (text: string): string => text.replace(/from "\.\/([\w-]+)(?:\.js)?"/g, 'from "./$1"');

it.each(["addresses", "robots", "robots-read", "site-rules", "site-list"])("%s is the app's, line for line", (name) => {
  expect(plain(read(`../src/web/${name}.ts`))).toBe(plain(read(`../../app/electron/browser/${name}.ts`)));
});
