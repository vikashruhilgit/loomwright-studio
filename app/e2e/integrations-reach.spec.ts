// The GitHub App's reach on the Connectors screen, in the built app against the fixture kernel: the GitHub card's repo
// list with its Refresh and the App's installation actions, and the Repo policy pane reading the same reach. The case
// it pins is the owner's: the App is installed on one more repo on GitHub, the owner comes back to Studio, and the Repo
// policy pane shows that repo reached without a trip to the GitHub card (one refresh of the installation, shared by both
// panes). Run `npm run build` first.
//
// `shell.openExternal` is replaced in the main process before any click, so no run opens a real browser.
//
// Screenshots: with `REACH_EVIDENCE=<dir>` they are written there (the PR's before/after evidence); otherwise to
// Playwright's per-test output dir. The spec asserts behaviour, never pixels.
//
// `cd app && npm run build && REACH_EVIDENCE=../docs/evidence/connectors-reach npx playwright test e2e/integrations-reach.spec.ts --workers=1`
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { ElectronApplication, Page, TestInfo } from "@playwright/test";
import type { Connector, ConnectorReposResponse, ConnectorsResponse, RepoPoliciesResponse, RepoPolicy } from "../src/api/contract";
import { launchApp } from "./electron-harness";
import { startFixtureKernel } from "./fixture-kernel";
import type { FixtureKernel } from "./fixture-kernel";
import { ACCOUNT, APP_INSTALLATION, APP_SLUG, appConnectorRow, integrationsFixture } from "./fixtures/integrations";

const SHOT_SIZE = { width: 1280, height: 900 } as const;
/** The saved workspace's repo on the owner's own account the App does not reach until the owner adds it on GitHub. */
const NEW_REPO = `${ACCOUNT}/studio`;
/** A saved workspace's repo on another account. */
const OTHER_REPO = "acme-fixture/hub";
const START_REPOS = [`${ACCOUNT}/site`, `${ACCOUNT}/notes-cli`] as const;

let fixture: FixtureKernel | undefined;
let app: ElectronApplication | undefined;

test.afterEach(async () => {
  await app?.close();
  app = undefined;
  await fixture?.close();
  fixture = undefined;
});

/** A reached repo nothing has been recorded for, as `GET /repos/policy` answers it. */
function untouched(repo: string): RepoPolicy {
  return { repo, kind: null, required_reviews: null, trust_unprotected: false, detected: null, proposal: null, set_by: null, set_at: null } as RepoPolicy;
}

/** The kernel's reach: the stored list changes only when `?refresh=1` re-reads GitHub, as in `connector.ts`'s `refreshRepos`. */
function reachKernel() {
  let installed = false;
  // D185: what the App holds on GitHub, and what the kernel last read of it (it follows on a refresh).
  let held = appConnectorRow("app-connected").permissions;
  let permissions = held;
  let stored: string[] = [...START_REPOS];
  let verifiedAt = new Date(Date.now() - 2 * 3_600_000).toISOString();
  let expiresAt = appConnectorRow("app-connected").expires_at;
  const row = (): Connector => ({ ...appConnectorRow("app-connected"), expires_at: expiresAt, app_public: true, permissions, reachable_repos: [...stored], verified_at: verifiedAt });
  const refreshes: number[] = [];
  return {
    /** The owner installed the App on `NEW_REPO` on GitHub: the next refresh reads it. */
    install(): void {
      installed = true;
    },
    /** The App holds `next` on GitHub; `read` is whether the kernel has already read it. */
    hold(next: Connector["permissions"], read: boolean): void {
      held = next;
      if (read) permissions = next;
    },
    /** The kernel sends `at` as the row's expiry. */
    expiry(at: string): void {
      expiresAt = at;
    },
    refreshes,
    routes: {
      "GET /connectors": () => ({ status: 200, body: { connectors: [row()], mcp_connections: [] } satisfies ConnectorsResponse }),
      "GET /connectors/github/repos": (req: { readonly query: Readonly<Record<string, string>> }) => {
        if (req.query.refresh === "1") {
          refreshes.push(Date.now());
          stored = installed ? [...START_REPOS, NEW_REPO] : [...START_REPOS];
          verifiedAt = new Date().toISOString();
          permissions = held;
        }
        return { status: 200, body: { repos: [...stored], verified_at: verifiedAt } satisfies ConnectorReposResponse };
      },
      "GET /repos/policy": () => {
        const reached = new Set(stored);
        const unreached = [NEW_REPO, OTHER_REPO].filter((repo) => !reached.has(repo)).map((repo) => ({ repo, same_account: repo.startsWith(`${ACCOUNT}/`) }));
        return { status: 200, body: { repos: [...stored].sort().map(untouched), unreached } satisfies RepoPoliciesResponse };
      },
    },
  };
}

async function open(prepare?: (kernel: ReturnType<typeof reachKernel>) => void): Promise<{ readonly page: Page; readonly kernel: ReturnType<typeof reachKernel> }> {
  const fx = integrationsFixture({ connector: "app-connected" });
  const kernel = reachKernel();
  prepare?.(kernel);
  fixture = await startFixtureKernel({ ...fx.options, routes: { ...fx.options.routes, ...kernel.routes } });
  fx.attach(fixture);
  app = await launchApp(fixture.env);
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { __opened?: string[] };
    g.__opened = [];
    shell.openExternal = (url: string): Promise<void> => {
      g.__opened?.push(url);
      return Promise.resolve();
    };
  });
  const page = await app.firstWindow();
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await app.evaluate(({ BrowserWindow }, size) => {
    for (const win of BrowserWindow.getAllWindows()) win.setContentSize(size.width, size.height);
  }, SHOT_SIZE);
  await page.evaluate(() => {
    window.location.hash = "#/integrations";
  });
  await expect(page.getByTestId("screen-integrations")).toBeVisible();
  return { page, kernel };
}

async function opened(): Promise<string[]> {
  if (app === undefined) throw new Error("no app is running");
  return app.evaluate(() => (globalThis as unknown as { __opened?: string[] }).__opened ?? []);
}

async function shoot(page: Page, name: string, testInfo: TestInfo): Promise<void> {
  const dir = process.env.REACH_EVIDENCE === undefined ? testInfo.outputDir : resolve(process.env.REACH_EVIDENCE);
  mkdirSync(dir, { recursive: true });
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await page.screenshot({ path: join(dir, `${name}.png`) });
}

test("the GitHub card's repo list: a visible Refresh, and the installation actions beside it", async ({}, testInfo) => {
  const { page, kernel } = await open();
  const heading = page.getByTestId("integrations-repos-heading");
  await heading.scrollIntoViewIfNeeded();
  await page.getByTestId("integrations-repos").scrollIntoViewIfNeeded();
  await shoot(page, "github-card-repos", testInfo);

  const refresh = page.getByTestId("integrations-refresh");
  await expect(refresh).toHaveAttribute("data-variant", "secondary");
  await refresh.click();
  await expect.poll(() => kernel.refreshes.length).toBeGreaterThan(0);

  await page.getByTestId("integrations-app-manage").click();
  await page.getByTestId("integrations-app-install-other").click();
  await expect.poll(opened).toEqual([`https://github.com/settings/installations/${APP_INSTALLATION}`, `https://github.com/apps/${APP_SLUG}/installations/new`]);
});

test("Repo policy reads the same reach: after an install on GitHub, coming back to Studio shows the new repo", async ({}, testInfo) => {
  const { page, kernel } = await open();
  await page.getByTestId("integrations-row-policy").click();
  await expect(page.getByTestId("integrations-policy-chip")).toHaveCount(START_REPOS.length);
  await expect(page.locator(`[data-testid="integrations-reach-item"][data-repo="${NEW_REPO}"]`)).toBeVisible();
  await shoot(page, "repo-policy-before-install", testInfo);

  // The owner adds the repo on GitHub (the installation link), then comes back to the window.
  await page.locator(`[data-testid="integrations-reach-item"][data-repo="${NEW_REPO}"] a`).click();
  kernel.install();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));

  await expect(page.locator(`[data-testid="integrations-policy-chip"][data-repo="${NEW_REPO}"]`)).toBeVisible();
  await expect(page.locator(`[data-testid="integrations-reach-item"][data-repo="${NEW_REPO}"]`)).toHaveCount(0);
  await shoot(page, "repo-policy-after-install-reach", testInfo);
  await page.getByRole("heading", { name: "Repo policy" }).scrollIntoViewIfNeeded();
  await shoot(page, "repo-policy-after-install", testInfo);

  // Its own Refresh re-reads GitHub, the same call as the GitHub card's.
  const before = kernel.refreshes.length;
  await page.getByTestId("integrations-policy-refresh").click();
  await expect.poll(() => kernel.refreshes.length).toBe(before + 1);
});

test("D185: an App holding more than Studio needs says so in one line with a link to the App; once it is cut on GitHub, coming back clears the line", async ({}, testInfo) => {
  const needed = appConnectorRow("app-connected").permissions;
  const { page, kernel } = await open((k) => k.hold({ ...needed, administration: "write", secrets: "write", statuses: "write", workflows: "write" }, true));
  const extra = page.getByTestId("integrations-app-extra");
  await expect(extra).toContainText("This App holds more than Studio needs");
  await expect(page.getByTestId("integrations-status"), "it works as it is").toContainText("connected");
  await expect(page.getByTestId("integrations-upgrade")).toHaveCount(0);
  await extra.scrollIntoViewIfNeeded();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await shoot(page, `github-card-holds-more-${colorScheme}`, testInfo);
  }

  await page.getByTestId("integrations-app-extra-link").click();
  await expect.poll(opened).toEqual([`https://github.com/settings/apps/${APP_SLUG}`]);
  kernel.hold(needed, false);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(extra).toHaveCount(0);
  await expect(page.getByTestId("integrations-permissions").getByRole("listitem")).toHaveCount(Object.keys(needed ?? {}).length);
});

test("an App connection shows no expiry date, only that its token renews, even when the kernel sends an old date", async ({}, testInfo) => {
  // The date the owner saw on 2026-12-24, weeks past, on a connection that worked.
  const { page } = await open((k) => k.expiry("2026-11-09T14:07:17.000Z"));
  const access = page.getByTestId("integrations-app-access");
  await expect(access).toBeVisible();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await shoot(page, `github-card-access-token-${colorScheme}`, testInfo);
  }
  await expect(access).toHaveText("lasts about an hourrenews automatically");
  await expect(page.getByTestId("integrations-status")).toContainText("connected");
});
