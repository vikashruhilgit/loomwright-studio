// D206: "Help me decide" in the built app against the fixture kernel: every state of the panel on Approvals at the
// window's usual and narrowest widths, the H key, and the same help in crew chat. (The Lanes and Queue tabs draw it in
// `loomwright-lane-question.spec.ts`.) It measures that nothing runs wider than the card. Light and dark screenshots go
// to the test's output dir, or to `HELP_SHOTS=<dir>`. Run `npm run build` first. Fake data only (no real kernel).
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { Approval, CardHelp } from "../src/api/contract";
import { HELP_CARD, NONE_NOW, cardHelp, helpCard, helpResult } from "../src/screens/approvals/help-fixture";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel, FixtureRequest } from "./fixture-kernel";

let app: ElectronApplication | undefined;
let fixture: FixtureKernel | undefined;
const pageErrors: string[] = [];

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await fixture?.close();
  fixture = undefined;
  expect(pageErrors.splice(0), "the window logged no uncaught page errors").toEqual([]);
});

interface Scene {
  card: Approval;
  help: CardHelp | null;
  refuse?: string;
  readonly posted: string[];
}

const crew = (id: string, name: string, shape: string, hue: string) => ({ id, display_name: name, avatar: { shape, hue }, status: "active", created_by: null, approval_id: null, model: null, settings_error: null, tokens_today: 0, tokens_per_day: null, sessions_running: 0, sessions_at_once: null });

async function open(s: Scene, hash: string, width: number, height: number): Promise<Page> {
  const ok = (body: unknown) => ({ status: 200, body });
  fixture = await startFixtureKernel({
    routes: {
      "GET /agents": () => ok({ agents: [crew("wright", "Wright", "whale", "accent"), crew("lw-manager", "LW Manager", "turtle", "crew-teal")] }),
      "GET /threads/:agent": (req: FixtureRequest) => ok({ items: [], next_before: null, pending_approvals: req.params.agent === "lw-manager" ? [s.card] : [], threads: [] }),
      "GET /approvals": () => ok({ approvals: [s.card] }),
      "GET /approvals/grants": () => ok({ grants: [] }),
      "GET /approvals/:id/standing-answer": () => ({ status: 409, body: { error: "not_offered", message: "No standing answer here." } }),
      "GET /approvals/:id/help": () => ok({ help: s.help }),
      "POST /approvals/:id/help": () => {
        s.posted.push("help");
        if (s.refuse !== undefined) return { status: 409, body: { error: "paused", message: s.refuse } };
        s.help = running();
        s.card = { ...s.card, help: "checking" };
        return ok({ help: s.help });
      },
      "GET /sessions": () => ok({ sessions: [] }),
      "GET /playbooks": () => ok({ playbooks: [] }),
      "GET /triggers": () => ok({ triggers: [] }),
      "GET /messages": () => ok({ messages: [] }),
      "GET /notifications": () => ok({ notifications: [] }),
      "GET /workspaces": () => ok({ workspaces: [] }),
    },
  } as never);
  app = await launchApp(fixture.env);
  const page = await app.firstWindow();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.setViewportSize({ width, height });
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  return page;
}

async function pictures(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.HELP_SHOTS;
  if (dir !== undefined) mkdirSync(dir, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
    }, theme);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    const path = dir === undefined ? testInfo.outputPath(`${name}-${theme}.png`) : join(dir, `${name}-${theme}.png`);
    await page.screenshot({ path, animations: "disabled" });
    expect(statSync(path).size).toBeGreaterThan(1000);
  }
}

/** Nothing in the panel or its hold line sticks out of the card, and no button's words are cut. */
async function fits(page: Page): Promise<void> {
  const out = await page.evaluate(() => {
    const bad: string[] = [];
    for (const box of document.querySelectorAll(".approvals-advice, .help-hold")) {
      const edge = box.getBoundingClientRect();
      for (const el of box.querySelectorAll("*")) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && el.closest(".ld-sr, .ld") === null && (r.right > edge.right + 1 || r.left < edge.left - 1)) bad.push(`${el.tagName} ${el.className} ${Math.round(r.right - edge.right)}`);
        if (el.tagName === "BUTTON" && el.scrollWidth > el.clientWidth + 1) bad.push(`cut: ${el.textContent}`);
      }
    }
    return bad;
  });
  expect(out).toEqual([]);
}

const now = (): number => Date.now();
const running = (): CardHelp =>
  cardHelp(now(), { status: "running", outcome: null, ended_at: null, result: null, compare: null, tokens: null, started_at: new Date(now() - 11_000).toISOString() }, { steps: ["Read the run's file", "Read pull request 1266", "Read guard-backstop.sh"], hold: { until: new Date(now() + 18 * 60_000).toISOString(), minutes: 15, manager_waits: true } });
const noPick = { question: helpResult().questions[0]!.question, options: helpResult().questions[0]!.options, recommended: null };
const doubt = { what: "Whether the tests pass on this branch", why: "The checks haven't finished, and the check never runs tests itself." };

const STATES: Readonly<Record<string, { readonly help: () => CardHelp | null; readonly flag?: Approval["help"]; readonly card?: Partial<Approval>; readonly sees: string }>> = {
  "1-before": { help: () => null, sees: "help-start" },
  "2-before-no-advice": { help: () => null, card: { advice: undefined }, sees: "help-start" },
  "3-checking": { help: running, flag: "checking", sees: "help-checking" },
  "4-agree": { help: () => cardHelp(now()), flag: "ready", sees: "help-use" },
  "5-differ": { help: () => cardHelp(now(), { result: helpResult({ questions: [{ ...helpResult().questions[0]!, recommended: NONE_NOW }], why: "Neither bug can happen in this project, so a second fix pass costs more than it saves.", rulings: [], not_confirmed: [doubt] }), compare: { agree: false, differs: "Whether problem 1 can happen here. The Manager read the review; the check read the code it names." } }), flag: "ready", sees: "help-two" },
  "6-nothing-settled": { help: () => cardHelp(now(), { result: helpResult({ questions: [noPick], checked: [], not_confirmed: [doubt] }), compare: null }), flag: "ready", sees: "help-no-pick" },
  "7-failed": { help: () => cardHelp(now(), { status: "failed", outcome: "took_too_long", result: null, compare: null, tokens: null }, { hold: null }), flag: "failed", sees: "help-failed" },
  "8-out-of-date": { help: () => cardHelp(now(), { out_of_date: "pull_request_moved" }), flag: "out_of_date", sees: "help-outdated" },
  "9-kept": { help: () => cardHelp(now(), {}, { hold: null, kept: true }), flag: "ready", card: { owner_hold: { held_at: new Date(now()).toISOString() } }, sees: "help-hold" },
  "10-over": { help: () => cardHelp(now(), { out_of_date: "card_gone" }, { pending: false, hold: null }), flag: "over", card: { status: "approved", decision: "once", decided_by: "owner", decided_at: new Date(now()).toISOString(), answers: { [noPick.question]: NONE_NOW.label } }, sees: "help-gone" },
};

for (const [width, name] of [[1280, "wide"], [900, "narrow"]] as const) {
  test(`Approvals at ${width}px: every state fits the card`, async ({}, testInfo) => {
    test.setTimeout(180_000);
    const s: Scene = { card: helpCard(), help: null, posted: [] };
    const page = await open(s, "#/approvals", width, 1500);
    for (const [state, of] of Object.entries(STATES)) {
      s.help = of.help();
      s.card = helpCard({ ...of.card, ...(of.flag === undefined ? {} : { help: of.flag }) });
      await page.reload();
      await page.evaluate((h) => {
        window.location.hash = h;
      }, `#/approvals/${HELP_CARD}`);
      if (of.flag === "over") await page.getByRole("button", { name: "Show decided" }).click();
      await expect(page.getByTestId(of.sees).first(), state).toBeVisible();
      await pictures(page, `${name}-${state}`, testInfo);
      await fits(page);
    }
    expect(s.posted, "looking starts nothing").toEqual([]);
  });
}

test("H asks once, and a refusal says why", async ({}, testInfo) => {
  const s: Scene = { card: helpCard(), help: null, posted: [], refuse: "Studio is paused, so no check can start. Nothing was used." };
  const page = await open(s, `#/approvals/${HELP_CARD}`, 1280, 1300);
  await expect(page.getByTestId("help-start")).toBeVisible();
  await page.keyboard.press("h");
  await expect(page.getByTestId("help-refused")).toContainText("Studio is paused");
  await pictures(page, "wide-11-cannot-start", testInfo);
  s.refuse = undefined;
  await page.keyboard.press("h");
  await expect(page.getByTestId("help-checking")).toBeVisible();
  expect(s.posted).toEqual(["help", "help"]);
});

test("Crew chat shows the same help", async ({}, testInfo) => {
  const s: Scene = { card: helpCard({ help: "ready" }), help: cardHelp(now()), posted: [] };
  const page = await open(s, "#/chat/lw-manager", 1280, 1300);
  await expect(page.getByTestId("help-use")).toBeVisible();
  await expect(page.getByTestId("help-hold")).toBeVisible();
  await pictures(page, "chat-agree", testInfo);
  await fits(page);
  const inset = await page.evaluate(() => {
    const line = document.querySelector(".help-hold > p")!.getBoundingClientRect();
    return line.left - document.querySelector(".eventcard-approval")!.getBoundingClientRect().left;
  });
  expect(inset, "the hold line is inset like the rows above it").toBeGreaterThanOrEqual(12);
});
