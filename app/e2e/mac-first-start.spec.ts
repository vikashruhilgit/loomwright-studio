// The first start and a later DMG on a Mac itself: the built app, macOS's own launchd and what is inside the real DMG, on
// GitHub's Mac in the `Studio's DMG` workflow and nowhere else, because it installs a kernel. The steps are in one test:
// each goes on from the Mac the one before it left. The pages alone are `mac-setup.spec.ts`.
//
//   STUDIO_DMG_APP   the app that was dragged out of the DMG
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { launchApp, processEnv } from "./electron-harness";

const dragged = process.env.STUDIO_DMG_APP ?? "";
const LABEL = "com.loomwright.studio.kernel";
const PLIST = join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
const DATA = join(homedir(), ".loomwright-studio");
test.skip(process.platform !== "darwin" || process.env.GITHUB_ACTIONS !== "true" || dragged === "", "only on GitHub's Mac, with the DMG");

const work = mkdtempSync(join(tmpdir(), "studio-mac-first-start-"));
const say = (line: string): void => console.log(`  ${new Date().toISOString().slice(11, 19)} ${line}`);
const run = (command: string, ...args: string[]): string => execFileSync(command, args, { encoding: "utf8" });

/** Through a pipe, as Studio does it: `tar` passes the mark of a downloaded archive on when it opens the file itself. */
const unpack = (archive: string, to: string): void => void execFileSync("/usr/bin/tar", ["-xzf", "-", "-C", to], { input: readFileSync(archive) });

interface About {
  readonly sha256: string;
  readonly version: string;
}
const aboutOf = (resources: string): About => JSON.parse(readFileSync(join(resources, "kernel", "studio-kernel.json"), "utf8")) as About;

/** The DMG's kernel as another version, changed by `change`, in a Resources folder of its own. */
function another(from: string, version: string, change: (unpacked: string) => void = () => undefined): string {
  const unpacked = mkdtempSync(join(work, "unpacked-"));
  unpack(join(from, "kernel", "studio-kernel.tar.gz"), unpacked);
  const about = JSON.parse(readFileSync(join(unpacked, "package.json"), "utf8")) as object;
  writeFileSync(join(unpacked, "package.json"), JSON.stringify({ ...about, version }));
  change(unpacked);
  const resources = mkdtempSync(join(work, "resources-"));
  mkdirSync(join(resources, "kernel"));
  const archive = join(resources, "kernel", "studio-kernel.tar.gz");
  run("/usr/bin/tar", "-czf", archive, "-C", unpacked, ".");
  writeFileSync(join(resources, "kernel", "studio-kernel.json"), JSON.stringify({ sha256: createHash("sha256").update(readFileSync(archive)).digest("hex"), version }));
  return resources;
}

let app: ElectronApplication | undefined;
const profile = mkdtempSync(join(work, "profile-"));
async function open(resources: string): Promise<Page> {
  await app?.close();
  app = await launchApp({ ...processEnv(), STUDIO_APP_MAC_RESOURCES: resources }, profile);
  return app.firstWindow();
}
const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
const press = (page: Page, name: string): Promise<void> => page.getByRole("button", { name, exact: true }).click();
/** What launchd starts: the Node and the kernel. */
const program = (): string[] => (JSON.parse(run("/usr/bin/plutil", "-convert", "json", "-o", "-", PLIST)) as { ProgramArguments: string[] }).ProgramArguments;
const pid = (): string | undefined => /\bpid = (\d+)/.exec(spawnSync("/bin/launchctl", ["print", `gui/${process.getuid?.()}/${LABEL}`], { encoding: "utf8" }).stdout)?.[1];

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  spawnSync("/bin/launchctl", ["bootout", `gui/${process.getuid?.()}/${LABEL}`]);
});

test("from the owner's yes to the running kernel, a newer one, one that doesn't start, and one from the code", async ({}, info) => {
  test.setTimeout(15 * 60_000);
  // As a browser leaves a downloaded file, and everything that is dragged out of it.
  const resources = join(work, "first");
  cpSync(join(dragged, "Contents", "Resources", "kernel"), join(resources, "kernel"), { recursive: true });
  const archive = join(resources, "kernel", "studio-kernel.tar.gz");
  run("/usr/bin/xattr", "-w", "com.apple.quarantine", "0083;00000000;Safari;", archive);
  const first = aboutOf(resources);

  let page = await open(resources);
  // Asked for each time: every `open` ends the window before it.
  const band = () => page.getByTestId("kernel-update-band");
  await expect(page.getByRole("button", { name: "Set up this Mac" })).toBeVisible({ timeout: 60_000 });
  // Looking has changed nothing.
  expect(existsSync(PLIST)).toBe(false);
  expect(existsSync(join(DATA, "app"))).toBe(false);
  await press(page, "Set up this Mac");
  const over = page.locator("[data-testid=mac-setup][data-step=missing], [data-testid=mac-setup][data-step=failed]");
  await expect(over).toBeVisible({ timeout: 4 * 60_000 });
  if ((await over.getAttribute("data-step")) === "failed") {
    await press(page, "Show the actual error");
    throw new Error(`the first start failed: ${await page.locator(".wset").innerText()}`);
  }
  await page.screenshot({ path: info.outputPath("missing.png") });
  const folder = join(DATA, "app", first.version);
  expect(program().slice(0, 2)).toEqual([join(folder, "runtime", "node"), join(folder, "dist", "daemon.js")]);
  // macOS's mark of a downloaded file would keep the kernel's database part from loading.
  expect(run("/usr/bin/xattr", "-r", folder)).not.toContain("com.apple.quarantine");
  say(`set up: ${first.version}`);
  await press(page, "Open Studio");
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await expect(page.getByTestId("kernel-not-installed")).toHaveCount(0);

  // A second start has nothing to ask, and the kernel is the same one.
  const before = pid();
  expect(before).toBeDefined();
  page = await open(resources);
  await expect(page.getByTestId("sidebar")).toBeVisible({ timeout: 60_000 });
  await expect(band()).toHaveCount(0);
  expect(pid()).toBe(before);

  // The next DMG. What was saved before is still there after it.
  // A project is a folder that Git keeps: the kernel takes no other.
  run("git", "init", "-q", join(homedir(), "garden"));
  const request = (method: string, path: string, body?: object) =>
    page.evaluate((asked) => (window as unknown as { api: { request(r: object): Promise<{ ok: boolean; body: unknown }> } }).api.request(asked), { method, path, ...(body === undefined ? {} : { body }) });
  const saved = async (): Promise<string> => JSON.stringify((await request("GET", "/workspaces")).body);
  // All of the answer, so that a refusal says why.
  expect(await request("POST", "/workspaces", { path: join(homedir(), "garden") })).toMatchObject({ ok: true });
  const newer = another(resources, "0.0.9000+newer");
  page = await open(newer);
  await expect(band()).toContainText("one part is still from before", { timeout: 60_000 });
  expect(program()[0]).toContain(first.version);
  await press(page, "Finish installing");
  await expect(band()).toContainText("Studio's install is finished.", { timeout: 4 * 60_000 });
  expect(program()[0]).toBe(join(DATA, "app", "0.0.9000+newer", "runtime", "node"));
  await expect.poll(saved, { timeout: 60_000 }).toContain("garden");
  say("a later DMG: changed, and the saved project is there");

  // One that ends at once. The one from before comes back with its data.
  page = await open(another(resources, "0.0.9001+broken", (dir) => writeFileSync(join(dir, "dist", "daemon.js"), "process.exit(1);\n")));
  await expect(band()).toContainText("one part is still from before", { timeout: 60_000 });
  await press(page, "Finish installing");
  await expect(band()).toContainText("went back to the one from before", { timeout: 5 * 60_000 });
  expect(program()[0]).toContain("0.0.9000+newer");
  await expect.poll(saved, { timeout: 60_000 }).toContain("garden");
  say("one that doesn't start: back to the one from before, with its data");

  // Installed from the code, with a Node of the Mac: Studio leaves it, and changes it only after a second yes.
  const code = mkdtempSync(join(work, "code-"));
  unpack(archive, code);
  // The database part is made for this Node, and another one of the Mac may not load it.
  const node = join(work, "node");
  renameSync(join(code, "runtime", "node"), node);
  rmSync(join(code, "runtime"), { recursive: true });
  const about = JSON.parse(readFileSync(join(code, "package.json"), "utf8")) as object;
  writeFileSync(join(code, "package.json"), JSON.stringify({ ...about, version: "0.0.0" }));
  say(run(node, join(code, "dist", "cli", "index.js"), "service", "install").trim());
  const own = program().join("\n");
  page = await open(resources);
  await expect(band()).toContainText("put in from the code", { timeout: 60_000 });
  expect(program().join("\n")).toBe(own);
  await press(page, "Change it…");
  expect(program().join("\n")).toBe(own);
  await press(page, "Change it");
  await expect(band()).toContainText("Studio's install is finished.", { timeout: 4 * 60_000 });
  expect(program()[0]).toBe(join(folder, "runtime", "node"));
  await expect.poll(saved, { timeout: 60_000 }).toContain("garden");
  say("one from the code: changed only after the second yes");
});
