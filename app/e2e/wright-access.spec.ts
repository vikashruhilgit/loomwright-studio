// Wright asks once to see live work (D217, voice part 2), in the real window on made-up data: the card in Chat and in
// Approvals with the kernel's words and its two answers, and the owner's switch in Settings. Light and dark.
//
// `STUDIO_EVIDENCE=1` also writes the pictures to `docs/design/evidence/wright-reads-live-work/`.
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import type { Approval, WrightAccessState } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel, FixtureRequest } from "./fixture-kernel";
import { chatThreadsFixture } from "./fixtures/chat-threads";
import { settingsFixture } from "./fixtures/settings";

const EVIDENCE = fileURLToPath(new URL("../../docs/design/evidence/wright-reads-live-work/", import.meta.url));

/** Card 12 as the kernel lists it (`accessDisplay`, `kernel/src/brain/access.ts`). */
const CARD: Approval = {
  id: 12,
  requesting_agent: "wright",
  requesting_session: 104,
  action: "kernel_access_request",
  payload: { source: "rail", tool: "mcp__kernel__kernel_access_request", input: { access: "live_work", idempotency_key: "live-work" } },
  display: [
  "Let Wright see live work",
  "Wright could: look at what is running in your projects now: the runs, their lanes, the cards waiting on you and the pull requests Studio follows.",
  "Wright still couldn't: start or stop work, answer a card, approve, send, merge, delete or spend.",
  "You can take this back in Settings, under Kernel. It works the same for typing and talking.",
].join("\n"),
  requested_at: "2026-12-26T09:30:00.000Z",
  status: "pending",
  decision: null,
  decided_by: null,
  decided_at: null,
  playbook: null,
  choices: [
    { label: "Allow", decision: "once" },
    { label: "Not now", decision: "deny" },
  ],
};

let app: ElectronApplication | undefined;
let kernel: FixtureKernel | undefined;

test.describe.configure({ timeout: 120_000 });
test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await kernel?.close();
  kernel = undefined;
});

const go = (page: Page, hash: string): Promise<void> => page.evaluate((h) => void (window.location.hash = h), hash);

async function shots(page: Page, outputDir: string, name: string): Promise<void> {
  const dir = process.env.STUDIO_EVIDENCE === "1" ? EVIDENCE : `${outputDir}/`;
  for (const [width, size] of [[1280, "wide"], [900, "narrow"]] as const) {
    await page.setViewportSize({ width, height: 820 });
    for (const theme of ["light", "dark"] as const) {
      await page.evaluate((t) => void (document.documentElement.dataset.theme = t), theme);
      await page.waitForTimeout(200);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: `${dir}${name}-${size}-${theme}.png` });
    }
  }
  await page.setViewportSize({ width: 1280, height: 820 });
}

test("the card: what Wright could and couldn't do, Allow or Not now, in Chat and in Approvals", async ({}, info) => {
  const chat = chatThreadsFixture();
  const posted: unknown[] = [];
  const thread = chat.options.routes?.["GET /threads/:agent"];
  kernel = await startFixtureKernel({
    ...chat.options,
    routes: {
      ...chat.options.routes,
      "GET /approvals": () => ({ status: 200, body: { approvals: [CARD] } }),
      "GET /approvals/grants": () => ({ status: 200, body: { grants: [] } }),
      "GET /threads/:agent": async (req: FixtureRequest) => {
        const answer = typeof thread === "function" ? await thread(req) : undefined;
        if (answer === undefined || req.params.agent !== "wright") return answer ?? { status: 404, body: { error: "not_found" } };
        return { ...answer, body: { ...(answer.body as object), pending_approvals: [CARD] } };
      },
      "POST /approvals/:id/approve": (req: FixtureRequest) => {
        posted.push({ id: req.params.id, body: req.body });
        return { status: 200, body: { approval: { ...CARD, choices: undefined, status: "approved", decision: "once", decided_by: "owner", decided_at: "2026-12-26T09:31:00.000Z" } } };
      },
    },
  });
  app = await launchApp(kernel.env);
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 820 });
  await expect(page.getByTestId("sidebar")).toBeVisible();

  await go(page, "#/chat");
  const card = page.locator('[data-approval="12"]');
  await expect(card).toContainText("Let Wright see live work");
  await expect(card).toContainText("Wright still couldn't: start or stop work");
  await expect(card).not.toContainText("kernel_access_request");
  await expect(card.getByRole("button", { name: /^Always|^Deny|^Allow once/ })).toHaveCount(0);
  await card.scrollIntoViewIfNeeded();
  await shots(page, info.outputDir, "chat");

  await go(page, "#/approvals/12");
  await expect(page.getByTestId("approval-action")).toHaveText("Let Wright see live work");
  await expect(page.getByTestId("access-card")).toBeVisible();
  await expect(page.getByText("kernel_access_request").filter({ visible: true })).toHaveCount(0);
  const detail = page.getByTestId("approval-detail");
  await expect(detail.getByRole("button", { name: /^Not now/ })).toBeVisible();
  await shots(page, info.outputDir, "approvals");
  await detail.getByRole("button", { name: /^Allow/ }).click();
  await expect.poll(() => posted).toEqual([{ id: "12", body: { decision: "once" } }]);
});

test("the switch in Settings: on, and taken back", async ({}, info) => {
  const settings = settingsFixture({});
  let now: WrightAccessState = { access: "live_work", given: true, changed_at: "2026-12-26T09:31:00.000Z", waiting_approval: null, refused: false };
  kernel = await startFixtureKernel({
    ...settings.options,
    routes: {
      ...settings.options.routes,
      "GET /wright/access": () => ({ status: 200, body: { access: [now] } }),
      "PUT /wright/access": (req: FixtureRequest) => {
        const { given } = req.body as { given: boolean };
        now = { ...now, given, refused: !given };
        return { status: 200, body: { access: [now] } };
      },
    },
  });
  settings.attach(kernel);
  app = await launchApp(kernel.env);
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 820 });
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await go(page, "#/settings/kernel");
  const toggle = page.getByTestId("settings-wright-access-live-work");
  await expect(toggle).toHaveAccessibleName("Live work is on");
  await page.getByTestId("settings-wright-access").scrollIntoViewIfNeeded();
  await shots(page, info.outputDir, "settings-on");
  await toggle.click();
  await expect(toggle).toHaveAccessibleName("Live work is off");
  await expect(page.getByTestId("settings-wright-access-note")).toHaveText("Wright won't ask for this again. Turn it on here if you change your mind.");
  await shots(page, info.outputDir, "settings-off");
});
