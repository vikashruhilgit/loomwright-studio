// Wright hears you and answers aloud (D216, D221), in the real window: a talk from the first press to the last, "stop", each way a talk can't
// be, and what closes the microphone. The microphone, macOS and the speech reader are stand-ins (`STUDIO_APP_FAKE_OS`):
// a test writes the lines the listener would say. Nothing here opens the microphone, makes a sound
// or asks macOS.
//
// `STUDIO_EVIDENCE=1` also writes the pictures to `docs/design/evidence/`: `wright-hears-you/`,
// `wright-answers-aloud/`, `talk-same-access/` and `talk-hold/`.
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AskBody, AskResponse, BrainMessage, TalkSpeak, ThreadResponse } from "../src/api/contract";
import { card } from "./back-navigation-fixture";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel, FixtureRequest, FixtureRoute } from "./fixture-kernel";
import { chatThreadsFixture } from "./fixtures/chat-threads";

const EVIDENCE = fileURLToPath(new URL("../../docs/design/evidence/wright-hears-you/", import.meta.url));
const ACCESS = fileURLToPath(new URL("../../docs/design/evidence/talk-same-access/", import.meta.url));
const HOLD = fileURLToPath(new URL("../../docs/design/evidence/talk-hold/", import.meta.url));
const OWN = fileURLToPath(new URL("../../docs/design/evidence/talk-own-answers/", import.meta.url));
const ALOUD = fileURLToPath(new URL("../../docs/design/evidence/wright-answers-aloud/", import.meta.url));

let app: ElectronApplication | undefined;
let kernel: FixtureKernel | undefined;
let dir = "";
let asks: AskBody[] = [];
let stopped: string[] = [];
let answers = new Map<number, Partial<BrainMessage>>();
let last = 0;

test.describe.configure({ timeout: 120_000 });
test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "studio-app-prefs-"));
  [asks, stopped, answers, last, sent] = [[], [], new Map(), 0, 0];
  const chat = chatThreadsFixture();
  const routes = chat.options.routes ?? {};
  const call = (key: "POST /ask" | "GET /threads/:agent", req: FixtureRequest) => (routes[key] as Exclude<FixtureRoute, { status: number }>)(req);
  kernel = await startFixtureKernel({
    ...chat.options,
    routes: {
      ...routes,
      "GET /approvals": () => ({ status: 200, body: { approvals: [card(130, "L31", "Save the plan for lane L31 and go on?"), card(131, "L33", "Allow one more file in lane L33?")] } }),
      "GET /voice-approval/names": () => ({ status: 200, body: { count: 2, names: ["Card 130, a question from a run", "Card 131, a change outside a run's own files"] } }),
      "POST /ask": async (req) => {
        const answer = await call("POST /ask", req);
        const body = req.body as AskBody;
        asks.push(body);
        last = (answer.body as AskResponse).message_id;
        answers.set(last, { status: "running", session_id: 900 + last, ...(body.spoken === true ? { spoken: true } : {}) });
        return answer;
      },
      "GET /messages/:id": (req) => ({ status: 200, body: { id: Number(req.params.id), reply_text: null, ...answers.get(Number(req.params.id)) } }),
      "GET /threads/:agent": async (req) => {
        const answer = await call("GET /threads/:agent", req);
        const body = answer.body as ThreadResponse;
        return { ...answer, body: { ...body, items: body.items.map((i) => (i.type === "message" ? { ...i, ...answers.get(i.id) } : i)) } };
      },
      "POST /sessions/:id/stop": (req) => (stopped.push(req.params.id ?? ""), { status: 200, body: { id: Number(req.params.id), status: "stopped", reason: "owner_stop" } }),
    },
  });
});
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await kernel?.close();
  rmSync(dir, { recursive: true, force: true });
});

const macSays = (says: { status?: string; answer?: string; microphone?: boolean }): void => writeFileSync(join(dir, "microphone-fake.json"), JSON.stringify(says));
/** What the listener says next. */
const hears = (...lines: unknown[]): void => appendFileSync(join(dir, "talk-fake.jsonl"), lines.map((l) => `${typeof l === "string" ? l : JSON.stringify(l)}\n`).join(""));
/** Wright's reply to the newest message, told on the feed as the kernel does. */
function replies(text: string): void {
  answers.set(last, { ...answers.get(last), status: "replied", reply_text: text });
  kernel?.appendEvent({ type: "event", id: 90_000 + last, at: new Date().toISOString(), kind: "event_done", session_id: null, task_id: null, payload: {} });
}
/** A piece of the reply being written, as the kernel sends it. */
let sent = 0;
function writes(text: string, whole = false): void {
  kernel?.sendReplyText({ type: "reply_text", message_id: last, agent: "wright", from: sent, text, whole });
  sent += text.length;
}
/** What the voice was told. */
const told = (): TalkSpeak[] =>
  (existsSync(join(dir, "talk-spoken.jsonl")) ? readFileSync(join(dir, "talk-spoken.jsonl"), "utf8") : "").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as TalkSpeak);
const said = (): string[] => told().flatMap((s) => (s.t === "say" ? [s.text] : []));
/** Each time the microphone was opened and closed. */
const mic = (): unknown => (existsSync(join(dir, "talk-calls.json")) ? JSON.parse(readFileSync(join(dir, "talk-calls.json"), "utf8") || "[]") : []);
const go = (page: Page, hash: string): Promise<void> => page.evaluate((h) => void (window.location.hash = h), hash);
const strip = (page: Page) => page.getByTestId("talk-strip");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function open(): Promise<Page> {
  app = await launchApp({ ...(kernel as FixtureKernel).env, STUDIO_APP_PREFS_DIR: dir, STUDIO_APP_FAKE_OS: "1" });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 820 });
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await go(page, "#/approvals/130");
  await expect(page.getByTestId("approval-action")).toBeVisible();
  return page;
}

async function shots(page: Page, outputDir: string, name: string, folder = EVIDENCE): Promise<void> {
  const evidence = process.env.STUDIO_EVIDENCE === "1";
  if (evidence) mkdirSync(folder, { recursive: true });
  for (const [width, size] of [[1280, "wide"], [900, "narrow"]] as const) {
    await page.setViewportSize({ width, height: 820 });
    for (const theme of ["light", "dark"] as const) {
      await page.evaluate((t) => void (document.documentElement.dataset.theme = t), theme);
      await page.waitForTimeout(200);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);
      const control = await page.getByTestId("talk-control").boundingBox();
      expect((control?.x ?? 0) + (control?.width ?? 0)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: `${evidence ? folder : `${outputDir}/`}${name}-${size}-${theme}.png` });
    }
  }
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.evaluate(() => void (document.documentElement.dataset.theme = "light"));
}

test("a talk: asked once, heard, answered in writing, stopped by voice and ended", async ({}, info) => {
  macSays({ status: "not-determined", answer: "granted" });
  const page = await open();
  await expect(page.getByTestId("talk-mic")).toHaveText("Off: microphone off");
  await shots(page, info.outputDir, "no-talk");
  await button(page, "Start talk").click();
  await expect(page.getByRole("dialog", { name: "Talk to Wright" })).toBeVisible();
  expect(mic()).toEqual([]);
  await shots(page, info.outputDir, "first-use", ACCESS);
  await button(page, "Continue").click();
  await expect(strip(page)).toContainText("Listening");
  await expect(page.getByTestId("talk-mic")).toHaveText("Talking: microphone on");
  expect(mic()).toEqual(["open"]);

  hears({ t: "level", n: 4 }, { t: "live", text: "Explain this card, because" }, { t: "thinking" });
  await expect(strip(page)).toContainText("Take your time");
  await shots(page, info.outputDir, "listening");
  expect(asks).toEqual([]);
  hears({ t: "level", n: 0 }, { t: "turn", text: "Explain this card, because I lost track." });
  await expect(strip(page)).toContainText("You: Explain this card, because I lost track.");
  await expect.poll(() => asks).toEqual([{ text: "Explain this card, because I lost track.", agent: "wright", place: { screen: "approvals", item: { kind: "approval", id: "130" } }, spoken: true, humour: "light" }]);
  await shots(page, info.outputDir, "working");

  // The talk goes on through another screen, and the answer is the thread's.
  const first = last;
  await go(page, "#/chat");
  await expect(page.getByLabel(/^You, Spoken, /).last()).toBeVisible();
  replies("It asks whether lane L31 may go on with the plan it wrote.");
  await expect(strip(page)).toContainText("Wright answered in Chat");
  await shots(page, info.outputDir, "answered");
  // At rest nothing of the talk moves, once the theme's own fade is over.
  await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && (a.effect as KeyframeEffect).target?.closest(".talk-strip, .talk-control") != null).length)).toBe(0);

  // "Stop": the answer ends as it is heard, and the word goes nowhere.
  hears({ t: "turn", text: "And the other one?" });
  await expect.poll(() => asks.length).toBe(2);
  expect(asks[1]).toMatchObject({ continues: first, spoken: true });
  hears({ t: "live", text: "Stop" });
  await expect(strip(page)).toContainText("Studio does nothing until you speak again.");
  await expect.poll(() => stopped).toEqual([String(900 + last)]);
  hears({ t: "turn", text: "Stop." });
  await page.waitForTimeout(600);
  expect(asks).toHaveLength(2);
  await shots(page, info.outputDir, "stopped");

  hears({ t: "turn", text: "Do you want tea?" });
  await expect.poll(() => asks.length).toBe(3);
  replies("[not for me]");
  await expect(strip(page)).toContainText("“Do you want tea?” didn't sound meant for Wright, so it stayed quiet.");
  await expect(page.getByText("This didn't sound meant for Wright, so it stayed quiet.")).toBeVisible();
  await expect(page.getByText("[not for me]")).toHaveCount(0);
  await shots(page, info.outputDir, "not-for-wright");

  await page.keyboard.press("Meta+j");
  await expect(strip(page)).toHaveCount(0);
  await expect(page.getByTestId("talk-mic")).toHaveText("Off: microphone off");
  expect(mic()).toEqual(["open", "close"]);
  // A line that arrives late is nothing.
  hears({ t: "turn", text: "Hello?" });
  await page.waitForTimeout(300);
  expect(asks).toHaveLength(3);
});

test('an answer is spoken a sentence at a time while it is written; talking over it, "stop" and End talk end the voice', async ({}, info) => {
  macSays({ status: "granted" });
  const page = await open();
  await go(page, "#/chat");
  await button(page, "Start talk").click();
  await expect(strip(page)).toContainText("Listening");
  hears({ t: "turn", text: "What does it ask?" });
  await expect.poll(() => asks.length).toBe(1);
  writes("It asks whether lane L31 may go on");
  await page.waitForTimeout(300);
  expect(said()).toEqual([]);
  writes(" with the plan it wrote. The plan is `docs/plan.md`, and it changes two");
  // The session hasn't ended, and the first sentence is with the voice.
  await expect.poll(said).toEqual(["It asks whether lane L31 may go on with the plan it wrote."]);
  await expect(strip(page)).toContainText("Answering");
  writes(" screens. Nothing is merged.", true);
  await expect.poll(() => said().length).toBe(3);
  expect(said()[1]).toBe("The plan is plan.md, and it changes two screens.");
  hears({ t: "voice", s: "on", n: 1, i: 0 });
  await expect(strip(page).getByRole("status")).toHaveText("Speaking");
  await shots(page, info.outputDir, "speaking", ALOUD);
  hears({ t: "voice", s: "on", n: 1, i: 1 });
  await expect(strip(page).locator(".talk-words")).not.toContainText("It asks whether");

  // Talked over: the helper has ended the sound, and the words are the next question.
  hears({ t: "voice", s: "cut", n: 1 });
  replies("It asks whether lane L31 may go on with the plan it wrote. The plan is `docs/plan.md`, and it changes two screens. Nothing is merged.");
  await expect(strip(page)).toContainText("You spoke, so Wright stopped. The rest is in Chat");
  await shots(page, info.outputDir, "talked-over", ALOUD);
  hears({ t: "turn", text: "Which two screens?" });
  await expect.poll(() => asks.at(-1)?.text).toBe("Which two screens?");
  sent = 0;
  writes("Budget and Chat. Budget gets", false);
  await expect.poll(() => said().at(-1)).toBe("Budget and Chat.");
  hears({ t: "voice", s: "on", n: 2, i: 0 }, { t: "live", text: "Stop" }, { t: "turn", text: "Stop" });
  await expect(strip(page)).toContainText("Studio does nothing until you speak again.");
  await expect.poll(() => told().at(-1)).toEqual({ t: "hush", n: 2 });
  writes(" a new table.", true);
  await page.waitForTimeout(500);
  expect(told().at(-1)).toEqual({ t: "hush", n: 2 });
  expect(asks).toHaveLength(2);

  // The sample would be heard by the microphone.
  await go(page, "#/settings/talk");
  await expect(button(page, "Play sample")).toBeDisabled();
  await shots(page, info.outputDir, "settings-in-a-talk", ALOUD);
  await button(page, "End talk").click();
  await expect(button(page, "Play sample")).toBeEnabled();
  expect(mic()).toEqual(["open", "close"]);
});

test("Studio says that Wright is looking, and words for somebody else leave no trace", async () => {
  macSays({ status: "granted" });
  const page = await open();
  await button(page, "Start talk").click();
  await expect(strip(page)).toContainText("Listening");
  // Not plainly for Wright, so Studio is silent until Wright looks something up.
  hears({ t: "turn", text: "And the one from yesterday?" });
  await expect.poll(() => asks.length).toBe(1);
  await page.waitForTimeout(2_000);
  expect(said()).toEqual([]);
  kernel?.appendEvent({ type: "event", id: 95_000, at: new Date().toISOString(), kind: "tool_decision", session_id: 900 + last, task_id: null, payload: { tool: "Read", decision: "allow", reason: "tool_allowed" } });
  await expect.poll(said).toEqual(["Let me check."]);
  hears({ t: "voice", s: "on", n: 1, i: 0 }, { t: "voice", s: "done", n: 1 });
  replies("It failed on Monday. The tests were red.");
  await expect.poll(said).toEqual(["Let me check.", "It failed on Monday.", "The tests were red."]);
  // Only the answer is Wright's.
  await expect(strip(page)).toContainText("It failed on Monday.");
  await expect(strip(page)).not.toContainText("Let me check.");

  hears({ t: "voice", s: "on", n: 2, i: 1 }, { t: "voice", s: "cut", n: 2 }, { t: "about", faint: false, noise: true }, { t: "turn", text: "Shoes on, sweetie." });
  await expect.poll(() => asks.at(-1)).toMatchObject({ text: "Shoes on, sweetie.", around: { noise: true } });
  replies("[not for me]");
  await expect.poll(() => told().slice(-2)).toEqual([{ t: "say", n: 3, i: 1, text: "The tests were red." }, { t: "end", n: 3 }]);
});

test("a change is read back, and the yes to it says the owner heard all of it", async ({}, info) => {
  macSays({ status: "granted" });
  const page = await open();
  await button(page, "Start talk").click();
  await expect(strip(page)).toContainText("Listening");
  hears({ t: "turn", text: "Add a task to call Ana." });
  await expect.poll(() => asks.length).toBe(1);
  const first = last;
  replies("This is what I understood: add a task called “Call Ana”, with the state “todo”. Shall I go ahead?");
  await expect.poll(() => said().length).toBe(2);
  hears({ t: "voice", s: "on", n: 1, i: 0 }, { t: "voice", s: "on", n: 1, i: 1 });
  await expect(strip(page).getByRole("status")).toHaveText("Speaking");
  await expect(strip(page)).not.toContainText("Say “yes” to go ahead");
  hears({ t: "voice", s: "done", n: 1 });
  await expect(strip(page)).toContainText("Say “yes” to go ahead");
  await shots(page, info.outputDir, "read-back", ACCESS);
  hears({ t: "turn", text: "Yes, go ahead." });
  await expect.poll(() => asks.at(-1)).toMatchObject({ text: "Yes, go ahead.", spoken: true, continues: first, heard: true });
});

test('"hold on" turns the microphone off and keeps the place; Carry on, ⌘J and Wright go on; "end the talk" ends it', async ({}, info) => {
  macSays({ status: "granted" });
  const page = await open();
  await button(page, "Start talk").click();
  await expect(strip(page)).toContainText("Listening");
  hears({ t: "turn", text: "What does it ask?" });
  await expect.poll(() => asks.length).toBe(1);
  const first = last;
  replies("It asks whether lane L31 may go on. The plan changes two screens.");
  await expect.poll(() => said().length).toBe(2);
  hears({ t: "voice", s: "on", n: 1, i: 0 }, { t: "voice", s: "cut", n: 1 }, { t: "turn", text: "Hold on." });
  await expect(page.getByTestId("talk-mic")).toHaveText("On hold: microphone off");
  await expect(strip(page)).toContainText("Microphone off. Wright kept its place.");
  await expect.poll(mic).toEqual(["open", "close"]);
  await shots(page, info.outputDir, "on-hold", HOLD);
  // Said while it is on hold: nobody hears it.
  hears({ t: "turn", text: "Dinner is ready." });
  await page.waitForTimeout(500);
  expect([asks.length, said().length]).toEqual([1, 2]);

  await strip(page).getByRole("button", { name: "Carry on" }).last().click();
  await expect(page.getByTestId("talk-mic")).toHaveText("Talking: microphone on");
  await expect.poll(mic).toEqual(["open", "close", "open"]);
  await expect.poll(said).toEqual(["It asks whether lane L31 may go on.", "The plan changes two screens.", "It asks whether lane L31 may go on.", "The plan changes two screens."]);
  hears({ t: "voice", s: "on", n: 2, i: 1 }, { t: "voice", s: "done", n: 2 });
  await button(page, "Put the talk on hold").click();
  await expect(page.getByTestId("talk-mic")).toHaveText("On hold: microphone off");
  await page.keyboard.press("Meta+j");
  await expect(strip(page)).toContainText("Listening");
  hears({ t: "turn", text: "Which two?" });
  await expect.poll(() => asks.at(-1)).toMatchObject({ text: "Which two?", continues: first });
  hears({ t: "turn", text: "And the talk." });
  await expect(strip(page)).toHaveCount(0);
  await expect.poll(mic).toEqual(["open", "close", "open", "close", "open", "close"]);
  expect(asks).toHaveLength(2);
});

test("mute closes the microphone and the talk goes on; hold keeps it muted; the button is the way back (D310)", async () => {
  macSays({ status: "granted" });
  const page = await open();
  await button(page, "Start talk").click();
  await expect(strip(page)).toContainText("Listening");
  hears({ t: "turn", text: "What does it ask?" });
  await expect.poll(() => asks.length).toBe(1);
  hears({ t: "live", text: "And tell Ana that" });
  await expect(strip(page)).toContainText("And tell Ana that");
  await button(page, "Mute").click();
  await expect(strip(page).getByRole("status")).toHaveText("Muted");
  await expect(page.getByTestId("talk-mic")).toHaveText("Muted: microphone off");
  await expect.poll(mic).toEqual(["open", "close"]);
  // What somebody says now is nothing, and Wright's answer is still spoken.
  hears({ t: "turn", text: "Stop." }, { t: "turn", text: "And tell Ana that I agree." });
  replies("It asks whether lane L31 may go on.");
  await expect.poll(said).toEqual(["It asks whether lane L31 may go on."]);
  await page.waitForTimeout(300);
  expect([asks.length, stopped.length]).toEqual([1, 0]);

  await button(page, "Put the talk on hold").click();
  await expect(strip(page)).toContainText("On hold");
  await page.keyboard.press("Meta+j");
  await expect(strip(page).getByRole("status")).toHaveText("Muted");
  expect(mic()).toEqual(["open", "close"]);
  await button(page, "Unmute").click();
  await expect(strip(page).getByRole("status")).toHaveText("Listening");
  await expect.poll(mic).toEqual(["open", "close", "open"]);
  hears({ t: "turn", text: "Okay, mute." });
  await expect(strip(page).getByRole("status")).toHaveText("Muted");
  await expect.poll(mic).toEqual(["open", "close", "open", "close"]);
  expect(asks).toHaveLength(1);
  await button(page, "End talk").click();
  await expect(strip(page)).toHaveCount(0);
  expect(mic()).toEqual(["open", "close", "open", "close"]);
});

test("the owner's own hold phrase is said three times in Settings, kept, and holds the next talk (D277)", async () => {
  macSays({ status: "granted" });
  const page = await open();
  await go(page, "#/settings/talk");
  const section = page.getByTestId("settings-talk-phrases");
  await button(page, "Change the phrases for Hold").click();
  await section.getByRole("textbox").fill("Hang on");
  await button(page, "Test it: say it 3 times").click();
  await expect.poll(mic).toEqual(["open"]);
  hears({ t: "turn", text: "Hang on." }, { t: "turn", text: "Hang on." }, { t: "turn", text: "Hang on." });
  await expect(section).toContainText("Works well. Heard 3 of 3 times.");
  await expect.poll(mic).toEqual(["open", "close"]);
  await button(page, "Save").click();
  await expect(section).toContainText("Say “hold on” or “one moment” or “hang on”.");
  await button(page, "Start talk").click();
  await expect(strip(page)).toContainText("Listening");
  hears({ t: "turn", text: "Okay, hang on." });
  await expect(page.getByTestId("talk-mic")).toHaveText("On hold: microphone off");
  expect(asks).toEqual([]);
});

test("the humour chosen in Settings goes with the next thing the owner says (D278)", async () => {
  macSays({ status: "granted" });
  const page = await open();
  await go(page, "#/settings/talk");
  const section = page.getByTestId("settings-talk-tone");
  await expect(section.getByRole("button", { name: "Light" })).toHaveAttribute("aria-pressed", "true");
  await section.getByRole("button", { name: "Playful" }).click();
  await expect(section).toContainText("I'd do a victory lap, but I have no legs.");
  await button(page, "Start talk").click();
  await expect(strip(page)).toContainText("Listening");
  hears({ t: "turn", text: "What is running in the harbour project?" });
  await expect.poll(() => asks.at(-1)).toMatchObject({ spoken: true, humour: "playful" });
});

test("the choices in Settings are kept, and a quiet talk goes on hold after the time chosen", async ({}, info) => {
  macSays({ status: "granted" });
  const page = await open();
  await go(page, "#/settings/talk");
  const quiet = page.getByRole("combobox", { name: "Go on hold after quiet" });
  await expect(quiet).toHaveValue("60");
  await quiet.scrollIntoViewIfNeeded();
  await page.getByTestId("settings-talk-limits").evaluate((e) => e.scrollIntoView({ block: "start" }));
  await shots(page, info.outputDir, "settings", HOLD);
  await quiet.selectOption({ label: "Never" });
  await expect(page.getByText("words it hears nearby still go to Claude")).toBeVisible();
  await quiet.selectOption({ label: "30 seconds" });
  await expect.poll(() => (existsSync(join(dir, "talk.json")) ? JSON.parse(readFileSync(join(dir, "talk.json"), "utf8")) : {})).toMatchObject({ quiet: 30, held: 30, longest: 30 });
  await go(page, "#/approvals/130");
  await button(page, "Start talk").click();
  await expect(strip(page)).toContainText("Listening");
  await expect(strip(page)).toContainText(/On hold in \d+ s/, { timeout: 25_000 });
  await shots(page, info.outputDir, "on-hold-soon", HOLD);
  await expect(strip(page)).toContainText("Wright kept its place.", { timeout: 15_000 });
  await expect.poll(mic).toEqual(["open", "close"]);
});

test("Studio answers from its own records and leaves out what asks nothing, without a message to Wright", async ({}, info) => {
  macSays({ status: "granted" });
  const page = await open();
  await button(page, "Start talk").click();
  await expect(strip(page)).toContainText("Listening");
  hears({ t: "turn", text: "What is waiting for me?" });
  await expect(strip(page)).toContainText("2 cards wait for you in Approvals. Card 130, a question from a run.");
  await expect(strip(page)).toContainText("Studio answered from its own records");
  await expect.poll(said).toEqual(["2 cards wait for you in Approvals.", "Card 130, a question from a run.", "Card 131, a change outside a run's own files."]);
  await shots(page, info.outputDir, "waiting", OWN);
  hears({ t: "turn", text: "Um, so" });
  await expect(strip(page)).toContainText("“Um, so” asked nothing, so Studio left it out.");
  await shots(page, info.outputDir, "left-out", OWN);
  hears({ t: "turn", text: "And then the" });
  await expect(strip(page)).toContainText("Take your time");
  await expect(strip(page)).toContainText("“And then the” asked nothing", { timeout: 10_000 });
  expect(asks).toEqual([]);
  hears({ t: "turn", text: "Open the second one" });
  await expect.poll(() => asks.length).toBe(1);
  expect(asks[0]).toMatchObject({ text: "Open the second one", around: { told: "waiting" } });
});

test("each way there is no talk has its own line, and typing is one press away", async ({}, info) => {
  hears("older");
  macSays({ status: "denied" });
  const page = await open();
  const panel = page.getByTestId("talk-problem");
  await button(page, "Start talk").click();
  await expect(panel).toContainText("macOS 26 or later");
  writeFileSync(join(dir, "talk-fake.jsonl"), "");
  await button(page, "Start talk").click();
  await expect(panel).toContainText("It's turned off for Studio in macOS.");
  await expect(button(page, "Open System Settings")).toBeVisible();
  await shots(page, info.outputDir, "refused");
  await button(page, "Type instead").click();
  await expect(page.getByRole("textbox", { name: "Message Wright" })).toBeFocused();
  await expect(panel).toHaveCount(0);
  expect(mic()).toEqual([]);

  // Allowed in System Settings since: macOS lets this Studio have it only after a restart.
  macSays({ status: "granted" });
  await button(page, "Start talk").click();
  await expect(panel).toContainText("Restart Studio first");
});

test("missing speech files, a lost listener, a lock, a reload and closing the window each close the microphone", async ({}, info) => {
  macSays({ status: "granted" });
  const page = await open();
  const panel = page.getByTestId("talk-problem");
  let opened = 0;
  const talk = async (): Promise<void> => {
    await button(page, "Start talk").click();
    await expect(strip(page)).toContainText("Listening");
    opened += 1;
  };
  const closed = () => expect.poll(mic).toEqual(Array.from({ length: opened }, () => ["open", "close"]).flat());

  await talk();
  hears({ t: "failed", why: "files" });
  await expect(panel).toContainText("hasn't got the speech files for English");
  await closed();
  await shots(page, info.outputDir, "no-speech-files");
  await talk();
  hears("gone");
  await expect(panel).toContainText("The part of Studio that listens stopped working.");
  await closed();
  await talk();
  await app?.evaluate(({ powerMonitor }) => void powerMonitor.emit("lock-screen"));
  await expect(strip(page)).toContainText("Your Mac was locked. Wright kept its place.");
  await closed();
  await button(page, "End talk").first().click();
  await expect(strip(page)).toHaveCount(0);
  await talk();
  await page.reload();
  await expect(page.getByTestId("talk-mic")).toHaveText("Off: microphone off");
  await closed();
  await talk();
  await app?.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]?.close());
  await closed();
});
