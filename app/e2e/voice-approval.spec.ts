// Approving a card by voice (D243) in the real window: the phrase picked in Settings, a card read out, the phrase, the 5 seconds
// to stop it, and each way it ends. The microphone, macOS, the voice, the Keychain and the kernel are stand-ins, and the
// phrase and the emails are made up. Nothing here opens the microphone, makes a sound or sends anything.
//
// `STUDIO_EVIDENCE=1` also writes the pictures to `docs/design/evidence/voice-approval/`.
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TalkSpeak } from "../src/api/contract";
import { emailApproval } from "../src/screens/approvals/email-fixture";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel, FixtureKernelOptions, FixtureRoute } from "./fixture-kernel";

const EVIDENCE = fileURLToPath(new URL("../../docs/design/evidence/voice-approval/", import.meta.url));
const PHRASE = "purple kettle dancing";
const EMAIL = { from: "owner@example.test", to: ["maya@example.org"], cc: [], bcc: [], subject: "Saturday", body: "Hi Maya, Saturday at ten works. We bring the cake.", html: "", url: "https://mail.google.com/mail/#drafts/r-812" };
const PRESS = "This is your first email to this address, so it needs your press.";

let app: ElectronApplication | undefined;
let kernel: FixtureKernel | undefined;
let dir = "";
let on = false;
let press = false;
let approved = false;
let lost = false;
let wrong = 0;
let calls: string[] = [];
let asks: string[] = [];

test.describe.configure({ timeout: 120_000 });
test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "studio-app-prefs-"));
  lost = false;
  [on, press, approved, wrong, calls, asks] = [false, false, false, 0, [], []];
  const step = (name: string, body: (heard: unknown) => unknown): FixtureRoute => (req) => {
    const heard = (req.body as { heard?: string } | undefined)?.heard;
    calls.push(heard === undefined ? name : `${name} ${heard}`);
    return lost && name === "finish" ? { status: 500, body: { error: "internal" } } : { status: 200, body: body(heard) };
  };
  const card = () => emailApproval(412, { email: EMAIL }, approved ? { status: "approved", decision: "once", decided_by: "owner", decided_at: new Date().toISOString(), by_voice: true, email_send: { outcome: "sent", text: "Sent.", at: new Date().toISOString() } } : {});
  const routes = {
    "GET /approvals": () => ({ status: 200, body: { approvals: [card()] } }),
    "POST /ask": (req: { body: unknown }) => (asks.push((req.body as { text: string }).text), { status: 200, body: { message_id: 1, queue_id: 1 } }),
    "GET /messages/:id": () => ({ status: 200, body: { id: 1, status: "running", session_id: 9, reply_text: null } }),
    "GET /voice-approval": () => ({ status: 200, body: { on } }),
    "PUT /voice-approval": (req: { body: unknown }) => ((on = (req.body as { on: boolean }).on), { status: 200, body: { on } }),
    "GET /voice-approval/cards": () => ({ status: 200, body: { cards: press ? [{ id: 412, voice: false, reason: "needs_press", message: PRESS }] : approved ? [] : [{ id: 412, voice: true }] } }),
    "POST /voice-approval/:id/read": step("read", () => ({ pass: "12345678", read: ["An email to maya at example dot org.", "The subject is: Saturday.", "It says:", EMAIL.body], ask: "To send it, say your approval phrase." })),
    "POST /voice-approval/:id/listen": step("listen", () => ({ listen_ms: 10_000 })),
    "POST /voice-approval/:id/heard": step("heard", (heard) => (heard === "matched" ? { next: "tone" } : { next: heard === "none" || (wrong += 1) > 1 ? "waiting" : "again" })),
    "POST /voice-approval/:id/toned": step("toned", () => ({ stop_ms: 5_000 })),
    "POST /voice-approval/:id/finish": step("finish", () => ((approved = true), kernel?.appendEvent({ type: "event", id: 90_001, at: new Date().toISOString(), kind: "approval_decided", session_id: null, task_id: null, payload: { approval_id: 412 } }), {})),
    "POST /voice-approval/:id/stop": step("stop", () => ({ stopped: true })),
    "GET /voice-approval/:id/result": () => lost ? { status: 500, body: { error: "internal" } } : ({ status: 200, body: { email: true, outcome: "sent", next: null } }),
  };
  kernel = await startFixtureKernel({ routes: routes as unknown as NonNullable<FixtureKernelOptions["routes"]> });
  writeFileSync(join(dir, "microphone-fake.json"), JSON.stringify({ status: "granted" }));
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await kernel?.close();
  rmSync(dir, { recursive: true, force: true });
});

const text = (name: string): string => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : "");
/** What the listener says next. */
const hears = (...lines: unknown[]): void => appendFileSync(join(dir, "talk-fake.jsonl"), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
const said = (): Extract<TalkSpeak, { t: "say" }>[] => text("talk-spoken.jsonl").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as TalkSpeak).filter((s) => s.t === "say");
const mic = (): string[] => JSON.parse(text("talk-calls.json") || "[]") as string[];
const strip = (page: Page) => page.getByTestId("talk-strip");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const go = (page: Page, hash: string): Promise<void> => page.evaluate((h) => void (window.location.hash = h), hash);

async function open(): Promise<Page> {
  app = await launchApp({ ...(kernel as FixtureKernel).env, STUDIO_APP_PREFS_DIR: dir, STUDIO_APP_FAKE_OS: "1" });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 820 });
  await expect(page.getByTestId("sidebar")).toBeVisible();
  return page;
}

async function shots(page: Page, outputDir: string, name: string): Promise<void> {
  const evidence = process.env.STUDIO_EVIDENCE === "1";
  if (evidence) mkdirSync(EVIDENCE, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => void (document.documentElement.dataset.theme = t), theme);
    await page.waitForTimeout(150);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: `${evidence ? EVIDENCE : `${outputDir}/`}${name}-${theme}.png` });
  }
  await page.evaluate(() => void (document.documentElement.dataset.theme = "light"));
}

/** Picks the phrase in Settings, as the owner does. */
async function pick(page: Page, info?: { outputDir: string }): Promise<void> {
  await go(page, "#/settings/talk");
  const section = page.getByTestId("settings-voice-approval");
  await expect(section.getByRole("switch")).toHaveAttribute("aria-checked", "false");
  await section.scrollIntoViewIfNeeded();
  if (info !== undefined) await shots(page, info.outputDir, "settings-off");
  await section.getByRole("switch").click();
  const field = page.getByRole("textbox", { name: "Your approval phrase" });
  if (info !== undefined) {
    await field.fill("please go ahead now");
    await button(page, "Test it: say it 3 times").click();
    await expect(section).toContainText("Too common");
    await shots(page, info.outputDir, "settings-weak");
  }
  await field.fill(PHRASE);
  await button(page, "Test it: say it 3 times").click();
  await expect(section).toContainText("Say it the way you would in a talk");
  await expect.poll(mic).toContain("open");
  hears({ t: "turn", text: "Purple kettle dancing." }, { t: "turn", text: "Purple cattle dancing." });
  await expect(section.getByText("matches")).toHaveCount(2);
  await expect(page.getByTestId("talk-mic")).toHaveText("Trying your phrase: microphone on");
  if (info !== undefined) await shots(page, info.outputDir, "settings-trying");
  hears({ t: "turn", text: "Purple kettle dancing." });
  await expect(section).toContainText("It works well");
  expect(mic().at(-1)).toBe("close");
  await expect(page.getByTestId("talk-mic")).toHaveText("Off: microphone off");
  if (info !== undefined) await shots(page, info.outputDir, "settings-works");
  await button(page, "Save and turn on").click();
  await expect(section.getByRole("switch")).toHaveAttribute("aria-checked", "true");
  if (info !== undefined) await shots(page, info.outputDir, "settings-on");
}

/** The newest thing Studio said was said to its end. */
const done = (): void => hears({ t: "voice", s: "done", n: said().at(-1)?.n });
const steps = (step: string): number => calls.filter((c) => c === step).length;

/** Studio said that it heard the phrase, so the tone sounds and the time to stop it begins. */
async function confirmed(): Promise<void> {
  const before = steps("toned");
  await expect.poll(() => said().at(-1)?.text).toBe("I heard your approval. After the tone, say no to stop it.");
  done();
  await expect.poll(() => steps("toned")).toBe(before + 1);
}

async function listening(page: Page): Promise<void> {
  const before = said().length;
  const listens = steps("listen");
  hears({ t: "turn", text: "Go through my cards." });
  await expect(strip(page)).toContainText("Studio is reading the card");
  await expect.poll(() => said().length).toBeGreaterThan(before + 4);
  done();
  await expect(strip(page)).toContainText("Waiting for your phrase");
  await expect.poll(() => steps("listen")).toBe(listens + 1);
}

test("a phrase is picked in Settings, a card is read out, and the phrase sends it", async ({}, info) => {
  const page = await open();
  await pick(page, info);
  // It is kept only encrypted, and the window has nothing of it.
  expect(text("approval-phrase.json")).not.toMatch(/kettle|cattle/i);
  expect(await page.evaluate(() => document.documentElement.outerHTML)).not.toMatch(/kettle|cattle/i);

  await button(page, "Start talk").click();
  await expect(strip(page)).toContainText("Listening");
  hears({ t: "live", text: "Okay purple ket" });
  await expect(strip(page)).toContainText("Okay •••");
  hears({ t: "turn", text: "Okay, purple kettle dancing." });
  await expect(strip(page)).toContainText("Not sent to Wright");
  await shots(page, info.outputDir, "kept-back");

  hears({ t: "turn", text: "Go through my cards." });
  await expect(strip(page)).toContainText("Studio is reading the card");
  await expect(page).toHaveURL(/#\/approvals\/412$/);
  await expect.poll(() => said().map((s) => s.text)).toEqual(["An email to maya at example dot org.", "The subject is: Saturday.", "It says:", "Hi Maya, Saturday at ten works.", "We bring the cake.", "After the tone, any word within five seconds calls it off.", "To send it, say your approval phrase."]);
  await shots(page, info.outputDir, "reading");
  done();
  await expect(strip(page)).toContainText("Waiting for your phrase");
  await shots(page, info.outputDir, "listening");
  hears({ t: "turn", text: "Yes." });
  await expect(strip(page)).toContainText("“Yes” isn't enough");
  await shots(page, info.outputDir, "yes");
  done();
  await expect(strip(page)).toContainText("Waiting for your phrase");
  await expect.poll(() => steps("listen")).toBe(2);
  hears({ t: "turn", text: "Purple kettle dancing." });
  await expect(strip(page)).toContainText("After the tone, say no to stop it.");
  await shots(page, info.outputDir, "heard");
  await confirmed();
  await expect(strip(page)).toContainText("It goes in");
  expect(approved).toBe(false);
  await shots(page, info.outputDir, "stopping");
  await expect(strip(page)).toContainText("Sent. You approved it by voice.", { timeout: 10_000 });
  await expect(page.getByText(/by owner, by voice, at/).first()).toBeVisible();
  await shots(page, info.outputDir, "sent");
  expect(calls).toEqual(["read", "listen", "heard not_matched", "listen", "heard matched", "toned", "finish"]);
  // Nothing the owner said to a card went to Wright, and the log of the window holds no phrase.
  expect(asks).toEqual([]);
});

test("while the phrase can't be read no talk starts, and the owner sees why and what to do", async ({}, info) => {
  let page = await open();
  await pick(page);
  const again = async (): Promise<void> => {
    await app?.close();
    page = await open();
  };
  // macOS asks about the Keychain: the microphone stays off, and End talk doesn't wait for the answer.
  writeFileSync(join(dir, "keychain-asks"), "");
  await again();
  const opened = mic().filter((c) => c === "open").length;
  await button(page, "Start talk").click();
  await expect(strip(page)).toContainText("is asking");
  await expect(page.getByTestId("talk-mic")).toHaveText("Waiting for your answer: microphone off");
  await shots(page, info.outputDir, "keychain");
  await button(page, "End talk").click();
  await expect(strip(page)).toHaveCount(0);
  await button(page, "Start talk").click();
  await expect(strip(page)).toContainText("is asking");
  expect(mic().filter((c) => c === "open")).toHaveLength(opened);
  rmSync(join(dir, "keychain-asks"));
  await expect(strip(page)).toContainText("Listening");
  await button(page, "End talk").click();

  // Its file is damaged.

  writeFileSync(join(dir, "approval-phrase.json"), "{");
  await again();
  const before = mic().filter((c) => c === "open").length;
  await button(page, "Start talk").click();
  const panel = page.getByTestId("talk-problem");
  await expect(panel).toContainText("Don't say your approval phrase now");
  await shots(page, info.outputDir, "unreadable");
  expect(mic().filter((c) => c === "open")).toHaveLength(before);
  await button(page, "Open Settings, Talk").click();
  const section = page.getByTestId("settings-voice-approval");
  await expect(section).toContainText("Studio can't read it, so don't say it.");
  await section.scrollIntoViewIfNeeded();
  await shots(page, info.outputDir, "settings-unreadable");
  // Turned off, a talk starts again.
  await section.getByRole("switch").click();
  await expect(section.getByRole("switch")).toHaveAttribute("aria-checked", "false");
  await button(page, "Start talk").click();
  await expect(strip(page)).toContainText("Listening");
});

test("a kernel that stops answering after the phrase: Studio never says that nothing was done", async ({}, info) => {
  lost = true;
  const page = await open();
  await pick(page);
  await button(page, "Start talk").click();
  await expect(strip(page)).toContainText("Listening");
  await listening(page);
  hears({ t: "turn", text: PHRASE });
  await confirmed();
  await expect(strip(page)).toContainText("Studio can't tell", { timeout: 40_000 });
  await shots(page, info.outputDir, "unclear");
  expect(said().at(-1)?.text).toBe("I can't tell if it was approved. Look at the card.");
});

test("a listener that can't say it heard everything sends nothing", async ({}, info) => {
  const page = await open();
  await pick(page);
  await button(page, "Start talk").click();
  await expect(strip(page)).toContainText("Listening");
  await listening(page);
  appendFileSync(join(dir, "talk-fake.jsonl"), "deaf\n");
  hears({ t: "turn", text: PHRASE });
  await confirmed();
  await expect(strip(page)).toContainText("couldn't hear well enough", { timeout: 20_000 });
  await shots(page, info.outputDir, "deaf");
  expect(steps("finish")).toBe(0);
});

test("stop, Esc, a wrong phrase and silence each leave the card waiting", async ({}, info) => {
  const page = await open();
  await pick(page);
  await button(page, "Start talk").click();
  await expect(strip(page)).toContainText("Listening");

  await listening(page);
  hears({ t: "turn", text: PHRASE });
  await expect(strip(page)).toContainText("That's your phrase");
  hears({ t: "live", text: "Stop" }, { t: "turn", text: "Stop." });
  await expect(strip(page)).toContainText("The card stays in Approvals");

  await listening(page);
  hears({ t: "turn", text: PHRASE });
  await expect(strip(page)).toContainText("That's your phrase");
  await confirmed();
  await page.keyboard.press("Escape");
  await expect(strip(page)).toContainText("The card stays in Approvals");
  await shots(page, info.outputDir, "kept");

  await listening(page);
  await expect(strip(page)).toContainText("Nobody answered", { timeout: 15_000 });
  await shots(page, info.outputDir, "quiet");

  await listening(page);
  hears({ t: "turn", text: "Purple curtains" });
  await expect(strip(page)).toContainText("That wasn't your phrase");
  await shots(page, info.outputDir, "wrong");
  done();
  await expect(strip(page)).toContainText("Waiting for your phrase");
  await expect.poll(() => steps("listen")).toBe(5);
  hears({ t: "turn", text: "Orange curtains" });
  await expect(strip(page)).toContainText("Not approved");
  await shots(page, info.outputDir, "not-approved");
  expect([steps("finish"), asks]).toEqual([0, []]);
});

test("a first email to an address says why it needs a press", async ({}, info) => {
  press = true;
  const page = await open();
  await pick(page);
  await button(page, "Start talk").click();
  await expect(strip(page)).toContainText("Listening");
  hears({ t: "turn", text: "Read me my cards." });
  await expect(strip(page)).toContainText("No card can be approved by voice now.");
  await shots(page, info.outputDir, "none");
});
