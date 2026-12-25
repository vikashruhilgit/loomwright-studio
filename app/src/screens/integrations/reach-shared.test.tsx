// @vitest-environment jsdom
// GitHub's repos follow GitHub: one re-read (`GET /connectors/github/repos?refresh=1`) serves the pane's repo list and its
// merge rules. The kernel's `GET /repos/policy` answers from the reach it stored, which only that re-read changes and which
// writes no event, so the case pinned here is the owner's: they install the App on one more repo on GitHub, come back to
// Studio, and it is there. Also pinned: Refresh is a visible control, and the installation actions sit with the list.
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Connector, UnreachedRepo } from "../../api/contract";
import { ok } from "../../store/fake-bridge";
import { INTEGRATIONS_TEST_IDS as IDS } from "./model";
import { APP_INSTALLATION, APP_SLUG, appConnector, connector, createKernel, mountScreen, requests } from "./test-support";
import type { Kernel } from "./test-support";

afterEach(() => cleanup());

const REPOS = "GET /connectors/github/repos";
const POLICIES = "GET /repos/policy";
const START = ["octo-owner/site", "octo-owner/docs"];
const NEW_REPO = "octo-owner/studio";

/** A kernel whose stored reach changes only on `?refresh=1`, after the owner `install`s on GitHub, as `connector.ts` does. */
async function reachKernel(row: Connector): Promise<{ readonly kernel: Kernel; readonly install: () => void }> {
  let installed = false;
  let stored = [...START];
  // The kernel read the reach a while ago (`verified_at`, written only with the list); a re-read dates it now.
  let verifiedAt = new Date(Date.now() - 2 * 3_600_000).toISOString();
  const kernel = createKernel({
    connectors: () => ok({ connectors: [{ ...row, reachable_repos: [...stored], verified_at: verifiedAt }], mcp_connections: [] }),
    repos: (req) => {
      if (req.query?.refresh === "1") {
        stored = installed ? [...START, NEW_REPO] : [...START];
        verifiedAt = new Date().toISOString();
      }
      return ok({ repos: [...stored], verified_at: verifiedAt });
    },
  });
  kernel.fake.route(POLICIES, () => {
    const unreached: UnreachedRepo[] = stored.includes(NEW_REPO) ? [] : [{ repo: NEW_REPO, same_account: true }];
    const repos = [...stored].sort().map((repo) => ({ repo, kind: null, required_reviews: null, trust_unprotected: false, detected: null, proposal: null, set_by: null, set_at: null }));
    return ok({ repos, unreached });
  });
  await mountScreen(kernel);
  return {
    kernel,
    install: () => {
      installed = true;
    },
  };
}

const refreshes = (kernel: Kernel): number => requests(kernel, REPOS).filter((req) => req.query?.refresh === "1").length;
const rules = (): string[] => screen.queryAllByTestId(IDS.policyCard).filter((line) => line.getAttribute("data-state") !== "unknown").map((line) => line.getAttribute("data-repo") ?? "");
const focusWindow = (): void => {
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
};

describe("the repo list's actions", () => {
  it("has a Refresh drawn like Studio's other Refresh buttons", async () => {
    await reachKernel(appConnector("connected"));
    const refresh = screen.getByTestId(IDS.refresh);
    expect(refresh.getAttribute("data-variant")).toBe("secondary");
    expect(refresh.textContent).toBe("Refresh");
  });

  it("puts the App's installation actions with the list: this account's installation, and another account for a public App", async () => {
    const { kernel } = await reachKernel(appConnector("connected", { app_public: true }));
    fireEvent.click(screen.getByTestId(IDS.appManage));
    fireEvent.click(screen.getByTestId(IDS.appInstallOther));
    await waitFor(() => expect(kernel.opened).toEqual([`https://github.com/settings/installations/${APP_INSTALLATION}`, `https://github.com/apps/${APP_SLUG}/installations/new`]));
    // Links only: nothing was written.
    expect(kernel.fake.requests.map((r) => r.req.method).filter((m) => m !== "GET")).toEqual([]);
  });

  it("offers another account only when GitHub says the App is public (a private App installs only on its owner's account)", async () => {
    await reachKernel(appConnector("connected", { app_public: false }));
    expect(screen.getByTestId(IDS.appManage)).toBeTruthy();
    expect(screen.queryByTestId(IDS.appInstallOther)).toBeNull();
  });
});

describe("the repos follow GitHub", () => {
  it("opening the pane re-reads the reach from GitHub, then the rules", async () => {
    const { kernel } = await reachKernel(appConnector("connected"));
    await waitFor(() => expect(refreshes(kernel)).toBe(1));
    await waitFor(() => expect(rules()).toEqual(START));
    // Leaving the pane and coming back moments later asks GitHub nothing.
    fireEvent.click(screen.getByTestId(IDS.rowJira));
    fireEvent.click(screen.getByTestId(IDS.listRow));
    await waitFor(() => expect(rules()).toEqual(START));
    expect(refreshes(kernel)).toBe(1);
  });

  it("after an install link, coming back to the window shows the new repo with its rule not set", async () => {
    const { kernel, install } = await reachKernel(appConnector("connected"));
    const reach = await screen.findByTestId(IDS.reach);
    await waitFor(() => expect(refreshes(kernel)).toBe(1));
    // A focus straight after the open's re-read, with no link opened, asks GitHub nothing.
    focusWindow();
    expect(refreshes(kernel)).toBe(1);

    fireEvent.click(within(reach).getByTestId(IDS.reachConfigure));
    install();
    focusWindow();
    await waitFor(() => expect(rules()).toEqual([...START, NEW_REPO]));
    expect(refreshes(kernel)).toBe(2);
    expect(screen.queryByTestId(IDS.reach)).toBeNull();
    const added = screen.getAllByTestId(IDS.policyCard).find((line) => line.getAttribute("data-repo") === NEW_REPO) as HTMLElement;
    expect(within(added).getByTestId(IDS.policyNone).textContent).toBe("Not set");
  });

  it("Refresh is the same re-read, and shows the new repo", async () => {
    const { kernel, install } = await reachKernel(appConnector("connected"));
    await waitFor(() => expect(refreshes(kernel)).toBe(1));
    await waitFor(() => expect(screen.getByTestId(IDS.refresh).getAttribute("aria-busy")).not.toBe("true"));
    install();
    fireEvent.click(screen.getByTestId(IDS.refresh));
    await waitFor(() => expect(rules()).toContain(NEW_REPO));
    expect(refreshes(kernel)).toBe(2);
  });

  it("re-reads nothing on its own when GitHub was read moments ago", async () => {
    const kernel = createKernel({ connectors: () => ok({ connectors: [appConnector("connected", { verified_at: new Date().toISOString() })], mcp_connections: [] }) });
    kernel.fake.route(POLICIES, () => ok({ repos: [], unreached: [] }));
    await mountScreen(kernel);
    focusWindow();
    await screen.findByTestId(IDS.repos);
    expect(refreshes(kernel)).toBe(0);
  });

  it("re-reads nothing on its own while the connection is not in use (a revoked App, an expired token)", async () => {
    for (const row of [appConnector("rejected"), connector("expired")]) {
      const { kernel } = await reachKernel(row);
      focusWindow();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(refreshes(kernel)).toBe(0);
      cleanup();
    }
  });
});
