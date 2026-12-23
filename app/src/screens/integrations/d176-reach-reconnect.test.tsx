// @vitest-environment jsdom
// D176: the GitHub connector says what the owner does on GitHub to reach more repos and to reuse or delete the App a
// Disconnect left. Studio installs nothing and changes no App: every step is a link the owner opens. The pinned parts:
// the Repo policy pane's unreached repos and their links, the Connect sheet's Reconnect (the key file is read once,
// sent once, never shown) and the words naming the App that stays on GitHub.
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ApiRequest, Connector, UnreachedRepo } from "../../api/contract";
import { ok } from "../../store/fake-bridge";
import { appAdvancedUrl, appInstallUrl, installationUrl, permissionWords, reachStepOf } from "./app-setup";
import { INTEGRATIONS_TEST_IDS as IDS } from "./model";
import { unreachedOf } from "./RepoPolicyCard";
import { APP_INSTALLATION, APP_SLUG, appConnector, connector, createKernel, mountScreen, refused, requests, sleep } from "./test-support";
import type { Kernel } from "./test-support";

afterEach(() => cleanup());

const RECONNECT = "POST /connectors/github/app/reconnect";
const POLICIES = "GET /repos/policy";
const LEFT = "loomwright-studio-b92b3c";
/** A distinctive key text: the secrecy pins search for exactly this string. */
const KEY_TEXT = "-----BEGIN RSA PRIVATE KEY-----\nSECRETkeyMATERIAL0123456789\n-----END RSA PRIVATE KEY-----\n";

const UNREACHED: UnreachedRepo[] = [
  { repo: "octo-owner/loomwright", same_account: true },
  { repo: "vendsy/hub", same_account: false },
];

describe("the link builders and the step model", () => {
  it("builds the three GitHub pages from a well-formed slug or id only", () => {
    expect(appInstallUrl(LEFT)).toBe(`https://github.com/apps/${LEFT}/installations/new`);
    expect(appAdvancedUrl(LEFT)).toBe(`https://github.com/settings/apps/${LEFT}/advanced`);
    expect(installationUrl(180170670)).toBe("https://github.com/settings/installations/180170670");
    for (const bad of ["App", "a/b", "", "-x", 7, null, undefined]) {
      expect(appInstallUrl(bad)).toBeUndefined();
      expect(appAdvancedUrl(bad)).toBeUndefined();
    }
    for (const bad of [0, -1, 1.5, "12", null, undefined, Number.NaN]) expect(installationUrl(bad)).toBeUndefined();
  });

  it("words the App's permissions, sorted, dropping anything off shape", () => {
    expect(permissionWords({ pull_requests: "write", administration: "write", metadata: "read", "<b>": "write", ok: "<i>" })).toEqual(["administration: write", "metadata: read", "pull requests: write"]);
    expect(permissionWords(null)).toEqual([]);
    expect(permissionWords(undefined)).toEqual([]);
  });

  it("picks the step from same_account: the installation page, the Advanced and install pages, or the install page", () => {
    const row = appConnector("connected");
    expect(reachStepOf(UNREACHED[0] as UnreachedRepo, row)).toEqual({ kind: "same_account", repo: "octo-owner/loomwright", url: `https://github.com/settings/installations/${APP_INSTALLATION}` });
    expect(reachStepOf({ repo: "octo-owner/x", same_account: true }, appConnector("connected", { installation_id: null }))).toMatchObject({ url: `https://github.com/apps/${APP_SLUG}/installations/new` });
    expect(reachStepOf(UNREACHED[1] as UnreachedRepo, row)).toEqual({
      kind: "other_account",
      repo: "vendsy/hub",
      owner: "vendsy",
      appOwner: "octo-owner",
      appPublic: null,
      advancedUrl: `https://github.com/settings/apps/${APP_SLUG}/advanced`,
      installUrl: `https://github.com/apps/${APP_SLUG}/installations/new`,
    });
    expect(reachStepOf({ repo: "a/b", same_account: null }, row)).toEqual({ kind: "unknown", repo: "a/b", installUrl: `https://github.com/apps/${APP_SLUG}/installations/new` });
  });

  it("reads the kernel's unreached defensively", () => {
    expect(unreachedOf(undefined)).toEqual([]);
    expect(unreachedOf("x")).toEqual([]);
    expect(unreachedOf([{ repo: "a/b", same_account: true }, { repo: "bad", same_account: true }, { repo: "c/d", same_account: "yes" }, null, { repo: "e/f", same_account: null }])).toEqual([
      { repo: "a/b", same_account: true },
      { repo: "e/f", same_account: null },
    ]);
  });
});

async function startWith(row: Connector, unreached: unknown = UNREACHED): Promise<Kernel> {
  const kernel = createKernel({ connectors: () => ok({ connectors: [row], mcp_connections: [] }) });
  // "absent": a kernel from before D176, whose answer has no `unreached`.
  kernel.fake.route(POLICIES, () => ok(unreached === "absent" ? { repos: [] } : { repos: [], unreached }));
  await mountScreen(kernel);
  return kernel;
}

describe("Repo policy lists the saved workspaces' repos the App can't reach", () => {
  it("gives each its next step; the links open only GitHub's own pages and nothing is written", async () => {
    const full = { administration: "write", contents: "write", metadata: "read", pull_requests: "write" };
    const kernel = await startWith(appConnector("connected", { permissions: full }));
    fireEvent.click(screen.getByTestId(IDS.rowPolicy));
    const reach = await screen.findByTestId(IDS.reach);
    expect(reach.textContent).toContain("2 saved workspaces' repos the App can't reach");
    expect(reach.textContent).toContain("Studio never installs the App or changes it");
    const items = within(reach).getAllByTestId(IDS.reachItem);
    expect(items.map((i) => i.getAttribute("data-kind"))).toEqual(["same_account", "other_account"]);

    const same = items[0] as HTMLElement;
    fireEvent.click(within(same).getByTestId(IDS.reachConfigure));
    const other = items[1] as HTMLElement;
    expect(other.textContent).toContain("vendsy is another account");
    expect(other.textContent).toContain("Studio created this App private");
    expect(other.textContent).toContain("An owner of vendsy approves the install");
    expect(within(other).getByTestId(IDS.reachAccess).textContent).toContain("administration: write, contents: write, metadata: read, pull requests: write");
    fireEvent.click(within(other).getByTestId(IDS.reachAdvanced));
    fireEvent.click(within(other).getByTestId(IDS.reachInstall));
    await waitFor(() =>
      expect(kernel.opened).toEqual([
        `https://github.com/settings/installations/${APP_INSTALLATION}`,
        `https://github.com/settings/apps/${APP_SLUG}/advanced`,
        `https://github.com/apps/${APP_SLUG}/installations/new`,
      ]),
    );
    // Only reads: no request but GETs went to the kernel.
    expect(kernel.fake.requests.map((r) => r.req.method).filter((m) => m !== "GET")).toEqual([]);
  });

  it("D177: once GitHub says the App is public, another account's step is the install alone, with Refresh after", async () => {
    expect(reachStepOf(UNREACHED[1] as UnreachedRepo, appConnector("connected", { app_public: true }))).toMatchObject({ kind: "other_account", appPublic: true });
    expect(reachStepOf(UNREACHED[1] as UnreachedRepo, appConnector("connected", { app_public: false }))).toMatchObject({ appPublic: false });
    const kernel = await startWith(appConnector("connected", { app_public: true }));
    fireEvent.click(screen.getByTestId(IDS.rowPolicy));
    const reach = await screen.findByTestId(IDS.reach);
    const other = within(reach).getAllByTestId(IDS.reachItem)[1] as HTMLElement;
    expect(within(other).getByTestId(IDS.reachPublic).textContent).toContain("The App is public, so vendsy can install it");
    expect(other.textContent).not.toContain("private");
    expect(other.textContent).not.toContain("Make public");
    expect(other.textContent).toContain('pick vendsy, then hub under "Only select repositories"');
    expect(other.textContent).toContain("come back to Studio. It reads GitHub again");
    expect(within(other).queryByTestId(IDS.reachAdvanced)).toBeNull();
    fireEvent.click(within(other).getByTestId(IDS.reachInstall));
    await waitFor(() => expect(kernel.opened).toEqual([`https://github.com/apps/${APP_SLUG}/installations/new`]));
  });

  it("D177: a private App says so plainly, and keeps both steps", async () => {
    await startWith(appConnector("connected", { app_public: false }));
    fireEvent.click(screen.getByTestId(IDS.rowPolicy));
    const reach = await screen.findByTestId(IDS.reach);
    const other = within(reach).getAllByTestId(IDS.reachItem)[1] as HTMLElement;
    expect(other.textContent).toContain("The App is private");
    expect(within(other).getByTestId(IDS.reachAdvanced)).toBeTruthy();
    expect(screen.queryByTestId(IDS.reachPublic)).toBeNull();
  });

  it("shows nothing extra when every saved workspace is reached, or the kernel sends no unreached", async () => {
    await startWith(appConnector("connected"), "absent");
    fireEvent.click(screen.getByTestId(IDS.rowPolicy));
    await screen.findByTestId(IDS.policyEmpty);
    expect(screen.queryByTestId(IDS.reach)).toBeNull();
  });
});

/** Chooses `text` as the key file on the reconnect form. */
function chooseFile(text: string, size?: number): void {
  const input = screen.getByTestId(IDS.reconnectFile) as HTMLInputElement;
  const file = new File([text], "loomwright-studio.private-key.pem", { type: "application/x-pem-file" });
  if (size !== undefined) Object.defineProperty(file, "size", { value: size });
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  fireEvent.change(input);
}

describe("Connect offers to reconnect the App a Disconnect left on GitHub", () => {
  const left = (): Connector => connector("disconnected", { method: "app", app_slug: null, installation_id: null, previous_app_slug: LEFT, previous_app_reconnectable: true });

  it("an App Studio cannot reconnect (its id unknown) is named for deletion, with no Reconnect offered", async () => {
    await startWith({ ...left(), previous_app_reconnectable: false });
    const note = screen.getByTestId(IDS.emptyLeftApp);
    expect(note.textContent).toContain(`${LEFT}, the App you disconnected, is still on GitHub. Studio can't reconnect it`);
    expect(note.textContent).not.toContain("offers to reconnect");
    fireEvent.click(screen.getByTestId(IDS.emptyConnect));
    await screen.findByTestId(IDS.choiceApp);
    expect(screen.queryByTestId(IDS.choiceReconnect)).toBeNull();
    expect(screen.getByTestId(IDS.choiceApp).textContent).toContain("Install GitHub App");
  });

  it("the empty pane names the App still on GitHub and links its page", async () => {
    const kernel = await startWith(left());
    const note = screen.getByTestId(IDS.emptyLeftApp);
    expect(note.textContent).toContain(`${LEFT}, the App you disconnected, is still on GitHub`);
    fireEvent.click(within(note).getByRole("link"));
    await waitFor(() => expect(kernel.opened).toEqual([`https://github.com/settings/apps/${LEFT}`]));
  });

  it("the choice puts Reconnect first and says a new App is created otherwise", async () => {
    await startWith(left());
    fireEvent.click(screen.getByTestId(IDS.emptyConnect));
    const option = await screen.findByTestId(IDS.choiceReconnect);
    expect(option.textContent).toContain(`Reconnect ${LEFT}`);
    expect(document.activeElement).toBe(option);
    const app = screen.getByTestId(IDS.choiceApp);
    expect(app.textContent).toContain("Set up a new GitHub App");
    expect(app.textContent).toContain(`This creates a new App; ${LEFT} stays on GitHub until you delete it there.`);
  });

  it("without a previous App the choice is as before", async () => {
    await startWith(connector("disconnected"));
    fireEvent.click(screen.getByTestId(IDS.emptyConnect));
    await screen.findByTestId(IDS.choiceApp);
    expect(screen.queryByTestId(IDS.choiceReconnect)).toBeNull();
    expect(screen.getByTestId(IDS.choiceApp).textContent).toContain("Install GitHub App");
    expect(screen.queryByTestId(IDS.emptyLeftApp)).toBeNull();
  });

  it("sends the chosen key file's text once, clears the choice, and closes on the kernel's yes", async () => {
    let row: Connector = left();
    const kernel = createKernel({ connectors: () => ok({ connectors: [row], mcp_connections: [] }) });
    kernel.fake.route(RECONNECT, () => {
      row = appConnector("connected", { app_slug: LEFT });
      return ok({ connector: row });
    });
    await mountScreen(kernel);
    fireEvent.click(screen.getByTestId(IDS.emptyConnect));
    fireEvent.click(await screen.findByTestId(IDS.choiceReconnect));
    const form = screen.getByTestId(IDS.reconnect);
    expect(form.textContent).toContain("Generate a private key");
    const submit = screen.getByTestId(IDS.reconnectSubmit) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    chooseFile(KEY_TEXT);
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(screen.queryByTestId(IDS.reconnect)).toBeNull());
    const sent = requests(kernel, RECONNECT);
    expect(sent).toHaveLength(1);
    expect((sent[0] as ApiRequest).body).toEqual({ key: KEY_TEXT });
    // The key never reaches the page.
    expect(document.body.innerHTML.includes("SECRETkeyMATERIAL")).toBe(false);
  });

  it("a refusal shows the kernel's sentence; app_not_installed adds the install page", async () => {
    const kernel = createKernel({ connectors: () => ok({ connectors: [left()], mcp_connections: [] }) });
    kernel.fake.route(RECONNECT, () => refused(422, { error: "app_not_installed", message: "the App is not installed anywhere; install it on GitHub, then reconnect" }));
    await mountScreen(kernel);
    fireEvent.click(screen.getByTestId(IDS.emptyConnect));
    fireEvent.click(await screen.findByTestId(IDS.choiceReconnect));
    chooseFile(KEY_TEXT);
    fireEvent.click(screen.getByTestId(IDS.reconnectSubmit));
    const error = await screen.findByTestId(IDS.reconnectError);
    expect(error.textContent).toContain("not installed anywhere");
    fireEvent.click(within(error).getByTestId(IDS.reconnectInstall));
    await waitFor(() => expect(kernel.opened).toEqual([`https://github.com/apps/${LEFT}/installations/new`]));
    // The choice was cleared, so a retry needs the file again.
    expect((screen.getByTestId(IDS.reconnectSubmit) as HTMLButtonElement).disabled).toBe(true);
    expect(document.body.innerHTML.includes("SECRETkeyMATERIAL")).toBe(false);
  });

  it("a file too big to be a key is never read or sent", async () => {
    const kernel = createKernel({ connectors: () => ok({ connectors: [left()], mcp_connections: [] }) });
    kernel.fake.route(RECONNECT, () => ok({ connector: appConnector("connected") }));
    await mountScreen(kernel);
    fireEvent.click(screen.getByTestId(IDS.emptyConnect));
    fireEvent.click(await screen.findByTestId(IDS.choiceReconnect));
    chooseFile(KEY_TEXT, 20 * 1024);
    fireEvent.click(screen.getByTestId(IDS.reconnectSubmit));
    expect((await screen.findByTestId(IDS.reconnectError)).textContent).toContain("too big");
    await sleep(20);
    expect(requests(kernel, RECONNECT)).toHaveLength(0);
  });

  it("Back returns to the choice", async () => {
    await startWith(left());
    fireEvent.click(screen.getByTestId(IDS.emptyConnect));
    fireEvent.click(await screen.findByTestId(IDS.choiceReconnect));
    fireEvent.click(screen.getByTestId(IDS.reconnectBack));
    expect(await screen.findByTestId(IDS.choiceReconnect)).toBeTruthy();
  });
});

describe("Disconnect says the App stays on GitHub", () => {
  it("names the App, says Connect can reconnect it, and links its page", async () => {
    await startWith(appConnector("connected"));
    fireEvent.click(screen.getByTestId(IDS.disconnect));
    const words = await screen.findByTestId(IDS.appConfirm);
    expect(words.textContent).toContain(`Disconnect only forgets the key: ${APP_SLUG} stays on GitHub, and Connect can reconnect it later instead of creating another App.`);
    expect(screen.getByTestId(IDS.appConfirmApps)).toBeTruthy();
  });
});

describe("the App card names the App and links its rename on GitHub", () => {
  it("shows the current slug and opens the App's page", async () => {
    const kernel = await startWith(appConnector("connected", { app_slug: "lw-studio" }));
    expect(screen.getByTestId(IDS.appName).textContent).toBe("lw-studio");
    fireEvent.click(screen.getByTestId(IDS.appRename));
    await waitFor(() => expect(kernel.opened).toEqual(["https://github.com/settings/apps/lw-studio"]));
  });
});
