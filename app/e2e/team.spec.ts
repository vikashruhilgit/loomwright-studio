// The Team screen (phase 5 item 14) in the built app against the fixture
// kernel (`./fixtures/team.ts`): the cards (AC1), the reviewer's inspector
// with its enforced permissions apart from its guidance (AC3), create and
// rename driven by the keyboard alone (AC9), the new card arriving from the
// feed and never from a local insert (AC6), "Ask Wright to draft it" (AC7),
// a light and a dark screenshot of every designed state (AC10), and two
// members of the same name told apart, with the off one last in the Crew
// sidebar (`told-apart`). Phase 5 polish: a long inspector scrolls inside its
// own pane while the sidebar, title bar and cards stay put
// (`inspector-scrolled`), and on every screen the document has nothing to
// scroll (the shell's grid bounds the window). Phase 6 item 08: the inspector's
// Connectors row (GitHub granted or not, and the connector's state from `GET
// /connectors`) and a screenshot pair of the connected and not-connected states
// (`connectors-connected`, `connectors-not-connected`). Phase 8 item 20: a crew
// member's GitHub level None, Read or Write (and Write's line, `connectors-write`)
// and Wright's Grant GitHub / Revoke, through `POST /agents/:id/set`. Phase 8 item 21b: the
// permissions as catalogue job labels above a collapsed "Kernel tool names, as enforced", and a
// tracker grant as capabilities in words (`capabilities` screenshot pair). Run `npm run build` first.
//
// Loading cannot be held open by the fixture (a `FixtureRoute` answers
// synchronously), so that one state is the real `App` in a gallery window
// (`launchGallery`) over a bridge whose reads never answer, built the
// components specs' way into the gitignored `app/node_modules/.cache/`.
//
// Screenshots: with `TEAM_EVIDENCE=1` they are written to the committed
// evidence dir `docs/evidence/phase-5-polish/team/`; otherwise to
// Playwright's per-test output dir, so CI never dirties tracked files. The
// spec asserts behaviour, never pixels: fonts differ between macOS and CI.
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Locator, Page, TestInfo } from "@playwright/test";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { SHAPES } from "../src/components/Avatar/creatures";
import { APP_DIR, launchApp, launchGallery } from "./electron-harness";
import type { Gallery } from "./electron-harness";
import { appEnv, cannedStatus, startFixtureKernel, unreachableDataDir } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { CLICKUP_CAPABILITIES, MASON_APPROVAL, MASON_CHARTER, MASON_NEVER, MASON_TOOL_POLICY, REVIEWER_NEW, REVIEWER_OLD, TEAM_DATA_DIR, WRIGHT_RUNNING, teamFixture } from "./fixtures/team";
import type { TeamFixture } from "./fixtures/team";

const EVIDENCE_DIR = fileURLToPath(new URL("../../docs/evidence/phase-5-polish/team/", import.meta.url));
const THEMES = ["light", "dark"] as const;
/** The app window's size (`electron/main.ts`), for the gallery too. */
const WINDOW = { width: 1180, height: 760 } as const;

let app: ElectronApplication | undefined;
let fixture: FixtureKernel | undefined;
let gallery: Gallery | undefined;
let galleryTemp: string | undefined;
const pageErrors: string[] = [];

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await gallery?.close();
  gallery = undefined;
  if (galleryTemp !== undefined) rmSync(galleryTemp, { recursive: true, force: true });
  galleryTemp = undefined;
  await fixture?.close();
  fixture = undefined;
  // Drained per test, so an error is reported against the test that caused it.
  expect(pageErrors.splice(0), "the window logged no uncaught page errors").toEqual([]);
});

function watch(page: Page): Page {
  page.on("pageerror", (error) => pageErrors.push(error.message));
  return page;
}

/** Launch the built app on `env` and wait for the shell. */
async function launch(env: Readonly<Record<string, string>>): Promise<Page> {
  app = await launchApp(env);
  const page = watch(await app.firstWindow());
  await expect(page.getByTestId("sidebar")).toBeVisible();
  return page;
}

/** Start `team`'s fixture kernel, launch the app on it, and open Team. */
async function openTeam(team: TeamFixture): Promise<Page> {
  fixture = await startFixtureKernel(team.options);
  team.attach(fixture);
  const page = await launch(fixture.env);
  await page.evaluate(() => {
    window.location.hash = "#/team";
  });
  await expect(page.getByTestId("screen-team")).toBeVisible();
  return page;
}

function grid(page: Page): Locator {
  return page.getByRole("group", { name: "Agents" });
}

function card(page: Page, name: string): Locator {
  return grid(page).getByRole("button", { name, exact: true });
}

async function setTheme(page: Page, theme: (typeof THEMES)[number] | undefined): Promise<void> {
  await page.evaluate((value) => {
    if (value === undefined) delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = value;
  }, theme);
}

/** Resolves after two animation frames, so any pending React commit and layout have landed. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

/** `team-<state>-light.png` and `-dark.png` of the whole window; the dark tokens must really apply. */
async function screenshots(page: Page, state: string, testInfo: TestInfo): Promise<void> {
  const evidence = process.env.TEAM_EVIDENCE === "1";
  if (evidence) mkdirSync(EVIDENCE_DIR, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const grounds: string[] = [];
  for (const theme of THEMES) {
    await setTheme(page, theme);
    await settle(page);
    grounds.push(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--ground").trim()));
    const file = `team-${state}-${theme}.png`;
    const path = evidence ? join(EVIDENCE_DIR, file) : testInfo.outputPath(file);
    await page.screenshot({ path, animations: "disabled" });
    expect(statSync(path).size, `${file} was written`).toBeGreaterThan(1000);
  }
  expect(grounds[0], "the dark tokens applied").not.toBe(grounds[1]);
  await setTheme(page, undefined);
  await page.emulateMedia({ reducedMotion: "no-preference" });
}

/** Counts pointer input from here on: the keyboard-only tests assert it stays 0. */
async function countPointer(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const w = window as unknown as { __pointerInput?: number };
    w.__pointerInput = 0;
    for (const type of ["pointerdown", "mousedown", "click"]) {
      window.addEventListener(
        type,
        (event) => {
          // A keyboard activation of a button fires a synthetic click with detail 0; a pointer's has detail >= 1.
          if (event.type !== "click" || (event as MouseEvent).detail > 0) w.__pointerInput = (w.__pointerInput ?? 0) + 1;
        },
        true,
      );
    }
  });
  return () => page.evaluate(() => (window as unknown as { __pointerInput?: number }).__pointerInput ?? -1);
}

/** Press Tab until `target` has focus; fails when it never does. */
async function tabTo(page: Page, target: Locator, what: string, max = 60): Promise<void> {
  await expect(target, `${what} is on the page`).toHaveCount(1);
  for (let i = 0; i <= max; i += 1) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    if (i < max) await page.keyboard.press("Tab");
  }
  throw new Error(`Tab never reached ${what} in ${max} presses`);
}

test("AC1: Wright and two crew members are three cards, Wright first as the whale, each with role, task, tokens, sessions and status", async ({}, testInfo) => {
  const page = await openTeam(teamFixture());
  const cards = grid(page).getByTestId("team-card");
  await expect(cards).toHaveCount(3);
  expect(await cards.evaluateAll((els) => els.map((el) => el.getAttribute("data-agent-id")))).toEqual(["wright", "mason", "ada"]);
  await expect(grid(page)).toHaveCSS("display", "grid");

  // Wright is the whale with the crown; the crew are not.
  const whaleBody = SHAPES.whale.parts.find((p) => p.tag === "path");
  expect(whaleBody?.tag).toBe("path");
  const wright = card(page, "Wright");
  await expect(wright.locator(".bot.lead .crown")).toHaveCount(1);
  await expect(wright.locator(".rig > svg > path").first()).toHaveAttribute("d", whaleBody?.tag === "path" ? whaleBody.d : "");
  await expect(card(page, "Mason").locator(".crown")).toHaveCount(0);
  await expect(card(page, "Ada").locator(".crown")).toHaveCount(0);

  const rows: readonly (readonly [string, string, string, string, string, string, string])[] = [
    // name, role, task, dot, tokens, sessions, status
    ["Wright", "Lead agent", WRIGHT_RUNNING.text, "working", "48k of 500k today", "1 of 3 sessions", "active"],
    ["Mason", MASON_CHARTER.persona, "idle", "idle", "14k today · no limit", "0 sessions · no limit", "active"],
    ["Ada", "Keeps the owner's notes and reading list tidy.", "idle", "idle", "9k of 250k today", "0 of 2 sessions", "off"],
  ];
  for (const [name, role, task, dot, tokens, sessions, status] of rows) {
    const c = card(page, name);
    await expect(c.getByTestId("team-card-role")).toHaveText(role);
    await expect(c.getByTestId("team-card-task")).toHaveText(task);
    await expect(c.locator(".card-task-dot .status-dot")).toHaveAttribute("data-state", dot);
    await expect(c.getByTestId("team-card-budget")).toHaveText(tokens);
    await expect(c.getByTestId("team-card-sessions")).toHaveText(sessions);
    await expect(c.getByTestId("team-card-status")).toHaveText(status);
  }

  // The long persona is clamped at two lines in the real layout, and whole in the tooltip.
  const role = card(page, "Mason").getByTestId("team-card-role");
  await expect(card(page, "Mason")).toHaveAttribute("title", MASON_CHARTER.persona);
  const clamp = await role.evaluate((el) => ({ lines: getComputedStyle(el).webkitLineClamp, clipped: el.scrollHeight > el.clientHeight + 1 }));
  expect(clamp).toEqual({ lines: "2", clipped: true });

  await expect(page.getByTestId("kernel-unreachable-band")).toHaveCount(0);
  await screenshots(page, "populated", testInfo);
});

test("waiting on you: a crew member's pending approval is its task line", async ({}, testInfo) => {
  const page = await openTeam(teamFixture({ waiting: true }));
  const mason = card(page, "Mason");
  await expect(mason.getByTestId("team-card-task")).toHaveText(`Waiting on you · Card ${MASON_APPROVAL.id} · ${MASON_APPROVAL.display ?? ""}`);
  await expect(mason.locator(".card-task-dot .status-dot")).toHaveAttribute("data-state", "waiting");
  // The others are unchanged.
  await expect(card(page, "Wright").getByTestId("team-card-task")).toHaveText(WRIGHT_RUNNING.text);
  await expect(card(page, "Ada").getByTestId("team-card-task")).toHaveText("idle");
  await screenshots(page, "waiting", testInfo);
});

test("told apart: two members of the same name show their ids on Team and in the Crew sidebar; the off Ada is last, dimmed and says off", async ({}, testInfo) => {
  const page = await openTeam(teamFixture({ collision: true }));
  const cards = grid(page).getByTestId("team-card");
  await expect(cards).toHaveCount(4);
  // Team keeps the kernel's order (Wright first); only the Crew sidebar moves off members last.
  expect(await cards.evaluateAll((els) => els.map((el) => el.getAttribute("data-agent-id")))).toEqual(["wright", REVIEWER_OLD.id, "ada", REVIEWER_NEW.id]);
  for (const reviewer of [REVIEWER_OLD, REVIEWER_NEW]) {
    const c = grid(page).locator(`[data-agent-id="${reviewer.id}"]`);
    await expect(c.getByTestId("team-card-id")).toHaveText(reviewer.id);
    await expect(c.locator(".card-name")).toHaveAttribute("title", reviewer.id);
  }
  await expect(card(page, "Ada").getByTestId("team-card-id")).toHaveCount(0);
  await expect(card(page, "Wright").getByTestId("team-card-id")).toHaveCount(0);
  // Wright's running message is on its live session 12: still working.
  await expect(card(page, "Wright").getByTestId("team-card-task")).toHaveText(WRIGHT_RUNNING.text);

  const crew = page.getByRole("region", { name: "Crew" });
  const rows = crew.getByRole("button");
  await expect(rows).toHaveCount(3);
  expect(await rows.evaluateAll((els) => els.map((el) => el.getAttribute("data-agent")))).toEqual([REVIEWER_OLD.id, REVIEWER_NEW.id, "ada"]);
  for (const reviewer of [REVIEWER_OLD, REVIEWER_NEW]) {
    const row = crew.locator(`[data-agent="${reviewer.id}"]`);
    await expect(row.getByTestId("crew-id")).toHaveText(reviewer.id);
    await expect(row).toHaveAttribute("title", reviewer.id);
    await expect(row).toHaveAttribute("aria-label", `${reviewer.display_name} (${reviewer.id})`);
  }
  const ada = crew.getByRole("button", { name: "Ada, off", exact: true });
  await expect(ada).toHaveClass(/(^|\s)off(\s|$)/);
  await expect(ada.getByTestId("crew-off")).toHaveText("off");
  await expect(ada.getByTestId("crew-id")).toHaveCount(0);
  // Dimmed, never hidden: the avatar is shown at the dimmed opacity, the row's text stays at full
  // opacity (AA contrast), and the row is still a working button.
  expect(Number(await ada.locator(".bot").evaluate((el) => getComputedStyle(el).opacity))).toBeLessThan(1);
  expect(Number(await ada.evaluate((el) => getComputedStyle(el).opacity))).toBe(1);
  await expect(ada).toBeVisible();
  await expect(ada).toBeEnabled();

  await screenshots(page, "told-apart", testInfo);
});

test("empty: Wright alone is one card and the crew's empty note", async ({}, testInfo) => {
  const page = await openTeam(teamFixture({ crew: false }));
  await expect(grid(page).getByTestId("team-card")).toHaveCount(1);
  await expect(card(page, "Wright")).toBeVisible();
  await expect(page.getByTestId("team-empty")).toHaveText("No crew members yet. Create one from a charter, or ask Wright to propose one from a duty.");
  await expect(page.getByTestId("screen-team").getByText("1 agent", { exact: true })).toBeVisible();
  await screenshots(page, "empty", testInfo);
});

test("error: with no kernel answering, Team shows its error under the kernel-unreachable band", async ({}, testInfo) => {
  const page = await launch(appEnv(await unreachableDataDir()));
  await page.evaluate(() => {
    window.location.hash = "#/team";
  });
  await expect(page.getByTestId("kernel-unreachable-band")).toContainText("Couldn't reach the kernel");
  const error = page.getByTestId("team-error");
  await expect(error).toBeVisible();
  await expect(error).toContainText("Couldn't load the team");
  await expect(page.getByTestId("team-card")).toHaveCount(0);
  await screenshots(page, "error", testInfo);
});

test("loading: before GET /agents answers, Team shows three skeleton cards", async ({}, testInfo) => {
  test.setTimeout(120_000);
  // A gallery of the real App over a bridge whose reads never answer (only /status does).
  const src = join(APP_DIR, "node_modules", ".cache", "team-gallery");
  rmSync(src, { recursive: true, force: true });
  mkdirSync(src, { recursive: true });
  writeFileSync(
    join(src, "index.html"),
    `<!doctype html>\n<html lang="en"><head><meta charset="UTF-8" /><title>Team loading</title></head><body><div id="root"></div><script type="module" src="./entry.tsx"></script></body></html>\n`,
  );
  writeFileSync(
    join(src, "entry.tsx"),
    `// Generated by app/e2e/team.spec.ts. Do not edit: rewritten on every run.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../../../src/styles/tokens.css";
import "../../../src/styles/app.css";
import { App } from "../../../src/App";

const STATUS = ${JSON.stringify(cannedStatus())};
const connected = { state: "connected", port: 1 };
Object.defineProperty(window, "api", {
  value: {
    connection: async () => connected,
    request: (req) => (req.method === "GET" && req.path === "/status" ? Promise.resolve({ ok: true, status: 200, body: STATUS }) : new Promise(() => undefined)),
    feed: { subscribe: async () => connected, unsubscribe: async () => undefined, onFrame: () => () => undefined },
    onNavigate: () => () => undefined,
  },
});
window.location.hash = "#/team";
const root = document.getElementById("root");
if (!root) throw new Error("gallery: #root missing");
createRoot(root).render(<StrictMode><App /></StrictMode>);
`,
  );
  galleryTemp = mkdtempSync(join(tmpdir(), "team-gallery-"));
  const outDir = join(galleryTemp, "dist");
  try {
    await build({ root: src, configFile: false, base: "./", plugins: [react()], logLevel: "warn", build: { outDir, emptyOutDir: true } });
  } finally {
    rmSync(src, { recursive: true, force: true });
  }
  gallery = await launchGallery({ file: join(outDir, "index.html") }, WINDOW);
  const page = watch(gallery.page);
  await expect(page.getByTestId("screen-team")).toBeVisible();
  await expect(page.getByTestId("team-loading").locator(".team-skeleton")).toHaveCount(3);
  await expect(page.getByRole("status").filter({ hasText: "Loading the team…" })).toHaveCount(1);
  await expect(page.getByTestId("team-card")).toHaveCount(0);
  await screenshots(page, "loading", testInfo);
});

test("AC3: the reviewer's inspector shows its enforced permissions apart from its guidance, and Wright's is never fetched", async ({}, testInfo) => {
  const page = await openTeam(teamFixture());
  await card(page, "Mason").click();
  const inspector = page.getByTestId("team-inspector");
  await expect(inspector.getByRole("heading", { name: "Mason", level: 2 })).toBeVisible();
  await expect(inspector.getByTestId("team-insp-role")).toHaveText(MASON_CHARTER.persona);

  const enforced = inspector.getByTestId("team-enforced");
  await expect(enforced.getByRole("heading", { level: 3 })).toHaveText("Permissions · enforced by the kernel");
  // Jobs first: the catalogue's label, and no raw kernel tool name until the owner opens the collapsed section.
  await expect(enforced.getByTestId("team-enforced-jobs")).toHaveText("Notify the owner");
  await expect(enforced.getByTestId("team-enforced-tools")).toBeHidden();
  await expect(enforced.getByText("mcp__kernel__kernel_notify_owner")).toBeHidden();
  await enforced.getByText("Kernel tool names, as enforced", { exact: true }).click();
  await expect(enforced.getByTestId("team-enforced-tools")).toBeVisible();
  const items = (testId: string) => enforced.getByTestId(testId).getByRole("listitem");
  await expect(enforced.getByTestId("team-enforced-tools")).toContainText("Allowed tools");
  await expect(items("team-enforced-tools")).toHaveText([...MASON_TOOL_POLICY.allowedTools]);
  await expect(enforced.getByTestId("team-enforced-bash")).toContainText("Bash prefixes");
  await expect(items("team-enforced-bash")).toHaveText([...MASON_TOOL_POLICY.allowedBashPrefixes]);
  await expect(items("team-enforced-never")).toHaveText([...MASON_NEVER]);
  for (const sub of ["team-enforced-tools", "team-enforced-bash", "team-enforced-never"]) {
    await expect(enforced.getByTestId(sub).getByText("enforced", { exact: true })).toBeVisible();
  }

  // The charter's prose boundaries are guidance, in their own section.
  const guidance = inspector.getByTestId("team-guidance");
  await expect(guidance.getByRole("heading", { level: 3 })).toHaveText("Boundaries · guidance, not enforced");
  await expect(guidance.getByRole("listitem")).toHaveText([...MASON_CHARTER.boundaries]);
  await expect(guidance).not.toContainText("git_push");
  await expect(enforced).not.toContainText(MASON_CHARTER.boundaries[0]);

  // Model, limits, workspaces and memory files as plain paths.
  const limits = inspector.getByTestId("team-insp-limits");
  await expect(limits).toContainText("claude-sonnet-5");
  await expect(limits).toContainText("14k tokens today · no limit");
  await expect(limits).toContainText("default");
  await expect(inspector.getByText("/srv/repos/site", { exact: true })).toBeVisible();
  const memory = inspector.getByTestId("team-insp-memory").getByRole("listitem");
  await expect(memory.first()).toHaveText(`${TEAM_DATA_DIR}/config/agents/mason.json`);
  await expect(memory.nth(1)).toHaveText(`${TEAM_DATA_DIR}/memory/mason/role.md`);
  await expect(memory.nth(4)).toHaveText(`${TEAM_DATA_DIR}/memory/mason/lessons.md (missing)`);
  await screenshots(page, "inspector", testInfo);

  // Wright's inspector: read-only fields say where to edit them, and its detail is never requested.
  await card(page, "Wright").click();
  await expect(inspector.getByRole("heading", { name: "Wright", level: 2 })).toBeVisible();
  await expect(inspector.getByTestId("team-wright-readonly")).toHaveText("read-only · edit wright.json");
  await expect(inspector.getByTestId("team-enforced")).toHaveCount(0);
  const kernel = fixture;
  expect(kernel?.requests.some((r) => r.method === "GET" && r.path === "/agents/mason"), "crew details were fetched (non-vacuous)").toBe(true);
  expect(kernel?.requests.filter((r) => r.path === "/agents/wright")).toEqual([]);
});

test("AC6 + AC9: create by keyboard alone calls POST /agents once; the card appears only from the feed's agent_created", async ({}, testInfo) => {
  const team = teamFixture();
  const page = await openTeam(team);
  await expect(grid(page).getByTestId("team-card")).toHaveCount(3);
  const pointer = await countPointer(page);
  const kb = page.keyboard;

  await tabTo(page, page.getByRole("button", { name: "New crew member" }), "New crew member");
  await kb.press("Enter");
  const form = page.getByTestId("team-new");
  await expect(form.getByRole("heading", { name: "New crew member" })).toBeFocused();
  // The designed state as it opens: empty, no presets.
  await expect(form.getByRole("textbox", { name: "Id" })).toHaveValue("");
  await expect(form.getByRole("combobox", { name: "Permission mode" })).toHaveValue("");
  await screenshots(page, "new-crew-member", testInfo);

  const field = async (name: string, text: string) => {
    await tabTo(page, form.getByRole("textbox", { name, exact: true }), name);
    await kb.type(text);
  };
  await field("Id", "scout");
  await field("Name", "Scout");

  // The shape picker: its own dialog, a radio group.
  await tabTo(page, form.getByRole("button", { name: "Pick a shape…" }), "Pick a shape…");
  await kb.press("Enter");
  const shapes = page.getByRole("dialog", { name: "Shape" });
  await tabTo(page, shapes.getByRole("radio", { name: "shark" }), "the first shape");
  await kb.press("ArrowRight");
  await expect(shapes.getByRole("radio", { name: "seahorse" })).toBeChecked();
  await tabTo(page, shapes.getByRole("button", { name: "Use shape" }), "Use shape");
  await kb.press("Enter");
  await expect(shapes).toHaveCount(0);
  await expect(form.getByRole("button", { name: "Shape: seahorse" })).toBeFocused();

  await tabTo(page, form.getByRole("combobox", { name: "Hue" }), "Hue");
  await kb.type("teal");
  await expect(form.getByRole("combobox", { name: "Hue" })).toHaveValue("crew-teal");
  await field("Persona", "Watches the site's uptime and says so plainly.");
  await field("Duties", "Check the site every morning\nReport an outage in the thread");
  await field("Boundaries", "Never restart anything");
  await field("Model", "claude-sonnet-5");
  await tabTo(page, form.getByRole("combobox", { name: "Permission mode" }), "Permission mode");
  await kb.type("default");
  await expect(form.getByRole("combobox", { name: "Permission mode" })).toHaveValue("default");

  // The tool picker: its own dialog.
  await tabTo(page, form.getByRole("button", { name: "Choose tools…" }), "Choose tools…");
  await kb.press("Enter");
  const tools = page.getByRole("dialog", { name: "Tools Scout may use" });
  await tabTo(page, tools.getByRole("textbox", { name: "Allowed tools" }), "Allowed tools");
  await kb.type("Read Grep");
  await tabTo(page, tools.getByRole("textbox", { name: "Bash prefixes" }), "Bash prefixes");
  await kb.type("curl -sI");
  await tabTo(page, tools.getByRole("checkbox", { name: "git_push" }), "never git_push");
  await kb.press("Space");
  await expect(tools.getByRole("checkbox", { name: "git_push" })).toBeChecked();
  await tabTo(page, tools.getByRole("button", { name: "Use these" }), "Use these");
  await kb.press("Enter");
  await expect(tools).toHaveCount(0);
  await expect(form.getByTestId("team-tool-summary")).toHaveText("tools: Read, Grep · Bash: curl -sI · never: git_push");

  await field("Tokens per day", "200000");
  await field("Sessions at once", "1");
  await field("Workspaces", "/srv/repos/site");

  await tabTo(page, form.getByRole("button", { name: "Create" }), "Create");
  await kb.press("Enter");

  // The 201: the form closes and says the card arrives from the feed.
  await expect(page.getByTestId("team-notice")).toHaveText("Scout was created. Its card appears as soon as the kernel's feed reports it.");
  await expect(form).toHaveCount(0);
  expect(team.creates).toEqual([
    {
      id: "scout",
      display_name: "Scout",
      avatar: { shape: "seahorse", hue: "crew-teal" },
      persona: "Watches the site's uptime and says so plainly.",
      duties: ["Check the site every morning", "Report an outage in the thread"],
      boundaries: ["Never restart anything"],
      model: "claude-sonnet-5",
      permission_mode: "default",
      tool_policy: { allowedTools: ["Read", "Grep"], allowedBashPrefixes: ["curl -sI"], never: ["git_push"] },
      limits: { tokens_per_day: 200000, sessions_at_once: 1 },
      workspaces: ["/srv/repos/site"],
    },
  ]);

  // Not from a local insert: no card until the feed says so (past the store's refetch throttle).
  const cards = grid(page).getByTestId("team-card");
  await page.waitForTimeout(750);
  await expect(cards).toHaveCount(3);
  await expect(card(page, "Scout")).toHaveCount(0);

  const created = team.publishCreated();
  fixture?.appendEvent(team.event("agent_created", { id: created.id, by: "owner", approval_id: null }));
  await expect(cards).toHaveCount(4);
  const scout = card(page, "Scout");
  await expect(scout.getByTestId("team-card-role")).toHaveText("Watches the site's uptime and says so plainly.");
  await expect(scout.getByTestId("team-card-budget")).toHaveText("0 of 200k today");
  await expect(scout.getByTestId("team-card-sessions")).toHaveText("0 of 1 session");
  expect(team.creates).toHaveLength(1);
  expect(await pointer(), "no pointer input").toBe(0);
});

test("D143: with detection, Model, Effort and Workspaces are pickers of what this Mac offers, each keeping Other…; Create sends what was picked", async ({}, testInfo) => {
  const team = teamFixture({ detected: true });
  const page = await openTeam(team);
  await page.getByRole("button", { name: "New crew member" }).click();
  const form = page.getByTestId("team-new");
  const model = form.getByRole("combobox", { name: "Model", exact: true });
  await expect(model.locator("option")).toHaveText(["Pick a model", "Default (recommended) · default", "Sonnet · sonnet", "Haiku · haiku", "Other…"]);
  await model.selectOption("sonnet");
  const effort = form.getByRole("combobox", { name: "Effort", exact: true });
  await expect(effort.locator("option")).toHaveText(["Default", "low", "medium", "high", "max"]);
  await effort.selectOption("high");
  await form.getByRole("checkbox", { name: "studio-sandbox/site · /srv/repos/site" }).check();
  await form.getByRole("textbox", { name: "Id", exact: true }).fill("scout");
  await form.getByRole("textbox", { name: "Name", exact: true }).fill("Scout");
  await screenshots(page, "new-crew-member-pickers", testInfo);
  await form.getByTestId("team-workspaces").scrollIntoViewIfNeeded();
  await screenshots(page, "new-crew-member-workspaces", testInfo);
  await form.getByRole("button", { name: "Create" }).click();
  await expect.poll(() => team.creates.length).toBe(1);
  expect(team.creates[0]).toMatchObject({ model: "sonnet", effort: "high", workspaces: ["/srv/repos/site"] });
});

test("AC9: edit a name by keyboard alone saves once through POST /agents/:id/edit, and the card takes the name from the feed", async () => {
  const team = teamFixture();
  const page = await openTeam(team);
  await expect(grid(page).getByTestId("team-card")).toHaveCount(3);
  const pointer = await countPointer(page);
  const kb = page.keyboard;

  await tabTo(page, card(page, "Mason"), "Mason's card");
  await kb.press("Enter");
  const inspector = page.getByTestId("team-inspector");
  await expect(inspector.getByRole("heading", { name: "Mason", level: 2 })).toBeFocused();
  await tabTo(page, inspector.getByRole("button", { name: "Edit" }), "Edit");
  await kb.press("Enter");
  const form = page.getByRole("form", { name: "Edit Mason" });
  const name = form.getByRole("textbox", { name: "Name" });
  await expect(name).toBeVisible();
  await tabTo(page, name, "the name field");
  await kb.press("ControlOrMeta+A");
  await kb.type("Marlow");
  await expect(name).toHaveValue("Marlow");
  await kb.press("Enter");

  await expect(form).toHaveCount(0);
  expect(team.edits).toEqual([{ id: "mason", body: { version: "v1", changes: { display_name: "Marlow" } } }]);
  await expect(card(page, "Marlow")).toBeVisible();
  await expect(card(page, "Mason")).toHaveCount(0);
  expect(await grid(page).getByTestId("team-card").evaluateAll((els) => els.map((el) => el.getAttribute("data-agent-id")))).toEqual(["wright", "mason", "ada"]);

  // The inspector is back with focus; Escape closes it and gives focus back to the card.
  await expect(inspector.getByRole("heading", { name: "Marlow", level: 2 })).toBeFocused();
  await kb.press("Escape");
  await expect(inspector).toHaveCount(0);
  await expect(card(page, "Marlow")).toBeFocused();
  expect(await pointer(), "no pointer input").toBe(0);
});

test("AC7: Ask Wright to draft it sends the owner's words through POST /ask and opens Chat; nothing is created", async () => {
  const team = teamFixture();
  const page = await openTeam(team);
  const kb = page.keyboard;
  await tabTo(page, page.getByRole("button", { name: "New crew member" }), "New crew member");
  await kb.press("Enter");
  const form = page.getByTestId("team-new");
  await tabTo(page, form.getByRole("textbox", { name: "What should it do?" }), "What should it do?");
  await kb.type("Watch my site's uptime every morning.");
  await tabTo(page, form.getByRole("button", { name: "Ask Wright to draft it" }), "Ask Wright to draft it");
  await kb.press("Enter");

  await expect(page.getByTestId("screen-chat")).toBeVisible();
  expect(await page.evaluate(() => window.location.hash)).toBe("#/chat");
  expect(team.asks).toEqual([
    { text: "Draft a charter for a new crew member, for me to review before anything is created. What it should do, in my words: Watch my site's uptime every morning." },
  ]);
  expect(team.creates).toEqual([]);
  expect(fixture?.requests.filter((r) => r.method === "POST" && r.path === "/agents")).toEqual([]);
});

/** The shell's fixed boxes: the sidebar, the title bar and Wright's card. A document scroll moves all three. */
async function shellBoxes(page: Page): Promise<unknown> {
  return {
    sidebar: await page.getByTestId("sidebar").boundingBox(),
    titlebar: await page.locator(".titlebar").boundingBox(),
    wright: await card(page, "Wright").boundingBox(),
  };
}

/** The document's scroll position (the element the window scrolls). */
function documentScrollTop(page: Page): Promise<number> {
  return page.evaluate(() => document.scrollingElement?.scrollTop ?? -1);
}

test("phase 5 polish: a long inspector scrolls alone; the sidebar, title bar and cards never move", async ({}, testInfo) => {
  const page = await openTeam(teamFixture());
  await expect(grid(page).getByTestId("team-card")).toHaveCount(3);
  await card(page, "Mason").click();
  const inspector = page.getByTestId("team-inspector");
  const heading = inspector.getByRole("heading", { name: "Mason", level: 2 });
  await expect(heading).toBeVisible();
  await expect(inspector.getByTestId("team-insp-memory").getByRole("listitem")).toHaveCount(5);
  await settle(page);

  // Not vacuous: the inspector has well over 100px to scroll inside its pane.
  const overflow = await inspector.evaluate((el) => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }));
  testInfo.annotations.push({ type: "inspector", description: `scrollHeight ${overflow.scrollHeight}, clientHeight ${overflow.clientHeight}` });
  expect(overflow.scrollHeight - overflow.clientHeight, `the inspector overflows its pane (scrollHeight ${overflow.scrollHeight}, clientHeight ${overflow.clientHeight})`).toBeGreaterThanOrEqual(100);

  const before = await shellBoxes(page);
  const inspectorTop = () => inspector.evaluate((el) => el.scrollTop);
  const inspectorLeft = () => inspector.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  const pane = await inspector.boundingBox();
  if (pane === null) throw new Error("the inspector has no box");

  // (a) The wheel over the inspector, well past its end. Wait until it is at its
  // bottom, then wheel again: that extra input at the end is what would spill
  // over to the document.
  await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
  for (let i = 0; i < 8; i += 1) await page.mouse.wheel(0, 500);
  await expect.poll(inspectorLeft, { message: "the wheel scrolled the inspector to its bottom" }).toBeLessThanOrEqual(1);
  for (let i = 0; i < 4; i += 1) await page.mouse.wheel(0, 500);
  await settle(page);
  expect(await inspectorLeft(), "the inspector is still at its bottom").toBeLessThanOrEqual(1);
  expect(await documentScrollTop(page), "the document did not scroll").toBe(0);
  expect(await shellBoxes(page), "the sidebar, title bar and Wright's card stayed put").toEqual(before);

  // (b) Back up, past the top: nothing stays shifted. Wait until it is at its
  // top, then wheel up again, so the input past the top is really sent.
  for (let i = 0; i < 8; i += 1) await page.mouse.wheel(0, -500);
  await expect.poll(inspectorTop, { message: "the inspector is back at its top" }).toBe(0);
  for (let i = 0; i < 4; i += 1) await page.mouse.wheel(0, -500);
  await settle(page);
  expect(await inspectorTop(), "the inspector is still at its top").toBe(0);
  expect(await documentScrollTop(page), "the document did not scroll").toBe(0);
  expect(await shellBoxes(page), "nothing stayed shifted").toEqual(before);

  // (c) By keyboard from the top: reaching Turn off scrolls the inspector, never the document.
  await inspector.evaluate((el) => {
    el.scrollTop = 0;
  });
  await heading.focus();
  const turnOff = inspector.getByRole("button", { name: "Turn off" });
  await tabTo(page, turnOff, "Turn off");
  await expect(turnOff).toBeFocused();
  await settle(page);
  const inView = await turnOff.evaluate((el) => {
    const pane = el.closest('[data-testid="team-inspector"]');
    if (pane === null) return false;
    const r = el.getBoundingClientRect();
    const p = pane.getBoundingClientRect();
    return r.top >= p.top && r.bottom <= p.bottom && r.left >= p.left && r.right <= p.right;
  });
  expect(inView, "Turn off is inside the inspector's visible rect").toBe(true);
  expect(await inspectorTop(), "reaching Turn off scrolled the inspector").toBeGreaterThan(0);
  expect(await documentScrollTop(page), "the document did not scroll").toBe(0);
  expect(await shellBoxes(page), "the sidebar, title bar and Wright's card stayed put").toEqual(before);

  await screenshots(page, "inspector-scrolled", testInfo);
});

test("phase 5 polish: the document never scrolls, on any screen", async () => {
  const page = await openTeam(teamFixture());

  const check = async (what: string): Promise<void> => {
    await settle(page);
    const m = await page.evaluate(() => {
      const box = (el: Element | null) => (el === null ? null : { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight });
      const doc = document.scrollingElement;
      const read = { doc: box(doc), root: box(document.getElementById("root")), win: box(document.querySelector(".window")), scrollY: window.scrollY };
      const main = document.querySelector(".main")?.getBoundingClientRect().height ?? -1;
      window.scrollTo(0, 500);
      const scrolledTo = window.scrollY;
      // Put it back, so each case is measured on its own.
      window.scrollTo(0, 0);
      return { ...read, main, viewport: window.innerHeight, scrolledTo };
    });
    const sizes = `(document scrollHeight ${m.doc?.scrollHeight}, clientHeight ${m.doc?.clientHeight}; .main ${m.main}px in a ${m.viewport}px window)`;
    expect.soft(m.doc?.scrollTop, `${what}: the document's scrollTop is 0 ${sizes}`).toBe(0);
    expect.soft(m.scrollY, `${what}: window.scrollY is 0 ${sizes}`).toBe(0);
    expect.soft(m.doc !== null && m.doc.scrollHeight <= m.doc.clientHeight, `${what}: the document has nothing to scroll ${sizes}`).toBe(true);
    expect.soft(m.scrolledTo, `${what}: window.scrollTo(0, 500) leaves window.scrollY at 0 ${sizes}`).toBe(0);
    for (const [name, el] of [
      ["#root", m.root],
      [".window", m.win],
    ] as const) {
      expect.soft(el?.scrollTop, `${what}: ${name}'s scrollTop is 0`).toBe(0);
      expect.soft(el !== null && el.scrollHeight <= el.clientHeight, `${what}: ${name} has nothing to scroll (scrollHeight ${el?.scrollHeight}, clientHeight ${el?.clientHeight})`).toBe(true);
    }
  };

  // Every screen, not a sample: Settings was left out and its workspaces live region grew the document (live 2026-11-19).
  for (const id of ["chat", "team", "approvals", "sessions", "menubar", "tasks", "automations", "automations/playbooks", "automations/schedules", "automations/history", "memory", "budget", "integrations", "settings", "keymap"]) {
    await page.evaluate((screen) => {
      window.location.hash = `#/${screen}`;
    }, id);
    const part: Record<string, string> = { "automations/playbooks": "playbooks", "automations/schedules": "schedules" };
    await expect(page.getByTestId(id === "automations/history" ? "automations-history" : `screen-${part[id] ?? id}`)).toBeVisible();
    if (id === "team") await expect(grid(page).getByTestId("team-card")).toHaveCount(3);
    await check(id);
  }

  await page.evaluate(() => {
    window.location.hash = "#/team";
  });
  await card(page, "Mason").click();
  const inspector = page.getByTestId("team-inspector");
  await expect(inspector.getByRole("heading", { name: "Mason", level: 2 })).toBeVisible();
  await expect(inspector.getByTestId("team-insp-memory").getByRole("listitem")).toHaveCount(5);
  await check("team with Mason's inspector");

  expect(test.info().errors.length, "every screen's document stayed unscrollable (the soft failures above name each case)").toBe(0);
});

/** Scroll the inspector (only it: the document never moves) so `row` is in the middle of its pane, then let the commit land. */
async function showInInspector(page: Page, row: Locator): Promise<void> {
  await row.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await settle(page);
  expect(await documentScrollTop(page), "the document did not scroll").toBe(0);
}

test("phase 6 item 08 / phase 8 item 20: a crew member's Connectors row shows GitHub connected at Read; None, Read and Write post the owner's set and the row follows the feed", async ({}, testInfo) => {
  const team = teamFixture({ connector: "connected" });
  const page = await openTeam(team);
  await card(page, "Mason").click();
  const inspector = page.getByTestId("team-inspector");
  await expect(inspector.getByRole("heading", { name: "Mason", level: 2 })).toBeVisible();
  const row = inspector.getByTestId("team-insp-connectors");
  await expect(row.getByRole("heading", { level: 3 })).toContainText("Connectors");
  await expect(row.getByText("GitHub", { exact: true })).toBeVisible();
  // The level is read from Mason's detail: its file holds ["github"], which is Read; the other two levels are offered in place.
  await expect(row.getByTestId("team-connector-grant")).toHaveText("Read");
  await expect(row.getByTestId("team-connector-state")).toHaveText("connected");
  await expect(row.getByRole("button", { name: "None" })).toBeVisible();
  await expect(row.getByRole("button", { name: "Write" })).toBeVisible();
  await expect(row.getByRole("button", { name: "Read" })).toHaveCount(0);
  await expect(row.getByTestId("team-connector-write-line")).toHaveCount(0);
  await showInInspector(page, row);
  await screenshots(page, "connectors-connected", testInfo);

  // None: the owner's set, value github:none (never none). The row follows the feed's agent_settings_set.
  await row.getByRole("button", { name: "None" }).click();
  await expect(row.getByTestId("team-connector-grant")).toHaveText("None");
  expect(team.sets).toEqual([{ id: "mason", body: { field: "connectors", value: "github:none" } }]);
  await expect(inspector.getByTestId("team-insp-notice")).toHaveText("GitHub revoked from Mason.");
  await expect(row.getByRole("button", { name: "None" })).toHaveCount(0);

  // Read: value github.
  await row.getByRole("button", { name: "Read" }).click();
  await expect(row.getByTestId("team-connector-grant")).toHaveText("Read");

  // Write: value github:write; the row shows the line about what Write lets the playbooks do.
  await row.getByRole("button", { name: "Write" }).click();
  await expect(row.getByTestId("team-connector-grant")).toHaveText("Write");
  await expect(row.getByTestId("team-connector-write-line")).toHaveText("Write lets this member's live playbooks push and comment on GitHub, each through the approval gate.");
  await expect(row.getByRole("button", { name: "Write" })).toHaveCount(0);
  expect(team.sets).toEqual([
    { id: "mason", body: { field: "connectors", value: "github:none" } },
    { id: "mason", body: { field: "connectors", value: "github" } },
    { id: "mason", body: { field: "connectors", value: "github:write" } },
  ]);
  await showInInspector(page, row);
  await screenshots(page, "connectors-write", testInfo);

  // Wright holds none: its inspector offers Grant GitHub (read) only, and the set goes to /agents/wright/set.
  await card(page, "Wright").click();
  await expect(inspector.getByRole("heading", { name: "Wright", level: 2 })).toBeVisible();
  await expect(row.getByTestId("team-connector-grant")).toHaveText("not granted");
  await expect(row.getByRole("button", { name: "Write" })).toHaveCount(0);
  await row.getByRole("button", { name: "Grant GitHub" }).click();
  await expect(row.getByTestId("team-connector-grant")).toHaveText("granted");
  expect(team.sets[3]).toEqual({ id: "wright", body: { field: "connectors", value: "github" } });
  // Wright's Revoke posts github:none, so the MCP grant Team cannot read is never dropped.
  await row.getByRole("button", { name: "Revoke" }).click();
  await expect(row.getByTestId("team-connector-grant")).toHaveText("not granted");
  expect(team.sets[4]).toEqual({ id: "wright", body: { field: "connectors", value: "github:none" } });
  expect(fixture?.requests.filter((r) => r.path === "/agents/wright"), "Wright's detail is never requested").toEqual([]);
});

test("phase 6 item 08: with GitHub not connected the granted row says so, and a connector_status event refetches GET /connectors", async ({}, testInfo) => {
  const team = teamFixture();
  const page = await openTeam(team);
  await card(page, "Mason").click();
  const inspector = page.getByTestId("team-inspector");
  const row = inspector.getByTestId("team-insp-connectors");
  await expect(row.getByTestId("team-connector-grant")).toHaveText("Read");
  await expect(row.getByTestId("team-connector-state")).toHaveText("not connected");
  await showInInspector(page, row);
  await screenshots(page, "connectors-not-connected", testInfo);

  // The connector changes: the kernel appends connector_status, and the row refetches (past the store's throttle).
  const reads = () => fixture?.requests.filter((r) => r.method === "GET" && r.path === "/connectors").length ?? 0;
  const before = reads();
  expect(before, "GET /connectors was read on mount (non-vacuous)").toBeGreaterThanOrEqual(1);
  team.setConnector("connected");
  fixture?.appendEvent(team.event("connector_status", { connector_id: 1, kind: "github", status: "connected" }));
  await expect(row.getByTestId("team-connector-state")).toHaveText("connected");
  expect(reads()).toBeGreaterThan(before);
});

test("phase 8 item 21b: the owner reads a member's permissions as jobs and grants ClickUp by capability, never seeing a raw tool name above the collapsed section", async ({}, testInfo) => {
  const team = teamFixture({ connector: "connected", tracker: true, clickupHeld: ["clickup_filter_tasks", "clickup_oddity"] });
  const page = await openTeam(team);
  await card(page, "Mason").click();
  const inspector = page.getByTestId("team-inspector");
  await expect(inspector.getByRole("heading", { name: "Mason", level: 2 })).toBeVisible();
  const row = inspector.getByTestId("team-insp-connectors");
  const caps = row.getByTestId("team-connector-mcp-clickup-capabilities");
  const state = (id: string) => caps.getByTestId(`team-connector-mcp-clickup-capabilities-${id}-state`);

  // Capabilities in words, each with its state; the writing ones are marked; the raw per-tool list is not shown.
  for (const capability of CLICKUP_CAPABILITIES) await expect(caps.getByRole("checkbox", { name: capability.label, exact: true })).toBeVisible();
  await expect(state("read")).toHaveText("partly granted (1 of 2)");
  await expect(state("comment")).toHaveText("not granted");
  await expect(state("delete")).toHaveText("not granted");
  await expect(caps.getByTestId("team-connector-mcp-clickup-capabilities-create-changes")).toHaveText("changes things");
  await expect(caps.getByTestId("team-connector-mcp-clickup-capabilities-read-changes")).toHaveCount(0);
  await expect(row.getByTestId("team-connector-mcp-clickup-tools")).toHaveCount(0);
  await expect(caps.getByTestId("team-connector-mcp-clickup-capabilities-other")).toContainText("clickup_oddity");
  // Other tools are listed but folded under a line in words: no raw name shows until the owner opens it (21b Validation 2).
  await expect(caps.getByTestId("team-connector-mcp-clickup-capabilities-other-summary")).toBeVisible();
  await expect(caps.getByTestId("team-connector-mcp-clickup-capabilities-other-summary")).not.toContainText("clickup_");
  await expect(caps.getByText("clickup_oddity", { exact: true })).toBeHidden();
  // A raw name is one expand away.
  await expect(caps.getByText("clickup_get_task", { exact: true })).toBeHidden();
  await caps.getByTestId("team-connector-mcp-clickup-capabilities-read").getByText("Tool names", { exact: true }).click();
  await expect(caps.getByText("clickup_get_task", { exact: true })).toBeVisible();
  await showInInspector(page, row);
  await screenshots(page, "capabilities", testInfo);

  // Tick the partly granted capability: the whole next set is posted, the notice names the capability, the row follows the feed.
  // A click, not `check()`: the box is the feed's to change, so Playwright's own "state changed" test would fail.
  await caps.getByRole("checkbox", { name: "Read tickets", exact: true }).click();
  await expect(inspector.getByTestId("team-insp-notice")).toHaveText("ClickUp: Read tickets granted to Mason.");
  await expect(state("read")).toHaveText("granted");
  expect(team.sets).toEqual([{ id: "mason", body: { field: "connectors", value: "clickup:clickup_filter_tasks,clickup_oddity,clickup_get_task" } }]);
  // A capability tick never grants the other tool or a capability the owner did not tick.
  await expect(state("create")).toHaveText("not granted");
  await expect(state("delete")).toHaveText("not granted");
});
