// How a test's app ends: in its own turn, as when a person quits, and never in the middle of something else the app does.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { launchGallery } from "./electron-harness";

test("an app that is closed while it is busy finishes that first", async () => {
  const dir = mkdtempSync(join(tmpdir(), "studio-closing-"));
  const said = join(dir, "said.txt");
  const { app, close } = await launchGallery({ url: "about:blank" }, { width: 400, height: 300 });
  try {
    await app.evaluate(({ app: electron }, file) => {
      const { appendFileSync } = process.getBuiltinModule("node:fs");
      electron.on("before-quit", () => appendFileSync(file, "quits\n"));
      const work = (): void => {
        appendFileSync(file, "starts\n");
        for (const end = Date.now() + 2_000; Date.now() < end; );
        appendFileSync(file, "done\n");
      };
      setTimeout(work, 50);
    }, said);
    await expect.poll(() => readFileSync(said, { encoding: "utf8", flag: "a+" })).toBe("starts\n");
  } finally {
    await close();
  }
  expect(readFileSync(said, "utf8")).toBe("starts\ndone\nquits\n");
  rmSync(dir, { recursive: true, force: true });
});
