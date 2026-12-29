// The first start on Windows itself: the built app, the real WSL and Studio's real Linux, on GitHub's Windows machine in
// the `Studio's Linux` workflow and nowhere else, because it brings a Linux into the computer. The steps are in one test:
// each goes on from the PC the one before it left. The pages alone are `windows-setup.spec.ts`.
//
//   STUDIO_LINUX_FILE    the built `studio-linux-….tar.gz`
//   STUDIO_WITHOUT_WSL   "1": first takes WSL off the machine, so that Studio has to have Windows bring it back. Windows
//                        then downloads it, so that is for a try by hand and not for every pull request.
import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, copyFileSync, existsSync, ftruncateSync, mkdtempSync, openSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { studiosLinux } from "../electron/keeper/windows";
import { LINUX_FILE, NEXT_SIGN_IN } from "../electron/setup/windows";
import { launchApp, processEnv } from "./electron-harness";

const file = process.env.STUDIO_LINUX_FILE ?? "";
const HOME = join(process.env.LOCALAPPDATA ?? tmpdir(), "LoomwrightStudio");
const DISK = join(HOME, "linux", "ext4.vhdx");

test.skip(process.platform !== "win32" || process.env.CI === undefined || file === "", "only on a Windows CI machine, with Studio's Linux");

let app: ElectronApplication | undefined;
const profile = mkdtempSync(join(tmpdir(), "studio-first-start-"));
const say = (line: string): void => console.log(`  ${new Date().toISOString().slice(11, 19)} ${line}`);

async function open(): Promise<Page> {
  app = await launchApp(processEnv(), profile);
  return app.firstWindow();
}
const mainPid = (): Promise<number> => (app as ElectronApplication).evaluate(() => process.pid);
const endHard = (what: readonly string[]): void => void execFileSync("taskkill.exe", ["/F", ...what], { stdio: "ignore", timeout: 30_000 });
const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
const percent = async (page: Page): Promise<number> => Number((await page.getByRole("progressbar").getAttribute("aria-valuenow", { timeout: 1000 }).catch(() => null)) ?? 0);
const linux = async (): Promise<string> => (await studiosLinux()).state;

test.afterAll(() => {
  spawnSync("taskkill.exe", ["/F", "/T", "/IM", "electron.exe"], { stdio: "ignore", timeout: 30_000 });
  spawnSync("wsl.exe", ["--shutdown"], { stdio: "ignore", timeout: 30_000 });
});

test("from the owner's yes to the running kernel, with everything breaking off on the way", async () => {
  test.setTimeout(12 * 60_000);
  const inside = join(dirname(createRequire(import.meta.url)("electron") as unknown as string), "resources", LINUX_FILE);
  rmSync(inside, { force: true });
  if (process.env.STUDIO_WITHOUT_WSL === "1") {
    const off = spawnSync("wsl.exe", ["--uninstall"], { encoding: "utf8", timeout: 120_000, env: { ...process.env, WSL_UTF8: "1" } });
    say(`WSL taken off (${off.status}): ${`${off.stdout}${off.stderr}`.trim().slice(0, 200)}`);
  }

  let page = await open();
  const yes = page.getByRole("button", { name: "Set up this PC" });
  await expect(yes).toBeVisible({ timeout: 90_000 });
  const rows = await page.locator(".wset-row").allInnerTexts();
  say(`the PC: ${rows.map((row) => row.replace(/\s+/g, " ")).join(" | ")}`);
  // Looking has changed nothing.
  expect(existsSync(HOME)).toBe(false);
  expect(await linux()).toBe("none");

  // This copy of Studio has no Linux in it.
  await yes.click();
  await expect(heading(page, "Studio's Linux isn't in yet")).toBeVisible({ timeout: 6 * 60_000 });
  await expect(page.getByText("This copy of Studio has no Linux in it.")).toBeVisible();
  say("Linux on Windows is ready, and no file: said so");

  // A file cut short, as after a bad copy of the app.
  copyFileSync(file, inside);
  const cut = openSync(inside, "r+");
  ftruncateSync(cut, Math.floor(statSync(file).size / 2));
  closeSync(cut);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(heading(page, "Studio's Linux isn't in yet")).toBeHidden();
  await expect(heading(page, "Studio's Linux isn't in yet")).toBeVisible({ timeout: 180_000 });
  await page.getByRole("button", { name: "Show the actual error" }).click();
  say(`half a file: ${(await page.locator(".wset-fail").innerText()).replace(/\s+/g, " ")}`);
  await expect(page.locator(".wset-fail")).toContainText("Nothing half-copied is left.");
  expect(await linux()).toBe("none");
  expect(existsSync(DISK)).toBe(false);
  copyFileSync(file, inside);

  // Studio is ended in the middle of the copy.
  await page.getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => percent(page), { timeout: 120_000, intervals: [100] }).toBeGreaterThan(15);
  expect(await linux()).toBe("half");
  endHard(["/PID", String(await mainPid())]);
  say("Studio ended hard while WSL calls it half-made");
  await expect.poll(linux, { timeout: 60_000 }).toBe("none");
  expect(existsSync(DISK)).toBe(false);
  say("WSL removed it by itself");

  // Opened again, it goes on without a second yes. Now WSL itself is ended in the middle, as when the PC loses power.
  page = await open();
  await expect.poll(() => percent(page), { timeout: 120_000, intervals: [100] }).toBeGreaterThan(15);
  endHard(["/IM", "wslservice.exe"]);
  say(`WSL ended hard: ${await linux()}, its disk ${existsSync(DISK) ? "is" : "isn't"} there`);
  await expect(heading(page, "Studio's Linux isn't in yet")).toBeVisible({ timeout: 120_000 });
  say(`and then: ${(await page.locator(".wset-fail p").innerText()).replace(/\s+/g, " ")}`);
  await expect(page.locator(".wset-fail")).toContainText("Nothing half-copied is left.");
  expect(await linux()).toBe("none");
  expect(existsSync(DISK)).toBe(false);

  // And now the whole way.
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(heading(page, "Wright's kernel is running")).toBeVisible({ timeout: 5 * 60_000 });
  // The kernel in Studio's Linux answers the page: GitHub can be connected, and no key is there.
  await expect(page.getByRole("button", { name: "Connect" })).toBeEnabled({ timeout: 30_000 });
  await expect(page.getByLabel("API key")).toBeVisible();
  await page.getByRole("button", { name: "Do this later" }).click();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await expect(page.getByTestId("windows-setup")).toHaveCount(0);
  expect(await linux()).toBe("whole");
  expect(await page.evaluate(() => (window as unknown as { api: { connection(): Promise<{ state: string }> } }).api.connection())).toMatchObject({ state: "connected" });
  expect(existsSync(join(HOME, "setup.json"))).toBe(false);
  say("Studio's window is open and the kernel answers");

  // From then on Studio opens as always.
  // Quit here and not with Playwright's own close: that waits for the keeper too, which stays.
  const pid = await mainPid();
  await (app as ElectronApplication).evaluate(({ app: studio }) => void setTimeout(() => studio.quit(), 0));
  await expect.poll(() => execFileSync("tasklist.exe", ["/FI", `PID eq ${pid}`, "/NH"], { encoding: "utf8", timeout: 20_000 }).includes(String(pid)), { timeout: 30_000 }).toBe(false);
  say("Studio is quit");
  page = await open();
  await expect(page.getByTestId("sidebar")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("windows-setup")).toHaveCount(0);
  const next = spawnSync("reg.exe", ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce"], { encoding: "utf8", timeout: 20_000 }).stdout;
  expect(next).not.toContain(NEXT_SIGN_IN);
  say("opened again: no setup page");
  // Playwright ends it by itself afterwards, and would wait for the keeper there as well.
  spawnSync("taskkill.exe", ["/F", "/T", "/IM", "electron.exe"], { stdio: "ignore", timeout: 30_000 });
});
