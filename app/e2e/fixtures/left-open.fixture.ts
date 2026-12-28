// For `e2e/left-over.spec.ts` only: opens the app, makes it stuck so that it can't end itself, and waits to be killed.
import { test } from "@playwright/test";
import { launchApp } from "../electron-harness";

test("waits to be killed", async () => {
  const app = await launchApp(process.env as Record<string, string>, process.env.LEFT_OPEN_PROFILE);
  await app.firstWindow();
  const pid = await app.evaluate(() => process.pid);
  void app.evaluate(() => {
    for (;;);
  });
  console.log(`worker ${process.pid} app ${pid}.`);
  await new Promise(() => undefined);
});
