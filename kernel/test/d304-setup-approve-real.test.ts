// D304: the kernel's approve against the real Loomwright script, in a throwaway home with made-up files. Opt-in, never in
// CI: it runs only when `D304_LOOMWRIGHT` names an installed Loomwright. A kernel that the Mac did not start as a service
// must be refused, and must write nothing; that is what this proves. A recorded approve can only come from the installed
// Studio, so it stays unproven here.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { registerSetupReviews, setupReviewsOf } from "../src/loomwright/setup-review.js";
import { Store } from "../src/store/store.js";

const install = process.env.D304_LOOMWRIGHT;
let tmp: string;
let store: Store;
let unregister: () => void;

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "studio-d304-real-")));
  for (const d of ["home/.claude", "project"]) mkdirSync(join(tmp, d), { recursive: true });
  execFileSync("git", ["-C", join(tmp, "project"), "init", "-q"]);
  writeFileSync(join(tmp, "home", ".claude", "CLAUDE.md"), "Be kind.\n");
  writeFileSync(join(tmp, "project", "CLAUDE.md"), "Made up.\n");
  store = new Store({ dataDir: join(tmp, "data") });
  // Nothing of this process's own session reaches the script.
  const baseEnv = { PATH: process.env.PATH, HOME: join(tmp, "home"), TMPDIR: tmp };
  unregister = registerSetupReviews({ store, now: () => new Date(), installOf: () => install as string, projects: () => [{ workspace_id: 1, path: join(tmp, "project") }], baseEnv });
});
afterEach(() => {
  unregister();
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

it.skipIf(install === undefined)("reads the made-up setup, and its approve is refused with nothing written", { timeout: 120_000 }, async () => {
  const reviews = setupReviewsOf(store)!;
  const target = { workspace_id: 1, path: join(tmp, "project") };
  const { review } = await reviews.readLines(target);
  expect(review.review_id).toMatch(/^[0-9a-f]{64}$/);
  const answer = await reviews.approve(target, review.review_id as string);
  expect(answer).toMatchObject({ outcome: "refused" });
  expect(["claude_ancestor", "not_studio", "caller_unreadable"]).toContain((answer as { why: string }).why);
  expect(existsSync(join(tmp, "home", ".claude", "loomwright", "approved-config.json"))).toBe(false);
  expect((readdirSync(join(tmp, "home"), { recursive: true }) as string[]).filter((f) => f.includes("approved"))).toEqual([]);
});
