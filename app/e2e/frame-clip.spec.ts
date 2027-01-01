// D345: a clip plays in Studio's real window, from the address of its own, over the kernel's own rules for serving it. The
// file is a drawn test picture with a tone, and its table of contents is at its end, so a player has to jump to start it.
// Run `npm run build` first.
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import type { ContributedRouteRequest } from "../../kernel/src/features/index.js";
import { createFrameClipRoutes } from "../../kernel/src/gui/frame-clips.js";
import { PictureShelf } from "../../kernel/src/gui/frame-pictures.js";
import { clipAddress } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel, FixtureKernelOptions, FixtureRequest } from "./fixture-kernel";

const CLIP = join(import.meta.dirname, "fixtures", "frame", "clip.mp4");
const shaOf = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

let home: string;
let app: ElectronApplication | undefined;
let kernel: FixtureKernel | undefined;
const shelf = new PictureShelf();
const keys: string[] = [];

test.beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "frame-clip-"));
  const folder = join(home, "Frame", "Everything else", "frame-work", "walk");
  mkdirSync(folder, { recursive: true });
  for (const name of ["v1.mp4", "v2.mp4"]) copyFileSync(CLIP, join(folder, name));
  writeFileSync(join(folder, "v3.mp4"), "this is no film at all");
  const listed = ["v1.mp4", "v2.mp4", "v3.mp4"].map((name) => ({ dir: "Everything else", folders: ["frame-work/walk"], file: `frame-work/walk/${name}`, mark: name, sha: shaOf(join(folder, name)) }));
  keys.push(...(shelf.put("walk", listed) as string[]));
  // v2 is another file by now.
  writeFileSync(join(folder, "v2.mp4"), Buffer.concat([readFileSync(CLIP), Buffer.from("x")]));

  const routes: Record<string, unknown> = {};
  for (const route of createFrameClipRoutes({ home, rootName: "Frame" }, shelf)) {
    routes[`${route.method} ${route.path}`] = ({ params, query }: FixtureRequest) => route.handler({ params, query, caller: { client: "app" } } as unknown as ContributedRouteRequest);
  }
  kernel = await startFixtureKernel({ routes: routes as FixtureKernelOptions["routes"] });
  app = await launchApp(kernel.env);
});
test.afterAll(async () => {
  await app?.close();
  await kernel?.close();
  rmSync(home, { recursive: true, force: true });
});

const studio = async (): Promise<Page> => {
  const page = await (app as ElectronApplication).firstWindow();
  await page.waitForLoadState("domcontentloaded");
  return page;
};
/** What a player in the page says of an address: that it can play it, or that it can't. */
const tried = (page: Page, src: string): Promise<string> =>
  page.evaluate(
    (from) =>
      new Promise<string>((done) => {
        const video = document.createElement("video");
        video.onloadeddata = () => done("plays");
        video.onerror = () => done("can't play");
        video.src = from;
      }),
    src,
  );

test("plays to its end, and jumps about in it", async () => {
  const page = await studio();
  const seen = await page.evaluate(async (src) => {
    const video = document.createElement("video");
    video.muted = true;
    const on = (event: string): Promise<void> => new Promise((done, fail) => {
      video.addEventListener(event, () => done(), { once: true });
      video.addEventListener("error", () => fail(new Error(`no ${event}: ${video.error?.message}`)), { once: true });
    });
    const ready = on("loadeddata");
    video.src = src;
    await ready;
    const { duration, videoWidth, videoHeight } = video;
    const back: number[] = [];
    for (const at of [2.5, 0.5]) {
      const there = on("seeked");
      video.currentTime = at;
      await there;
      back.push(video.currentTime);
    }
    video.currentTime = 2;
    const end = on("ended");
    await video.play();
    await end;
    return { duration, videoWidth, videoHeight, back, ended: video.ended };
  }, clipAddress(keys[0] as string));
  expect(seen).toEqual({ duration: expect.closeTo(3, 0), videoWidth: 320, videoHeight: 180, back: [2.5, 0.5], ended: true });
});

test("plays nothing Frame didn't list, nothing that changed and nothing that is no film", async () => {
  const page = await studio();
  expect(await tried(page, clipAddress(keys[0] as string))).toBe("plays");
  for (const key of [keys[1] as string, keys[2] as string, "0".repeat(32), "../api.json"]) expect(await tried(page, clipAddress(key))).toBe("can't play");
});

test("gives the page a clip to play, and no other way to it", async () => {
  const page = await studio();
  const address = clipAddress(keys[0] as string);
  const data = `data:video/mp4;base64,${readFileSync(CLIP).toString("base64")}`;
  expect(await tried(page, data)).toBe("can't play");
  expect(
    await page.evaluate(async (src) => {
      const fetched = await fetch(src).then(() => "read", () => "refused");
      const drawn = await new Promise<string>((done) => {
        const img = new Image();
        img.onload = () => done("drawn");
        img.onerror = () => done("refused");
        img.src = src;
      });
      return [fetched, drawn];
    }, address),
  ).toEqual(["refused", "refused"]);
  // Another session doesn't know the address at all, as the owner's own tabs.
  expect(await (app as ElectronApplication).evaluate(({ session }, scheme) => [session.defaultSession, session.fromPartition("studio-own-tabs")].map((s) => s.protocol.isProtocolHandled(scheme)), "frame-clip")).toEqual([true, false]);
});
