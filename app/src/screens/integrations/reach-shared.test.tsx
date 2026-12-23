// @vitest-environment jsdom
// The GitHub connector's reach is one thing on the screen: the GitHub card's repo list and the Repo policy pane read
// it, and one re-read (`GET /connectors/github/repos?refresh=1`) serves both. The kernel's `GET /repos/policy` answers
// from the reach it stored, which only that re-read changes and which writes no event, so the case pinned here is the
// owner's: they install the App on one more repo on GitHub, come back to Studio, and Repo policy shows it without a trip
// to the GitHub card. Also pinned: the card's Refresh is a visible control, and the installation actions sit with the list.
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
const chips = (): string[] => screen.queryAllByTestId(IDS.policyChip).map((chip) => chip.getAttribute("data-repo") ?? "");
const focusWindow = (): void => {
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
};

describe("the GitHub card's repo list", () => {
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

describe("Repo policy reads the same reach", () => {
  it("opening it re-reads the reach from GitHub, then the policies", async () => {
    const { kernel, install } = await reachKernel(appConnector("connected"));
    install();
    expect(refreshes(kernel)).toBe(0);
    fireEvent.click(screen.getByTestId(IDS.rowPolicy));
    await waitFor(() => expect(chips()).toEqual([...START, NEW_REPO].sort()));
    expect(refreshes(kernel)).toBe(1);
    expect(screen.queryByTestId(IDS.reach)).toBeNull();
  });

  it("after an install link, coming back to the window shows the new repo, in both panes", async () => {
    const { kernel, install } = await reachKernel(appConnector("connected"));
    fireEvent.click(screen.getByTestId(IDS.rowPolicy));
    await waitFor(() => expect(chips()).toEqual([...START].sort()));
    const reach = await screen.findByTestId(IDS.reach);
    // A focus straight after the open's re-read, with no link opened, asks GitHub nothing.
    focusWindow();
    expect(refreshes(kernel)).toBe(1);

    fireEvent.click(within(reach).getByTestId(IDS.reachConfigure));
    install();
    focusWindow();
    await waitFor(() => expect(chips()).toEqual([...START, NEW_REPO].sort()));
    expect(refreshes(kernel)).toBe(2);
    expect(screen.queryByTestId(IDS.reach)).toBeNull();

    // The GitHub card shows the same list, with no Refresh pressed there.
    fireEvent.click(screen.getByTestId(IDS.listRow));
    await waitFor(() => expect(within(screen.getByTestId(IDS.repos)).getByText(NEW_REPO)).toBeTruthy());
    expect(refreshes(kernel)).toBe(2);
  });

  it("has its own Refresh, the same re-read as the GitHub card's", async () => {
    const { kernel, install } = await reachKernel(appConnector("connected"));
    fireEvent.click(screen.getByTestId(IDS.rowPolicy));
    await waitFor(() => expect(refreshes(kernel)).toBe(1));
    install();
    const refresh = await screen.findByTestId(IDS.policyRefresh);
    expect(refresh.getAttribute("data-variant")).toBe("secondary");
    fireEvent.click(refresh);
    await waitFor(() => expect(chips()).toContain(NEW_REPO));
    expect(refreshes(kernel)).toBe(2);
  });

  it("re-reads nothing on its own when GitHub was read moments ago", async () => {
    const kernel = createKernel({ connectors: () => ok({ connectors: [appConnector("connected", { verified_at: new Date().toISOString() })], mcp_connections: [] }) });
    kernel.fake.route(POLICIES, () => ok({ repos: [], unreached: [] }));
    await mountScreen(kernel);
    focusWindow();
    fireEvent.click(screen.getByTestId(IDS.rowPolicy));
    await screen.findByTestId(IDS.policyEmpty);
    expect(refreshes(kernel)).toBe(0);
  });

  it("re-reads nothing on its own while the connection is not in use (a revoked App, an expired token)", async () => {
    for (const row of [appConnector("rejected"), connector("expired")]) {
      const { kernel } = await reachKernel(row);
      fireEvent.click(screen.getByTestId(IDS.rowPolicy));
      await screen.findByTestId(IDS.policy);
      focusWindow();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(refreshes(kernel)).toBe(0);
      cleanup();
    }
  });
});
