// @vitest-environment jsdom
// The Integrations screen (phase 6 item 11, AC1, AC5-AC8 and AC13) against a
// scripted bridge (`fake-bridge.ts`): the empty state for each way of having
// no token, the connected / expiring / expired detail, Refresh, the Disconnect
// confirm, `connector_status` refetches (last answer kept, a stale answer
// dropped), the unreachable state, the Replace token path and the ⌘K commands.
// The Connect sheet's own behaviour and the token-secrecy pins are in
// `connect-sheet.test.tsx`.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Connector } from "../../api/contract";
import { ok } from "../../store/fake-bridge";
import { INTEGRATIONS_OWNER } from "./commands";
import { IntegrationsView } from "./IntegrationsView";
import { APP_PERMISSIONS_NEEDED, APP_PERMISSIONS_TEXT, INTEGRATIONS_TEST_IDS as IDS } from "./model";
import {
  APP_INSTALLATION,
  APP_SLUG,
  MASON,
  PIM,
  TOKEN,
  UNREACHABLE,
  WRIGHT,
  agent,
  appConnector,
  connector,
  createKernel,
  deferred,
  emit,
  mountScreen,
  refused,
  requests,
  sleep,
  startScreen,
} from "./test-support";
import type { Kernel } from "./test-support";

afterEach(() => {
  cleanup();
});

const rowWords = (): string | null => screen.getByTestId(IDS.listMeta).textContent;
const withRows = (...rows: Connector[]): Kernel["connectors"] => () => ok({ connectors: rows });
const daysFromNow = (days: number): string => new Date(Date.now() + days * 86_400_000).toISOString();

// ---- AC1: the empty state ------------------------------------------------------------------------

describe("the empty state", () => {
  it.each([
    ["no row", []],
    ["only a disconnected row", [connector("disconnected")]],
    ["only a rejected row", [connector("rejected")]],
  ] as const)("%s: what it gives, what to know, Connect GitHub, and a 'Not connected' list row", async (_name, rows) => {
    await startScreen({ connectors: withRows(...rows) });
    const empty = screen.getByTestId(IDS.empty);
    expect(within(empty).getByRole("heading", { level: 2 }).textContent).toBe("Connect GitHub");
    expect(empty.textContent).toContain("Nobody can use it until you say who. Everyone starts with nothing.");
    expect(empty.textContent).toContain("Studio works fine without it.");
    expect(within(empty).getByRole("button", { name: "Connect GitHub" })).toBeTruthy();
    expect(rowWords()?.startsWith("Not connected")).toBe(true);
    // Not the detail: no Replace, no Disconnect, no permissions.
    expect(screen.queryByTestId(IDS.replace)).toBeNull();
    expect(screen.queryByTestId(IDS.disconnect)).toBeNull();
    expect(screen.queryByTestId(IDS.permissions)).toBeNull();
  });

  it("a rejected row carries the last-token-was-refused note in the list row; a disconnected one does not", async () => {
    await startScreen({ connectors: withRows(connector("rejected")) });
    expect(rowWords()).toBe("Not connected · the last token was refused");
    cleanup();
    await startScreen({ connectors: withRows(connector("disconnected")) });
    expect(rowWords()).toBe("Not connected");
  });

  it("the Connect GitHub button opens the choice, and Paste a token opens the sheet in connect mode", async () => {
    await startScreen({ connectors: withRows() });
    fireEvent.click(screen.getByTestId(IDS.emptyConnect));
    expect(screen.getByTestId(IDS.choice).getAttribute("data-mode")).toBe("connect");
    fireEvent.click(screen.getByTestId(IDS.choiceToken));
    const sheet = screen.getByTestId(IDS.sheet);
    expect(sheet.getAttribute("data-mode")).toBe("connect");
    expect(sheet.textContent).not.toContain("The current token stays in use");
  });

  it("before the first answer nothing is claimed: a loading detail, not the empty state", async () => {
    const held = deferred<ReturnType<typeof ok>>();
    const kernel = createKernel({ connectors: () => held.promise });
    render(<IntegrationsView api={kernel.fake.bridge} registry={kernel.registry} />);
    expect(screen.getByTestId(IDS.loading)).toBeTruthy();
    expect(screen.queryByTestId(IDS.empty)).toBeNull();
    expect(rowWords()).toBe("Checking…");
    await act(async () => held.resolve(ok({ connectors: [] })));
    await waitFor(() => expect(screen.getByTestId(IDS.empty)).toBeTruthy());
  });
});

const repoNames = (): (string | undefined)[] => screen.queryAllByTestId(IDS.policyCard).map((line) => line.querySelector("b")?.textContent ?? undefined);
const level = (name: string, option: string) => within(screen.getByRole("radiogroup", { name: `GitHub level for ${name}` })).getByRole("radio", { name: option }) as HTMLInputElement;

// ---- AC5: the connected detail ---------------------------------------------------------------------------

describe("the connected detail", () => {
  it("says who can use it, lists the repos, and keeps the account, the permissions and the sign-in under Details", async () => {
    await startScreen();
    expect(rowWords()).toBe("Mason can use it");
    await waitFor(() => expect(screen.getByTestId(IDS.say).textContent).toContain("Connected. Mason can use it"));
    expect(repoNames()).toEqual(["octo-owner/site", "octo-owner/docs"]);
    const details = screen.getByTestId(IDS.details) as HTMLDetailsElement;
    expect(details.open).toBe(false);
    for (const id of [IDS.status, IDS.account, IDS.expires, IDS.permissions, IDS.replace, IDS.switchToApp]) expect(within(details).getByTestId(id)).toBeTruthy();
    expect(screen.getByTestId(IDS.status).textContent).toMatch(/^Working · checked /);
    expect(screen.getByTestId(IDS.account).textContent).toBe("octo-owner");
    expect(screen.getByTestId(IDS.expires).textContent).toContain("88 days left");
    const permissions = within(screen.getByTestId(IDS.permissions)).getAllByRole("listitem");
    expect(permissions.map((li) => li.textContent)).toEqual(["Metadata: Read-only", "Contents: Read-only", "Pull requests: Read-only"]);
  });

  it("renders every GitHub-sourced string as text, never as markup", async () => {
    const hostile = connector("connected", {
      account_login: "<img src=x onerror=alert(1)>",
      permissions: { "<b>pull_requests</b>": "read" },
      reachable_repos: ["<script>alert(1)</script>/repo"],
    });
    await startScreen({ connectors: withRows(hostile) });
    expect(screen.getByTestId(IDS.account).textContent).toBe("<img src=x onerror=alert(1)>");
    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelector("script")).toBeNull();
    expect(repoNames()[0]).toBe("<script>alert(1)</script>/repo");
  });

  it("Refresh reads GET /connectors/github/repos?refresh=1 once and renders the repos it answers", async () => {
    const kernel = await startScreen({ repos: () => ok({ repos: ["octo-owner/site", "octo-owner/docs", "octo-owner/new"], verified_at: new Date().toISOString() }) });
    expect(requests(kernel, "GET /connectors/github/repos")).toHaveLength(0);
    fireEvent.click(screen.getByTestId(IDS.refresh));
    await waitFor(() => expect(repoNames()).toHaveLength(3));
    expect(requests(kernel, "GET /connectors/github/repos")).toEqual([{ method: "GET", path: "/connectors/github/repos", query: { refresh: "1" } }]);
    expect(repoNames()).toContain("octo-owner/new");
  });

  it("a refused Refresh leaves the list as it was and says why", async () => {
    await startScreen({ repos: () => refused(502, { error: "github_unreachable", message: "GitHub did not answer" }) });
    fireEvent.click(screen.getByTestId(IDS.refresh));
    const notice = await screen.findByTestId(IDS.notice);
    expect(notice.textContent).toBe("Couldn't read the repos again, so this is the list from before.");
    expect(notice.getAttribute("role")).toBe("alert");
    expect(repoNames()).toHaveLength(2);
  });

  it("a connectors answer that lands after a refresh replaces the refreshed list with the kernel's copy", async () => {
    const kernel = await startScreen({ repos: () => ok({ repos: ["a/one"], verified_at: null }) });
    fireEvent.click(screen.getByTestId(IDS.refresh));
    await waitFor(() => expect(repoNames()).toHaveLength(1));
    kernel.connectors = withRows(connector("connected", { reachable_repos: ["b/one", "b/two", "b/three", "b/four"] }));
    emit(kernel, "connector_status");
    await waitFor(() => expect(repoNames()).toHaveLength(4));
  });

  it("a connectors answer read before a refresh and landing after it does not take the refreshed list back", async () => {
    const before = connector("connected", { reachable_repos: ["a/one"], verified_at: new Date(Date.now() - 60_000).toISOString() });
    const kernel = await startScreen({ connectors: withRows(before), repos: () => ok({ repos: ["a/one", "a/two"], verified_at: new Date().toISOString() }) });
    await waitFor(() => expect(kernel.fake.listenerCount()).toBeGreaterThan(0));
    // The kernel reads its row before the refresh; the answer is on its way until `land`.
    let land = (): void => undefined;
    const asked = requests(kernel, "GET /connectors").length;
    kernel.connectors = () => new Promise((resolve) => (land = () => resolve(ok({ connectors: [before] }))));
    emit(kernel, "connector_status");
    await waitFor(() => expect(requests(kernel, "GET /connectors")).toHaveLength(asked + 1));

    fireEvent.click(screen.getByTestId(IDS.refresh));
    await waitFor(() => expect(repoNames()).toEqual(["a/one", "a/two"]));
    await act(async () => land());
    expect(repoNames()).toEqual(["a/one", "a/two"]);

    // The kernel's own newer read of GitHub still wins.
    kernel.connectors = withRows(connector("connected", { reachable_repos: ["a/three"], verified_at: new Date(Date.now() + 1_000).toISOString() }));
    emit(kernel, "connector_status");
    await waitFor(() => expect(repoNames()).toEqual(["a/three"]));
  });
});

describe("the expiring and expired variants", () => {
  it("expiring: the band says when it ends and what stops, with Renew as the primary button", async () => {
    await startScreen({ connectors: withRows(connector("expiring", { expires_at: daysFromNow(8) })) });
    expect(rowWords()).toBe("Sign-in ends in 8 days");
    const band = screen.getByTestId(IDS.inBand);
    expect(band.getAttribute("role")).toBe("status");
    expect(band.textContent).toMatch(/^This sign-in ends in 8 days, on .+\. After that nobody can use GitHub, and playbooks that need it wait\.Renew$/);
    expect(screen.getByTestId(IDS.say).getAttribute("data-tone")).toBe("ok");
    expect(screen.getByTestId(IDS.replace).getAttribute("data-variant")).toBe("primary");
  });

  it("expired: an alert, the levels kept and locked, and Renew as the primary button", async () => {
    await startScreen({ connectors: withRows(connector("expired", { expires_at: daysFromNow(-2) })) });
    expect(rowWords()).toBe("Needs reconnecting");
    expect(screen.getByTestId(IDS.expires).textContent).toContain("expired 2 days ago");
    expect(screen.getByTestId(IDS.status).textContent).toMatch(/^Ended · checked /);
    await waitFor(() => expect(screen.getByTestId(IDS.say).textContent).toContain("Not working until you reconnectMason can't use GitHub until then."));
    expect(level("Mason", "Read").checked).toBe(true);
    expect(level("Mason", "Read").disabled).toBe(true);
    const band = screen.getByTestId(IDS.inBand);
    expect(band.getAttribute("role")).toBe("alert");
    expect(band.textContent).toContain("This sign-in ended on");
    expect(screen.getByTestId(IDS.replace).getAttribute("data-variant")).toBe("primary");
  });

  it("connected: Replace token is the secondary button, with no in-band warning", async () => {
    await startScreen();
    expect(screen.getByTestId(IDS.replace).getAttribute("data-variant")).toBe("secondary");
    expect(screen.queryByTestId(IDS.inBand)).toBeNull();
  });
});

describe("sparse rows", () => {
  it("no account, no permissions, no repos and no expiry read as such, never as null or blank", async () => {
    await startScreen({ connectors: withRows(connector("connected", { account_login: null, permissions: {}, reachable_repos: [], expires_at: null })) });
    expect(rowWords()).toBe("Mason can use it");
    expect(screen.getByTestId(IDS.account).textContent).toBe("unknown");
    expect(screen.getByTestId(IDS.expires).textContent).toBe("No expiry");
    expect(screen.queryByTestId(IDS.permissions)).toBeNull();
    expect(screen.getByText("GitHub reported no permissions.")).toBeTruthy();
    expect(screen.queryByTestId(IDS.repos)).toBeNull();
    expect(screen.getByText("GitHub lets Studio reach no repos yet.")).toBeTruthy();
  });

  it("an expired row with no expiry date still says it expired", async () => {
    await startScreen({ connectors: withRows(connector("expired", { expires_at: null })) });
    expect(screen.getByTestId(IDS.inBand).textContent).toContain("This sign-in has ended.");
  });

  it("a roster that failed to read is said so, never as 'nobody can use it'", async () => {
    const kernel = createKernel();
    kernel.fake.route("GET /agents", () => refused(500, { error: "internal" }));
    await mountScreen(kernel);
    await waitFor(() => expect(screen.getByTestId(IDS.say).textContent).toBe("ConnectedCouldn't read the team, so the levels can't be shown."));
    expect(screen.queryByTestId(IDS.levels)).toBeNull();
  });
});

// ---- AC6: Disconnect asks first --------------------------------------------------------------------------------

describe("Disconnect", () => {
  it("opens a confirm and makes no request; Cancel and Escape close it with none", async () => {
    const kernel = await startScreen();
    fireEvent.click(screen.getByTestId(IDS.disconnect));
    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByRole("heading", { name: "Disconnect GitHub?" })).toBeTruthy();
    expect(requests(kernel, "POST /connectors/github/disconnect")).toHaveLength(0);

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();

    fireEvent.click(screen.getByTestId(IDS.disconnect));
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(requests(kernel, "POST /connectors/github/disconnect")).toHaveLength(0);
  });

  it("confirming makes exactly one POST, then the screen reads 'not connected' and focus lands on the connector row", async () => {
    const kernel = await startScreen();
    kernel.disconnect = () => {
      kernel.connectors = withRows(connector("disconnected"));
      return ok({ connector: connector("disconnected") });
    };
    fireEvent.click(screen.getByTestId(IDS.disconnect));
    const confirm = within(screen.getByRole("alertdialog")).getByRole("button", { name: "Disconnect" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.getByTestId(IDS.empty)).toBeTruthy());
    expect(requests(kernel, "POST /connectors/github/disconnect")).toEqual([{ method: "POST", path: "/connectors/github/disconnect" }]);
    expect(rowWords()).toBe("Not connected");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId(IDS.listRow)));
  });

  it("says who loses it, that the levels are cleared, and what waits", async () => {
    await startScreen();
    await waitFor(() => expect(screen.getByTestId(IDS.say).textContent).toContain("Mason"));
    fireEvent.click(screen.getByTestId(IDS.disconnect));
    const text = screen.getByRole("alertdialog").textContent;
    expect(text).toContain("Mason can't use it any more, and every level is cleared. Playbooks that need GitHub wait until you connect it again.");
    expect(text).toContain("This removes the token from this Mac.");
  });

  it("closes by itself if the token goes away while it is open", async () => {
    const kernel = await startScreen();
    fireEvent.click(screen.getByTestId(IDS.disconnect));
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    kernel.connectors = withRows(connector("disconnected"));
    emit(kernel, "connector_status");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(requests(kernel, "POST /connectors/github/disconnect")).toHaveLength(0);
  });

  it("a refused disconnect closes the confirm, keeps the detail and says why", async () => {
    await startScreen({ disconnect: () => refused(500, { error: "keychain_failed", message: "the Keychain refused" }) });
    fireEvent.click(screen.getByTestId(IDS.disconnect));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Disconnect" }));
    const notice = await screen.findByTestId(IDS.notice);
    expect(notice.textContent).toBe("Something failed inside the kernel, so Studio can't tell if that worked. Look at the connection here before you press it again.");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByTestId(IDS.replace)).toBeTruthy();
  });
});

// ---- AC7: live updates --------------------------------------------------------------------------------------------

describe("live updates", () => {
  it("refetches GET /connectors on a connector_status event, and on no other", async () => {
    const kernel = await startScreen();
    expect(requests(kernel, "GET /connectors")).toHaveLength(1);
    kernel.connectors = withRows(connector("expired", { expires_at: daysFromNow(-1) }));
    emit(kernel, "session_started");
    emit(kernel, "agent_updated");
    await sleep(400);
    expect(requests(kernel, "GET /connectors")).toHaveLength(1);
    expect(rowWords()).toBe("Mason can use it");

    emit(kernel, "connector_status");
    await waitFor(() => expect(rowWords()).toBe("Needs reconnecting"));
    expect(requests(kernel, "GET /connectors")).toHaveLength(2);
  });

  it("keeps the last answer on screen while the refetch is in flight (no loading flash)", async () => {
    const kernel = await startScreen();
    const slow = deferred<ReturnType<typeof ok>>();
    kernel.connectors = () => slow.promise;
    emit(kernel, "connector_status");
    await waitFor(() => expect(requests(kernel, "GET /connectors")).toHaveLength(2));
    // The request is out and unanswered: the detail is still the connected one.
    expect(screen.queryByTestId(IDS.loading)).toBeNull();
    expect(rowWords()).toBe("Mason can use it");
    expect(screen.getByTestId(IDS.permissions)).toBeTruthy();
    await act(async () => slow.resolve(ok({ connectors: [connector("expiring", { expires_at: daysFromNow(5) })] })));
    await waitFor(() => expect(rowWords()).toBe("Sign-in ends in 5 days"));
  });

  it("drops an answer older than the latest request", async () => {
    const kernel = await startScreen();
    const oldAnswer = deferred<ReturnType<typeof ok>>();
    kernel.connectors = () => oldAnswer.promise;
    emit(kernel, "connector_status");
    await waitFor(() => expect(requests(kernel, "GET /connectors")).toHaveLength(2));

    kernel.connectors = withRows(connector("expiring", { expires_at: daysFromNow(3) }));
    emit(kernel, "connector_status");
    await waitFor(() => expect(rowWords()).toBe("Sign-in ends in 3 days"));

    // The slow first answer finally lands: it is older than the latest request and changes nothing.
    await act(async () => oldAnswer.resolve(ok({ connectors: [] })));
    await sleep(20);
    expect(rowWords()).toBe("Sign-in ends in 3 days");
    expect(screen.queryByTestId(IDS.empty)).toBeNull();
  });

  it("status 0 with a connection is the kernel-unreachable state, never 'not connected'", async () => {
    await startScreen({ connectors: () => UNREACHABLE });
    expect(screen.getByTestId(IDS.band).textContent).toContain("Couldn't reach the kernel.");
    expect(screen.getByTestId(IDS.band).getAttribute("role")).toBe("alert");
    expect(rowWords()).toBe("Can't check right now");
    expect(document.body.textContent).not.toMatch(/Connect GitHub|Nothing connected/);
    expect(screen.queryByTestId(IDS.empty)).toBeNull();
    expect(screen.queryByRole("button", { name: "Connect GitHub" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Status unknown" })).toBeTruthy();
  });

  it("a failed IPC call is a read error in plain words, not 'not connected'", async () => {
    await startScreen({
      connectors: () => {
        throw new Error("ipc closed");
      },
    });
    expect(screen.getByTestId(IDS.readError).textContent).toBe("Couldn't read the connectors: Studio couldn't ask the kernel.");
    expect(rowWords()).toBe("Can't check right now");
    expect(screen.queryByTestId(IDS.empty)).toBeNull();
    expect(screen.getByRole("heading", { name: "Status unknown" })).toBeTruthy();
  });

  it("from the empty state, an unreachable kernel leaves Connect GitHub shown but off", async () => {
    const kernel = await startScreen({ connectors: withRows() });
    kernel.connectors = () => UNREACHABLE;
    emit(kernel, "connector_status");
    await waitFor(() => expect(screen.getByTestId(IDS.band)).toBeTruthy());
    expect((screen.getByTestId(IDS.emptyConnect) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId(IDS.emptyConnect));
    expect(screen.queryByTestId(IDS.sheet)).toBeNull();
  });

  it("unreachable after a good answer keeps that detail, with every write disabled", async () => {
    const kernel = await startScreen();
    kernel.connectors = () => UNREACHABLE;
    emit(kernel, "connector_status");
    await waitFor(() => expect(screen.getByTestId(IDS.band)).toBeTruthy());
    expect(rowWords()).toBe("Can't check right now");
    expect(screen.getByTestId(IDS.status).textContent).toContain("Unknown while the kernel is unreachable");
    for (const id of [IDS.replace, IDS.disconnect, IDS.refresh]) expect((screen.getByTestId(id) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId(IDS.account).textContent).toBe("octo-owner");
  });

  it("while the shell shows its band (the store was live and lost its feed), the last row stays as unreachable with writes off and no band of its own; it lifts when live again", async () => {
    const kernel = await startScreen();
    expect(rowWords()).toBe("Mason can use it");
    act(() => kernel.fake.emit({ type: "heartbeat", latest_id: 0 }));
    act(() => kernel.fake.emit({ type: "closed", code: 1006, reason: "" }));
    // The read never failed (no refetch): the screen folds the shared contract's `offline` into its view once.
    await waitFor(() => expect(rowWords()).toBe("Can't check right now"));
    expect(screen.queryByTestId(IDS.band)).toBeNull();
    expect(screen.getByTestId(IDS.status).textContent).toContain("Unknown while the kernel is unreachable");
    expect(screen.getByTestId(IDS.account).textContent).toBe("octo-owner");
    for (const id of [IDS.replace, IDS.disconnect, IDS.refresh]) {
      const button = screen.getByTestId(id) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(button.title).toBe("Needs the kernel");
    }
    // The store reconnects (the fake bridge answers the retry): the fold lifts and the last `ok` read shows again.
    await waitFor(() => expect(kernel.fake.subscribeCalls.length).toBeGreaterThan(1), { timeout: 3_000 });
    act(() => kernel.fake.emit({ type: "heartbeat", latest_id: 0 }));
    await waitFor(() => expect(rowWords()).toBe("Mason can use it"));
    for (const id of [IDS.replace, IDS.disconnect, IDS.refresh]) expect((screen.getByTestId(id) as HTMLButtonElement).disabled).toBe(false);
  });

  it("a refused read says so, keeps the last answer, and is not 'not connected'", async () => {
    const kernel = await startScreen();
    kernel.connectors = () => refused(500, { error: "connector_failed", message: "the connector could not answer" });
    emit(kernel, "connector_status");
    const alert = await screen.findByTestId(IDS.readError);
    expect(alert.textContent).toBe("Couldn't read the connectors: something failed inside the kernel.");
    expect(rowWords()).toBe("Mason can use it");
  });
});

// ---- AC13: Replace token ------------------------------------------------------------------------------------------------

describe("Replace token", () => {
  it.each([["connected"], ["expiring"], ["expired"]] as const)("a %s row has the button, which opens the sheet in replace mode", async (status) => {
    await startScreen({ connectors: withRows(connector(status)) });
    fireEvent.click(screen.getByTestId(IDS.replace));
    const sheet = screen.getByTestId(IDS.sheet);
    expect(sheet.getAttribute("data-mode")).toBe("replace");
    expect(sheet.textContent).toContain(status === "expired" ? "The new token replaces the expired one once it passes the check." : "The current token stays in use until the new one passes the check.");
  });

  it("is absent from the empty state", async () => {
    await startScreen({ connectors: withRows() });
    expect(screen.queryByTestId(IDS.replace)).toBeNull();
  });

  it("posts the new token to the same route, and a refusal leaves the current row rendered unchanged", async () => {
    const kernel = await startScreen({ token: () => refused(422, { error: "token_write_scoped", message: "write", connector: {}, write_permissions: [{ permission: "pull_requests", level: "write" }] }) });
    await waitFor(() => expect(screen.getByTestId(IDS.detail).textContent).not.toContain("Checking…"));
    const before = screen.getByTestId(IDS.detail).textContent;
    fireEvent.click(screen.getByTestId(IDS.replace));
    fireEvent.change(screen.getByTestId(IDS.sheetToken), { target: { value: TOKEN } });
    fireEvent.click(screen.getByTestId(IDS.sheetDeclare));
    fireEvent.click(screen.getByTestId(IDS.sheetConnect));
    await screen.findByTestId(IDS.sheetError);
    expect(requests(kernel, "POST /connectors/github/token")).toEqual([{ method: "POST", path: "/connectors/github/token", body: { token: TOKEN, declared_read_only: true } }]);
    expect(screen.getByTestId(IDS.detail).textContent).toBe(before);
    expect(rowWords()).toBe("Mason can use it");
    // The sheet is still the replace one.
    expect(screen.getByTestId(IDS.sheet).getAttribute("data-mode")).toBe("replace");
  });

  it("a replace the kernel takes closes the sheet and re-reads the row, with focus back on Replace token", async () => {
    const kernel = await startScreen();
    kernel.token = () => {
      kernel.connectors = withRows(connector("connected", { account_login: "new-owner" }));
      return ok({ connector: connector("connected", { account_login: "new-owner" }) });
    };
    // As a keyboard user reaches it: the button holds focus when it is pressed.
    screen.getByTestId(IDS.replace).focus();
    fireEvent.click(screen.getByTestId(IDS.replace));
    fireEvent.change(screen.getByTestId(IDS.sheetToken), { target: { value: TOKEN } });
    fireEvent.click(screen.getByTestId(IDS.sheetDeclare));
    fireEvent.click(screen.getByTestId(IDS.sheetConnect));
    await waitFor(() => expect(screen.queryByTestId(IDS.sheet)).toBeNull());
    await waitFor(() => expect(screen.getByTestId(IDS.account).textContent).toBe("new-owner"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId(IDS.replace)));
  });
});

// ---- AC8: ⌘K commands ----------------------------------------------------------------------------------------------------------------

describe("the ⌘K commands", () => {
  const owned = (kernel: Kernel): string[] => kernel.registry.list().filter((c) => c.owner === INTEGRATIONS_OWNER).map((c) => c.id);
  const command = (kernel: Kernel, id: string) => {
    const found = kernel.registry.get(id);
    if (found === undefined) throw new Error(`no command ${id}`);
    return found;
  };

  it("registers Connect GitHub, Disconnect GitHub, Refresh reachable repos, Switch GitHub to the GitHub App, Connect Jira, Connect ClickUp, Connect Slack, Connect Gmail, Connect Google Calendar and Choose who approves a merge under owner integrations, and unregisters them on unmount", async () => {
    const kernel = await startScreen();
    expect(owned(kernel)).toEqual([
      "integrations.connect-github",
      "integrations.disconnect-github",
      "integrations.refresh-repos",
      "integrations.switch-to-app",
      "integrations.connect-jira",
      "integrations.connect-clickup",
      "integrations.connect-slack",
      "integrations.connect-gmail",
      "integrations.connect-yahoo",
      "integrations.connect-google-calendar",
      "integrations.merge-rules",
    ]);
    expect(kernel.registry.list().map((c) => c.title)).toEqual([
      "Connect GitHub",
      "Disconnect GitHub",
      "Refresh reachable repos",
      "Switch GitHub to the GitHub App",
      "Connect Jira",
      "Connect ClickUp",
      "Connect Slack",
      "Connect Gmail",
      "Connect Yahoo Mail",
      "Connect Google Calendar",
      "Choose who approves a merge",
    ]);
    cleanup();
    expect(owned(kernel)).toEqual([]);
  });

  it.each([
    ["no row", [], { connect: true, disconnect: false, refresh: false }],
    ["a rejected row", [connector("rejected")], { connect: true, disconnect: false, refresh: false }],
    ["a disconnected row", [connector("disconnected")], { connect: true, disconnect: false, refresh: false }],
    ["connected", [connector("connected")], { connect: true, disconnect: true, refresh: true }],
    ["expiring", [connector("expiring")], { connect: true, disconnect: true, refresh: true }],
    // Expired too, as the detail pane's Refresh button (off only while offline).
    ["expired", [connector("expired")], { connect: true, disconnect: true, refresh: true }],
  ] as const)("with %s: enabled follows the state", async (_name, rows, want) => {
    const kernel = await startScreen({ connectors: withRows(...rows) });
    expect(command(kernel, "integrations.connect-github").enabled?.()).toBe(want.connect);
    expect(command(kernel, "integrations.disconnect-github").enabled?.()).toBe(want.disconnect);
    expect(command(kernel, "integrations.refresh-repos").enabled?.()).toBe(want.refresh);
  });

  it("while the kernel is unreachable every command is disabled, and they follow the state as it changes", async () => {
    const kernel = await startScreen();
    expect(command(kernel, "integrations.disconnect-github").enabled?.()).toBe(true);
    kernel.connectors = () => UNREACHABLE;
    emit(kernel, "connector_status");
    await waitFor(() => expect(command(kernel, "integrations.connect-github").enabled?.()).toBe(false));
    expect(command(kernel, "integrations.disconnect-github").enabled?.()).toBe(false);
    expect(command(kernel, "integrations.refresh-repos").enabled?.()).toBe(false);
    expect(command(kernel, "integrations.switch-to-app").enabled?.()).toBe(false);
  });

  it("Connect GitHub opens the choice with no token, and the replace sheet when one exists", async () => {
    const kernel = await startScreen({ connectors: withRows() });
    act(() => void command(kernel, "integrations.connect-github").run());
    expect(screen.getByTestId(IDS.choice).getAttribute("data-mode")).toBe("connect");
    fireEvent.click(screen.getByTestId(IDS.choiceToken));
    expect(screen.getByTestId(IDS.sheet).getAttribute("data-mode")).toBe("connect");
    cleanup();

    const withToken = await startScreen();
    act(() => void command(withToken, "integrations.connect-github").run());
    expect(screen.getByTestId(IDS.sheet).getAttribute("data-mode")).toBe("replace");
  });

  it("Disconnect GitHub opens the same confirm as the button (no request until confirmed)", async () => {
    const kernel = await startScreen();
    act(() => void command(kernel, "integrations.disconnect-github").run());
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(requests(kernel, "POST /connectors/github/disconnect")).toHaveLength(0);
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(requests(kernel, "POST /connectors/github/disconnect")).toHaveLength(1));
  });

  it("Refresh reachable repos runs the same route as the Refresh button", async () => {
    const kernel = await startScreen({ repos: () => ok({ repos: ["x/one"], verified_at: null }) });
    await act(async () => {
      await command(kernel, "integrations.refresh-repos").run();
    });
    expect(requests(kernel, "GET /connectors/github/repos")).toEqual([{ method: "GET", path: "/connectors/github/repos", query: { refresh: "1" } }]);
    expect(repoNames()).toHaveLength(1);
  });
});

// ---- AC8: keyboard alone --------------------------------------------------------------------------------------------------------------------

describe("keyboard", () => {
  it("every control is a real button or radio in the tab order: Disconnect, the levels, Refresh, then what is under Details", async () => {
    await startScreen();
    await waitFor(() => expect(screen.getByTestId(IDS.levels)).toBeTruthy());
    const pane = screen.getByTestId(IDS.detail);
    const order = [...pane.querySelectorAll("button, input, summary")].map((el) => el.getAttribute("data-testid") ?? el.tagName);
    expect(order.filter((id, at) => order.indexOf(id) === at)).toEqual([IDS.disconnect, IDS.levelChoice, IDS.refresh, "SUMMARY", IDS.replace, IDS.switchToApp]);
    for (const el of pane.querySelectorAll("button, input")) expect(el.getAttribute("tabindex")).not.toBe("-1");
  });

  it("the Disconnect confirm is reached, cancelled and re-opened without a pointer, with focus returning to the opener", async () => {
    await startScreen();
    const disconnect = screen.getByTestId(IDS.disconnect);
    disconnect.focus();
    fireEvent.click(disconnect);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(disconnect));
  });
});

// ---- Mount ------------------------------------------------------------------------------------------------------------------------------------

describe("mounting", () => {
  it("fetches GET /connectors once on mount and GET /agents for the grant, and nothing is written", async () => {
    const kernel = createKernel();
    await mountScreen(kernel);
    expect(requests(kernel, "GET /connectors")).toHaveLength(1);
    await waitFor(() => expect(requests(kernel, "GET /agents").length).toBeGreaterThan(0));
    expect(kernel.fake.requests.filter((r) => r.req.method !== "GET")).toEqual([]);
  });
});

// ---- The GitHub App (GitHub App 4): detail pane, disconnect, ⌘K ------------------------------------------------

describe("a connected GitHub App's detail pane", () => {
  // An App can write (D39); this one holds less than Studio asks for, so no "holds more" line (D185).
  const appRows = withRows(appConnector("connected", { reachable_repos: ["octo-owner/site", "octo-owner/docs"], permissions: { metadata: "read", contents: "write", pull_requests: "write" } }));

  it("shows the permissions as GitHub reported them, the session's one-hour pass, the App, its installation and a sign-in that renews by itself", async () => {
    await startScreen({ connectors: appRows });
    expect(rowWords()).toBe("Mason can use it");
    const region = screen.getByRole("region", { name: "GitHub allows it to" });
    expect(region.textContent).toContain("As GitHub reports it, read ");
    expect(region.textContent).not.toMatch(/declared by you/i);
    expect(within(screen.getByTestId(IDS.permissions)).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Metadata: Read-only", "Contents: Read and write", "Pull requests: Read and write"]);
    expect(screen.getByTestId(IDS.appSessionScope).textContent).toContain("a one-hour pass for Pull requests, Contents, Issues and Checks only");
    expect(screen.getByTestId(IDS.appName).textContent).toBe(APP_SLUG);
    expect(screen.getByTestId(IDS.appInstallation).textContent).toBe(String(APP_INSTALLATION));
    expect(screen.getByTestId(IDS.appKey).textContent).toBe("Kept in this Mac's Keychain and never shown. Renews by itself.");
    expect(screen.getByTestId(IDS.status).textContent).toMatch(/^Working · checked /);
    expect(screen.getByTestId(IDS.account).textContent).toBe("octo-owner");
  });

  it("never shows a date for an App's token, whatever the row carries, while a really expired personal token shows its own", async () => {
    const past = daysFromNow(-45);
    await startScreen({ connectors: withRows(appConnector("connected", { expires_at: past })) });
    expect(screen.getByTestId(IDS.appAccess).textContent).toBe(" Renews by itself.");
    expect(screen.getByTestId(IDS.detail).textContent).not.toMatch(/expire/i);
    cleanup();
    await startScreen({ connectors: withRows(connector("expired", { expires_at: past })) });
    expect(screen.getByTestId(IDS.inBand).textContent).toMatch(/^This sign-in ended on \d/);
  });

  it("lists exactly the row's reachable_repos one line each", async () => {
    await startScreen({ connectors: appRows });
    expect(repoNames()).toHaveLength(2);
    expect(repoNames()).toEqual(["octo-owner/site", "octo-owner/docs"]);
  });

  it("has no Replace token and no expiry band, only Disconnect", async () => {
    await startScreen({ connectors: appRows });
    expect(screen.queryByTestId(IDS.replace)).toBeNull();
    expect(screen.queryByTestId(IDS.inBand)).toBeNull();
    expect(screen.queryByTestId(IDS.expires)).toBeNull();
    expect(screen.getByTestId(IDS.disconnect)).toBeTruthy();
    expect(screen.queryByTestId(IDS.appSetUpAgain)).toBeNull();
  });

  it("shows a write-level App permission as Read and write, with no alert and no read-only claim (D39)", async () => {
    await startScreen({ connectors: withRows(appConnector("connected", { permissions: { metadata: "read", contents: "write", workflows: "write" } })) });
    const region = screen.getByRole("region", { name: "GitHub allows it to" });
    expect(within(region).queryByRole("alert")).toBeNull();
    expect(region.textContent).not.toMatch(/read-only access|above Read|refuses/i);
    expect(within(screen.getByTestId(IDS.permissions)).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Metadata: Read-only", "Contents: Read and write", "Workflows: Read and write"]);
  });

  it("says so in one line, with a link to the App on GitHub, only when the App holds more than Studio needs (D185)", async () => {
    const kernel = await startScreen({ connectors: withRows(appConnector("connected", { permissions: { ...APP_PERMISSIONS_NEEDED, administration: "write", secrets: "write" } })) });
    const line = screen.getByTestId(IDS.appExtra).textContent ?? "";
    expect(line).toContain("holds more than Studio needs");
    expect(line).toContain(APP_PERMISSIONS_TEXT);
    expect(line).toContain("Studio never changes the App");
    expect(rowWords()).toBe("Mason can use it");
    fireEvent.click(screen.getByTestId(IDS.appExtraLink));
    await waitFor(() => expect(kernel.opened).toEqual([`https://github.com/settings/apps/${APP_SLUG}`]));
    expect(kernel.fake.requests.filter((r) => r.req.method !== "GET")).toEqual([]);
    cleanup();
    await startScreen({ connectors: withRows(appConnector("connected", { permissions: { ...APP_PERMISSIONS_NEEDED } })) });
    expect(screen.queryByTestId(IDS.appExtra)).toBeNull();
    expect(screen.queryByTestId(IDS.appExtraLink)).toBeNull();
  });

  it("with the kernel unreachable keeps the last-read data with its time, and Disconnect and Refresh are off", async () => {
    const kernel = await startScreen({ connectors: appRows });
    await waitFor(() => expect(kernel.fake.listenerCount()).toBeGreaterThan(0));
    kernel.connectors = () => UNREACHABLE;
    emit(kernel, "connector_status");
    await waitFor(() => expect(screen.getByTestId(IDS.band)).toBeTruthy());
    expect((screen.getByTestId(IDS.disconnect) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId(IDS.refresh) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId(IDS.status).textContent).toContain("Unknown while the kernel is unreachable · last checked");
    expect(screen.getByTestId(IDS.appName).textContent).toBe(APP_SLUG);
    expect(screen.getByTestId(IDS.appAccess).textContent).toBe(" Renews by itself.");
    expect(repoNames()).toHaveLength(2);
  });

  it("Refresh reads the repos again, as for a token", async () => {
    const kernel = await startScreen({ connectors: appRows, repos: () => ok({ repos: ["octo-owner/new"], verified_at: null }) });
    fireEvent.click(screen.getByTestId(IDS.refresh));
    await waitFor(() => expect(repoNames()).toHaveLength(1));
    expect(requests(kernel, "GET /connectors/github/repos")[0]?.query).toEqual({ refresh: "1" });
  });
});

describe("a GitHub App GitHub no longer accepts (revoked)", () => {
  const revoked = withRows(appConnector("rejected"));

  it("is rejected with a danger band and the last-read data kept; Set up again is the primary and Disconnect still confirms", async () => {
    const kernel = await startScreen({ connectors: revoked });
    expect(rowWords()).toBe("Needs reconnecting");
    expect(screen.getByTestId(IDS.inBand).textContent).toContain("GitHub no longer accepts this App");
    expect(screen.getByTestId(IDS.status).textContent).toContain("GitHub refused the App's key");
    expect(screen.queryByTestId(IDS.appAccess)).toBeNull();
    expect(screen.getByTestId(IDS.repos)).toBeTruthy();
    expect(screen.queryByTestId(IDS.replace)).toBeNull();
    expect(screen.getByRole("region", { name: "GitHub allows it to" }).textContent).toContain("As GitHub last reported it, read ");

    fireEvent.click(screen.getByTestId(IDS.disconnect));
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(requests(kernel, "POST /connectors/github/disconnect")).toHaveLength(0);
  });

  it("Set up again starts a fresh setup", async () => {
    const kernel = await startScreen({ connectors: revoked });
    fireEvent.click(screen.getByTestId(IDS.appSetUpAgain));
    await waitFor(() => expect(screen.getByTestId(IDS.appSetup).getAttribute("data-phase")).toBe("create"));
    expect(requests(kernel, "POST /connectors/github/app/setup")).toHaveLength(1);
    expect(kernel.opened).toHaveLength(1);
  });
});

describe("Disconnect on a GitHub App connection", () => {
  const appRows = withRows(appConnector("connected"));

  it("confirms what Studio removes, and each GitHub link opens through the channel", async () => {
    const kernel = await startScreen({ connectors: appRows });
    fireEvent.click(screen.getByTestId(IDS.disconnect));
    const confirm = screen.getByRole("alertdialog");
    expect(confirm.textContent).toContain("This removes the App's key from this Mac.");
    expect(confirm.textContent).toContain("To remove it from GitHub too:");
    expect(requests(kernel, "POST /connectors/github/disconnect")).toHaveLength(0);

    const installed = screen.getByTestId(IDS.appConfirmInstalled);
    const apps = screen.getByTestId(IDS.appConfirmApps);
    expect(installed.textContent).toContain("Open Installed GitHub Apps");
    expect(apps.textContent).toContain("Open your GitHub Apps");
    expect(fireEvent.click(installed)).toBe(false);
    expect(fireEvent.click(apps)).toBe(false);
    await waitFor(() => expect(kernel.opened).toEqual(["https://github.com/settings/installations", `https://github.com/settings/apps/${APP_SLUG}`]));
    // Opening a page does not disconnect.
    expect(requests(kernel, "POST /connectors/github/disconnect")).toHaveLength(0);
  });

  it("confirming calls the disconnect route once", async () => {
    const kernel = await startScreen({ connectors: appRows });
    fireEvent.click(screen.getByTestId(IDS.disconnect));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(requests(kernel, "POST /connectors/github/disconnect")).toHaveLength(1));
  });

  it("Cancel and Escape leave without a request", async () => {
    const kernel = await startScreen({ connectors: appRows });
    fireEvent.click(screen.getByTestId(IDS.disconnect));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    fireEvent.click(screen.getByTestId(IDS.disconnect));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(requests(kernel, "POST /connectors/github/disconnect")).toHaveLength(0);
  });

  it("shows the apps address as text, not a link, when the App's slug is unknown", async () => {
    await startScreen({ connectors: withRows(appConnector("connected", { app_slug: "Not/A/Slug" })) });
    fireEvent.click(screen.getByTestId(IDS.disconnect));
    expect(within(screen.getByRole("alertdialog")).queryByTestId(IDS.appConfirmApps)?.tagName).toBe("P");
    expect(within(screen.getByRole("alertdialog")).getAllByRole("link")).toHaveLength(1);
  });

  it("a token connection's confirm is unchanged: no GitHub links", async () => {
    await startScreen();
    fireEvent.click(screen.getByTestId(IDS.disconnect));
    const confirm = screen.getByRole("alertdialog");
    expect(confirm.textContent).toContain("This removes the token from this Mac.");
    expect(within(confirm).queryAllByRole("link")).toHaveLength(0);
  });
});

describe("⌘K with a GitHub App", () => {
  const command = (kernel: Kernel, id: string) => {
    const found = kernel.registry.get(id);
    if (found === undefined) throw new Error(`no command ${id}`);
    return found;
  };

  it("Connect GitHub is off while an App is connected (disconnect first), and does nothing if run anyway", async () => {
    const kernel = await startScreen({ connectors: withRows(appConnector("connected")) });
    expect(command(kernel, "integrations.connect-github").enabled?.()).toBe(false);
    expect(command(kernel, "integrations.disconnect-github").enabled?.()).toBe(true);
    expect(command(kernel, "integrations.refresh-repos").enabled?.()).toBe(true);
    act(() => void command(kernel, "integrations.connect-github").run());
    expect(screen.queryByTestId(IDS.sheet)).toBeNull();
    expect(screen.queryByTestId(IDS.choice)).toBeNull();
  });

  it("is off for a revoked App too, and on again once the App is disconnected", async () => {
    const kernel = await startScreen({ connectors: withRows(appConnector("rejected")) });
    await waitFor(() => expect(kernel.fake.listenerCount()).toBeGreaterThan(0));
    expect(command(kernel, "integrations.connect-github").enabled?.()).toBe(false);
    kernel.connectors = withRows(appConnector("disconnected"));
    emit(kernel, "connector_status");
    await waitFor(() => expect(command(kernel, "integrations.connect-github").enabled?.()).toBe(true));
  });

  it("Connect GitHub still opens the replace sheet on a token connection, and the choice when nothing is connected", async () => {
    const kernel = await startScreen();
    act(() => void command(kernel, "integrations.connect-github").run());
    expect(screen.getByTestId(IDS.sheet).getAttribute("data-mode")).toBe("replace");
    cleanup();
    const empty = await startScreen({ connectors: withRows() });
    act(() => void command(empty, "integrations.connect-github").run());
    expect(screen.getByTestId(IDS.choice)).toBeTruthy();
  });
});

