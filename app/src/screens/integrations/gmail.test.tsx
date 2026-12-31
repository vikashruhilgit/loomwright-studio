// @vitest-environment jsdom
// Integrations, Gmail (D212, D226): the four steps of a first connect, one open at a time and in order; what is kept between
// them (never the client secret); every way it can stop; a setup that is not finished, which is continued or removed; and the connected pane's words about reading a mailbox. Over the
// scripted bridge of `test-support.tsx`; every value here is invented fixture data.
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ApiRequest, McpConnectBody, McpConnection, McpSetup, RosterEntry } from "../../api/contract";
import { ok } from "../../store/fake-bridge";
import { isAllowedExternal } from "../../../electron/open-external";
import { GOOGLE_KEY_URL } from "./GmailSetup";
import { INTEGRATIONS_TEST_IDS as IDS } from "./model";
import { agent, createKernel, deferred, emit, mountScreen, refused, requests } from "./test-support";
import type { Kernel } from "./test-support";

afterEach(cleanup);

const CONNECT = "POST /connectors/mcp/:kind/connect";
const CANCEL = "POST /connectors/mcp/:kind/connect/cancel";
const DISCONNECT = "POST /connectors/mcp/:kind/disconnect";
const SETUP = "GET /connectors/mcp/:kind/setup";
const REMOVE = "POST /connectors/mcp/:kind/setup/remove";
const AUTHORIZE_URL = "https://accounts.example.test/authorize?state=fixture-state-gmail";
const ADDRESS = "owner@example.test";
const OTHER = "someone.else@example.test";
const ID = "123-fixture.apps.googleusercontent.com";
const SECRET = "GOCSPX-fixture-secret-0123456789";
const READ = ["email_search", "email_read"];

const row = (overrides: Partial<McpConnection> = {}): McpConnection => ({
  kind: "gmail",
  server_url: "https://gmail.example.test/mcp",
  status: "connected",
  granted_tools: [...READ, "email_draft"],
  capabilities: [
    { id: "read", label: "Search and read email", changes: false, tools: READ },
    { id: "draft", label: "Write drafts", changes: true, tools: ["email_draft"] },
  ],
  other_tools: [],
  token_expiry: null,
  account_address: ADDRESS,
  ...overrides,
});

interface Started {
  readonly kernel: Kernel;
  mcp: McpConnection[];
  connect: (req: ApiRequest) => unknown;
  disconnect: () => unknown;
  /** The key the kernel keeps, and the account it is for. */
  kept: McpSetup | null;
  remove: () => unknown;
}

const holding = (id: string, name: string, grants: readonly string[], open: RosterEntry["open_access"]): RosterEntry => ({ ...agent(id, name, []), connector_grants: grants.length === 0 ? {} : { gmail: grants }, open_access: open ?? [] });

/** The kernel's own rule: with no key kept and none sent it answers `client_required`; a sent one is kept once a window opens. */
async function start(mcp: McpConnection[] = [], roster?: RosterEntry[], kept: McpSetup | null = null): Promise<Started> {
  const live = () => started.mcp.some((r) => r.status !== "disconnected");
  const kernel = createKernel({ ...(roster === undefined ? {} : { roster }), connectors: () => ok({ connectors: [], mcp_connections: started.mcp }) });
  const started: Started = {
    kernel,
    mcp,
    kept,
    remove: () => {
      started.kept = null;
      return ok({ setup: null });
    },
    connect: (req) => {
      const body = (req.body ?? {}) as McpConnectBody;
      if (body.client_id !== undefined || started.kept !== null) started.kept = { account_address: body.account_address ?? started.kept?.account_address ?? null, signed_in_as: null };
      return started.kept !== null || live() ? ok({ authorize_url: AUTHORIZE_URL, expires_at: new Date(Date.now() + 600_000).toISOString() }) : refused(409, { error: "client_required" });
    },
    disconnect: () => {
      started.mcp = [row({ status: "disconnected", granted_tools: [], capabilities: [], account_address: null })];
      return ok({ connector: {}, service_told: true });
    },
  };
  kernel.fake.route(CONNECT, (req) => started.connect(req) as ReturnType<typeof ok>);
  kernel.fake.route(CANCEL, () => ok({ cancelled: true }));
  kernel.fake.route(SETUP, () => ok({ setup: live() ? null : started.kept }));
  kernel.fake.route(REMOVE, () => started.remove() as ReturnType<typeof ok>);
  kernel.fake.route(DISCONNECT, () => started.disconnect() as ReturnType<typeof ok>);
  await mountScreen(kernel);
  fireEvent.click(screen.getByTestId(IDS.rowGmail));
  await waitFor(() => expect(screen.getByTestId(IDS.mcp).getAttribute("data-state")).not.toBe("loading"));
  // D320: with no account the pane asks which service first.
  if (screen.queryByTestId(IDS.emailChooseGmail) !== null) fireEvent.click(screen.getByTestId(IDS.emailChooseGmail));
  return started;
}

const click = (testId: string) => fireEvent.click(screen.getByTestId(testId));
const step = () => screen.getByTestId(IDS.gmailSetup).getAttribute("data-step");
const states = () => screen.getAllByTestId(IDS.gmailStep).map((el) => el.getAttribute("data-state"));
const idField = () => screen.getByTestId(IDS.gmailClientId) as HTMLInputElement;
const secretField = () => screen.getByTestId(IDS.gmailClientSecret) as HTMLInputElement;
const refusal = (code: string, extra: Record<string, unknown> = {}) => ({ connector_id: 5, kind: "gmail", status: "disconnected", refused: code, message: "kernel words", ...extra });

const addressField = () => screen.getByTestId(IDS.gmailAddress) as HTMLInputElement;
const sayAddress = (value: string) => {
  fireEvent.change(addressField(), { target: { value } });
  click(IDS.gmailAddressNext);
};

/** From the start page to step 3, with the account said and both values typed. */
async function toValues(): Promise<void> {
  click(IDS.mcpConnect);
  await waitFor(() => expect(step()).toBe("1"));
  sayAddress(` ${ADDRESS} `);
  click(IDS.gmailOpenKeyPage);
  await waitFor(() => expect(screen.getByTestId(IDS.gmailHaveKey).textContent).toBe("I have both values"));
  click(IDS.gmailHaveKey);
  fireEvent.change(idField(), { target: { value: ` ${ID} ` } });
  fireEvent.change(secretField(), { target: { value: SECRET } });
}

async function toWaiting(): Promise<void> {
  await toValues();
  click(IDS.gmailContinue);
  await waitFor(() => expect(screen.getByTestId(IDS.mcpWait)).toBeTruthy());
}

describe("the first connect", () => {
  it("is four steps in order with one open at a time, names the account on each, and says why Studio needs its own key", async () => {
    const { kernel } = await start();
    const page = screen.getByTestId(IDS.mcp).textContent;
    expect(page).toContain("Studio can't delete or forward email. It can send only if you allow that later");
    expect(page).toContain("Reading Gmail in the Outlook app? Connect it here too");
    click(IDS.mcpConnect);
    await waitFor(() => expect(step()).toBe("1"));
    expect(screen.getByTestId(IDS.gmailSetup).textContent).toContain("you make a key that works only for you");
    // The refusal that opened the steps is not an error to the owner.
    expect(screen.queryByTestId(IDS.mcpRefused)).toBeNull();
    expect(states()).toEqual(["now", "next", "next", "next"]);
    // Only a whole address goes on, and nothing is asked of the kernel for it.
    const calls = requests(kernel, CONNECT).length;
    for (const bad of ["", "owner", "owner@example"]) {
      sayAddress(bad);
      expect(addressField().getAttribute("aria-invalid"), bad).toBe("true");
    }
    expect(step()).toBe("1");
    sayAddress(ADDRESS);
    expect(states()).toEqual(["done", "now", "next", "next"]);
    expect(screen.getByTestId(IDS.gmailFor).textContent).toContain(ADDRESS);
    expect(requests(kernel, CONNECT)).toHaveLength(calls);
    click(IDS.gmailChangeAddress);
    expect(addressField().value).toBe(ADDRESS);
    click(IDS.gmailAddressNext);
    click(IDS.gmailOpenKeyPage);
    await waitFor(() => expect(kernel.opened).toEqual([GOOGLE_KEY_URL]));
    click(IDS.gmailHaveKey);
    expect(states()).toEqual(["done", "done", "now", "next"]);
    expect(screen.getByTestId(IDS.gmailFor).textContent).toContain(ADDRESS);
    expect(document.activeElement).toBe(idField());
    expect(secretField().type).toBe("password");
    fireEvent.change(idField(), { target: { value: ID } });
    fireEvent.change(secretField(), { target: { value: SECRET } });
    click(IDS.gmailContinue);
    await waitFor(() => expect(screen.getByTestId(IDS.mcpWait)).toBeTruthy());
    expect(states()).toEqual(["done", "done", "done", "now"]);
    expect(screen.getByTestId(IDS.mcpWait).textContent).toContain(`Choose ${ADDRESS}`);
    expect(kernel.opened).toEqual([GOOGLE_KEY_URL, AUTHORIZE_URL]);
    expect(requests(kernel, CONNECT).map((r) => r.body)).toEqual([undefined, { client_id: ID, client_secret: SECRET, account_address: ADDRESS }]);
    expect(screen.getByTestId(IDS.rowGmail).textContent).toContain("Waiting for you in the browser");
    // The secret is nowhere on the page, nor kept anywhere the page keeps things.
    expect(document.body.innerHTML).not.toContain(SECRET);
    expect(JSON.stringify([{ ...window.localStorage }, { ...window.sessionStorage }, window.history.state])).not.toContain(SECRET);
  });

  it("the main process opens the address of step 2", () => {
    expect(isAllowedExternal(GOOGLE_KEY_URL, 1)).toBe(true);
  });

  it("goes straight to Google when the kernel has the key and could not say so before", async () => {
    const started = await start();
    started.connect = () => ok({ authorize_url: AUTHORIZE_URL, expires_at: new Date(Date.now() + 600_000).toISOString() });
    click(IDS.mcpConnect);
    await waitFor(() => expect(screen.getByTestId(IDS.mcpWait)).toBeTruthy());
    expect(step()).toBe("4");
  });

  it("says what is wrong with a value before asking the kernel, one field at a time", async () => {
    const { kernel } = await start();
    await toValues();
    const calls = requests(kernel, CONNECT).length;
    fireEvent.change(idField(), { target: { value: "not-an-id" } });
    click(IDS.gmailContinue);
    expect(idField().getAttribute("aria-invalid")).toBe("true");
    expect(secretField().getAttribute("aria-invalid")).not.toBe("true");
    fireEvent.change(idField(), { target: { value: ID } });
    fireEvent.change(secretField(), { target: { value: "" } });
    click(IDS.gmailContinue);
    expect(secretField().getAttribute("aria-invalid")).toBe("true");
    expect(requests(kernel, CONNECT)).toHaveLength(calls);
  });

  it("keeps the typed secret when the kernel refuses before Google's page, since Google shows it once", async () => {
    const started = await start();
    await toValues();
    const answer = deferred<ReturnType<typeof refused>>();
    started.connect = () => answer.promise;
    click(IDS.gmailContinue);
    await waitFor(() => expect(screen.getByTestId(IDS.gmailContinue).textContent).toBe("Opening Google…"));
    await act(async () => answer.resolve(refused(422, { error: "client_id_invalid" })));
    await waitFor(() => expect(idField().getAttribute("aria-invalid")).toBe("true"));
    expect(step()).toBe("3");
    expect(secretField().value).toBe(SECRET);
    expect(screen.queryByTestId(IDS.mcpRefused)).toBeNull();
  });

  it("stopping at Google keeps the key and says so, and Continue needs nothing typed", async () => {
    const { kernel } = await start();
    await toWaiting();
    expect(screen.getByTestId(IDS.mcpCancel).textContent).toBe("Stop, and keep the key");
    click(IDS.mcpCancel);
    const page = await screen.findByTestId(IDS.gmailUnfinished);
    expect(requests(kernel, CANCEL)).toHaveLength(1);
    expect(page.textContent).toContain("One step left: allow Studio at Google");
    expect(page.textContent).toContain(`You said this is for ${ADDRESS}. Google hasn't confirmed it.`);
    expect(screen.getByTestId(IDS.rowGmail).textContent).toContain("Setup not finished");
    click(IDS.gmailContinue);
    await waitFor(() => expect(screen.getByTestId(IDS.mcpWait)).toBeTruthy());
    expect(requests(kernel, CONNECT).at(-1)?.body).toBeUndefined();
  });

  it("after a refusal the two values can be changed", async () => {
    const { kernel } = await start();
    await toWaiting();
    emit(kernel, "connector_status", refusal("permission_missing", { missing: ["read"] }));
    await waitFor(() => expect(screen.getByTestId(IDS.gmailChangeKey)).toBeTruthy());
    click(IDS.gmailChangeKey);
    expect(step()).toBe("3");
    expect(idField().value.trim()).toBe(ID);
    expect(secretField().value).toBe("");
  });

  it("connected: the steps are gone and the pane names the mailbox", async () => {
    const started = await start();
    await toWaiting();
    started.mcp = [row()];
    emit(started.kernel, "connector_status", { connector_id: 5, kind: "gmail", status: "connected" });
    await waitFor(() => expect(screen.getByTestId(IDS.mcpAccount).textContent).toBe(ADDRESS));
    expect(screen.queryByTestId(IDS.gmailSetup)).toBeNull();
  });
});

describe("a setup that is not finished (D226)", () => {
  const confirmRemove = () => fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove this setup" }));

  it("is shown when Studio opens again, instead of a page that says nothing is set up", async () => {
    const { kernel } = await start([], undefined, { account_address: ADDRESS, signed_in_as: null });
    expect(screen.getByTestId(IDS.gmailUnfinished).textContent).toContain(ADDRESS);
    expect(screen.queryByTestId(IDS.mcpConnect)).toBeNull();
    // Reading that it is there opens nothing.
    expect(requests(kernel, CONNECT)).toEqual([]);
  });

  it("Remove asks first, deletes it, and the next setup starts at step 1 with nothing filled in", async () => {
    const { kernel } = await start([], undefined, { account_address: ADDRESS, signed_in_as: null });
    click(IDS.gmailRemove);
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain(`Remove the setup for ${ADDRESS}?`);
    expect(dialog.textContent).toContain("The key also stays at Google until you delete it there.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(requests(kernel, REMOVE)).toEqual([]);
    click(IDS.gmailRemove);
    confirmRemove();
    await waitFor(() => expect(screen.getByTestId(IDS.emailChoose)).toBeTruthy());
    expect(requests(kernel, REMOVE)).toHaveLength(1);
    expect(screen.getByTestId(IDS.rowGmail).textContent).toContain("Not connected");
    click(IDS.emailChooseGmail);
    click(IDS.mcpConnect);
    await waitFor(() => expect(step()).toBe("1"));
    expect(addressField().value).toBe("");
  });

  it("a removal the kernel refused is said, and the setup stays", async () => {
    const started = await start([], undefined, { account_address: ADDRESS, signed_in_as: null });
    started.remove = () => refused(500, { error: "keychain_failed", message: "the item could not be changed" });
    click(IDS.gmailRemove);
    confirmRemove();
    await waitFor(() => expect(screen.getByTestId(IDS.mcpNotice).textContent).toBe("Something failed inside the kernel, so Studio can't tell if that worked. Look at the setup here before you press it again."));
    expect(screen.getByTestId(IDS.gmailUnfinished)).toBeTruthy();
  });

  it("a key kept before Studio asked: the account is asked for, never guessed, then sent with the connect", async () => {
    const { kernel } = await start([], undefined, { account_address: null, signed_in_as: null });
    expect(screen.getByTestId(IDS.gmailUnfinished).textContent).toContain("Studio doesn't know which Gmail this key is for.");
    sayAddress("nobody");
    expect(requests(kernel, CONNECT)).toEqual([]);
    sayAddress(ADDRESS);
    await waitFor(() => expect(screen.getByTestId(IDS.mcpWait).textContent).toContain(`Choose ${ADDRESS}`));
    expect(requests(kernel, CONNECT).map((r) => r.body)).toEqual([{ account_address: ADDRESS }]);
  });

  it("Google's own error is explained while waiting, and a new key removes the old one and keeps the address", async () => {
    const { kernel } = await start();
    await toWaiting();
    const help = screen.getByTestId(IDS.gmailMismatch);
    expect(help.textContent).toContain("client_user_mismatch");
    expect(help.textContent).toContain(`Open Google again and choose ${ADDRESS}.`);
    click(IDS.gmailNewKey);
    await waitFor(() => expect(step()).toBe("2"));
    expect(requests(kernel, REMOVE)).toHaveLength(1);
    expect(screen.getByTestId(IDS.gmailFor).textContent).toContain(ADDRESS);
    click(IDS.gmailHaveKey);
    expect(idField().value).toBe("");
  });

  it("signed in as another account: both are named, nothing connected, and that one can be set up instead", async () => {
    const started = await start();
    await toWaiting();
    started.kept = { account_address: ADDRESS, signed_in_as: OTHER };
    emit(started.kernel, "connector_status", refusal("account_not_expected"));
    await waitFor(() => expect(screen.getByTestId(IDS.gmailOtherAccount).textContent).toContain(`You set this up for ${ADDRESS}, but signed in as ${OTHER}.`));
    click(IDS.gmailUseOther);
    await waitFor(() => expect(screen.getByTestId(IDS.mcpWait).textContent).toContain(`Choose ${OTHER}`));
    expect(requests(started.kernel, CONNECT).at(-1)?.body).toEqual({ account_address: OTHER });
  });

  it("⌘K's Connect Gmail also asks which account a key is for before Google opens", async () => {
    const { kernel } = await start([], undefined, { account_address: null, signed_in_as: null });
    await act(async () => {
      await kernel.registry.get("integrations.connect-gmail")?.run();
    });
    expect(requests(kernel, CONNECT)).toEqual([]);
    expect(addressField()).toBeTruthy();
  });

  it.each([["a key kept without an account", { account_address: null, signed_in_as: null }], ["the four steps", null]] as const)("an address only the kernel refuses is said on its field, and a corrected one goes on: %s", async (_name, kept) => {
    const started = await start([], undefined, kept);
    const connect = started.connect;
    started.connect = (req) => ((req.body as McpConnectBody | undefined)?.account_address === "too.long@example.test" ? refused(422, { error: "account_address_invalid", message: "not an address" }) : connect(req));
    if (kept === null) {
      click(IDS.mcpConnect);
      await waitFor(() => expect(step()).toBe("1"));
    }
    sayAddress("too.long@example.test");
    if (kept === null) {
      click(IDS.gmailOpenKeyPage);
      click(IDS.gmailHaveKey);
      fireEvent.change(idField(), { target: { value: ID } });
      fireEvent.change(secretField(), { target: { value: SECRET } });
      click(IDS.gmailContinue);
    }
    await waitFor(() => expect(addressField().getAttribute("aria-invalid")).toBe("true"));
    sayAddress(ADDRESS);
    if (kept === null) await waitFor(() => expect(step()).not.toBe("1"));
    else await waitFor(() => expect(screen.getByTestId(IDS.mcpWait).textContent).toContain(`Choose ${ADDRESS}`));
  });

  it("a kernel that can't say is not shown as an unfinished setup", async () => {
    const kernel = createKernel({ connectors: () => ok({ connectors: [], mcp_connections: [] }) });
    kernel.fake.route(SETUP, () => refused(500, { error: "keychain_failed" }));
    await mountScreen(kernel);
    fireEvent.click(await screen.findByTestId(IDS.rowGmail));
    await waitFor(() => expect(screen.getByTestId(IDS.emailChoose)).toBeTruthy());
    expect(screen.getByTestId(IDS.rowGmail).textContent).toContain("Not connected");
  });
});

describe("a sign-in that stops", () => {
  it("no answer in time: says so with the actual error, and that the typed key may be saved", async () => {
    const started = await start();
    started.connect = () => ({ ok: false, status: 0, connection: { state: "unreachable", reason: "timeout" } });
    await toValues();
    click(IDS.gmailContinue);
    const said = await screen.findByTestId(IDS.mcpRefused);
    expect(said.textContent).toContain("The kernel took too long to answer, so Studio can't tell if that worked. Google's page never opened, so nothing is connected yet, but the key you typed may be saved.");
    fireEvent.click(within(said).getByTestId("failure-info"));
    expect(within(said).getByTestId("failure-details").textContent).toContain("timeout");
  });

  it("a secret Google refuses goes back to step 3 with the field marked", async () => {
    const { kernel } = await start();
    await toWaiting();
    emit(kernel, "connector_status", refusal("client_rejected"));
    await waitFor(() => expect(step()).toBe("3"));
    expect(screen.getByTestId(IDS.mcpRefused).textContent).toContain("Google didn't accept the client secret");
    expect(screen.getByTestId(IDS.mcp).textContent).not.toContain("kernel words");
    expect(secretField().getAttribute("aria-invalid")).toBe("true");
    expect(secretField().value).toBe("");
  });

  it.each([
    [["read"], "Reading email wasn't allowed"],
    [["draft"], "Writing drafts wasn't allowed"],
    [["read", "draft"], "Reading email and writing drafts weren't allowed"],
    [["<b>x</b>"], "A permission wasn't allowed"],
  ])("a permission left out (%j) is named, and step 4 tries again", async (missing, words) => {
    const { kernel } = await start();
    await toWaiting();
    emit(kernel, "connector_status", refusal("permission_missing", { missing }));
    await waitFor(() => expect(screen.getByTestId(IDS.mcpRefused).textContent).toContain(words));
    expect(step()).toBe("4");
    click(IDS.gmailContinue);
    await waitFor(() => expect(screen.getByTestId(IDS.mcpWait)).toBeTruthy());
  });

  it("another mailbox changes nothing: the pane names the first one and offers it or Disconnect", async () => {
    const started = await start([row({ status: "expired" })]);
    click(IDS.mcpReconnect);
    await waitFor(() => expect(screen.getByTestId(IDS.mcpWait)).toBeTruthy());
    emit(started.kernel, "connector_status", refusal("account_changed", { status: "expired" }));
    const other = await screen.findByTestId(IDS.gmailOtherMailbox);
    expect(other.textContent).toContain(`This connection is for ${ADDRESS}`);
    expect(other.textContent).toContain("Nothing has changed.");
    expect(screen.getByTestId(IDS.mcpRetry).textContent).toBe(`Use ${ADDRESS}`);
    click(IDS.mcpDisconnect);
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(requests(started.kernel, DISCONNECT)).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId(IDS.gmailOtherMailbox)).toBeNull());
  });
});

describe("connected", () => {
  it("says what each tick means, who reads the mailbox, and which readers have a way out no card guards", async () => {
    await start([row()], [holding("wright", "Wright", READ, []), holding("mason", "Mason", READ, ["commands", "web"]), holding("pim", "Pim", [], ["web"])]);
    await waitFor(() => expect(screen.getByTestId(IDS.mcp).textContent).toContain("Wright and Mason can read everything in this mailbox"));
    const pane = screen.getByTestId(IDS.mcp).textContent ?? "";
    expect(pane).toContain("Saved in this mailbox's Drafts folder. Nobody receives them");
    expect(pane).not.toContain("asks you first");
    expect(screen.getByTestId(IDS.gmailOpenAccess).textContent).toContain("Mason can read email and can also use the web or run commands without asking you.");
    expect(screen.getByTestId(IDS.gmailOpenAccess).textContent).not.toContain("Pim");
  });

  it("no such warning when no reader has a way out", async () => {
    await start([row()], [holding("wright", "Wright", READ, []), holding("pim", "Pim", [], ["web"])]);
    await waitFor(() => expect(screen.getByTestId(IDS.mcp).textContent).toContain("Wright can read everything"));
    expect(screen.queryByTestId(IDS.gmailOpenAccess)).toBeNull();
  });

  it("ended by Google: Reconnect needs nothing typed", async () => {
    const { kernel } = await start([row({ status: "expired" })]);
    expect(screen.getByTestId(IDS.mcp).textContent).toContain("Google signed Studio out.");
    click(IDS.mcpReconnect);
    await waitFor(() => expect(screen.getByTestId(IDS.mcpWait)).toBeTruthy());
    expect(requests(kernel, CONNECT).map((r) => r.body)).toEqual([undefined]);
    expect(screen.queryByTestId(IDS.gmailSetup)).toBeNull();
  });

  it.each([true, false])("Disconnect says what it removes, and what to do when Google could not be told (told: %s)", async (told) => {
    const started = await start([row()]);
    const { disconnect } = started;
    started.disconnect = () => {
      disconnect();
      return ok({ connector: {}, service_told: told });
    };
    click(IDS.mcpDisconnect);
    expect(screen.getByRole("alertdialog").textContent).toContain("Drafts already in your mailbox stay there.");
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(screen.getByTestId(IDS.emailChoose)).toBeTruthy());
    expect(screen.queryByText(/Google couldn't be told/) === null).toBe(told);
  });
});

describe("Send email (D220)", () => {
  const SET = "POST /agents/:id/set";
  const SEND = { id: "send", label: "Send email" };
  const without = () => row({ can_ask: [SEND] });
  const allowed = () => row({ granted_tools: [...READ, "email_draft", "email_send"], can_ask: [], capabilities: [...(row().capabilities ?? []), { ...SEND, changes: true, tools: ["email_send"] }] });
  const tick = (who: string) => screen.getByLabelText(`${who}: Send email`) as HTMLInputElement;
  const crew = () => [holding("wright", "Wright", READ, []), holding("mason", "Mason", [], [])];

  async function toGoogle(started: Started): Promise<void> {
    fireEvent.click(tick("Wright"));
    fireEvent.click(await screen.findByText("Continue to Google"));
    await waitFor(() => expect(screen.getByTestId(IDS.mcpWait).textContent).toContain("This time Google also asks to manage drafts and send emails"));
    expect(requests(started.kernel, CONNECT).map((r) => r.body)).toEqual([{ permissions: ["send"] }]);
  }

  it("the first tick asks at Google first, and is set for that member once Google allowed it", async () => {
    const started = await start([without()], crew());
    started.kernel.fake.route(SET, () => ok({ changed: true, agent: {} }));
    expect(screen.getByTestId(IDS.mcp).textContent).toContain("Asks you every time, with the full email. Google hasn't been asked to allow this yet");
    fireEvent.click(tick("Wright"));
    expect(tick("Wright").checked).toBe(false);
    expect(screen.getByTestId(IDS.gmailAskSend).textContent).toContain("every email still waits for you");
    fireEvent.click(screen.getByText("Cancel"));
    expect(requests(started.kernel, CONNECT)).toEqual([]);
    await toGoogle(started);
    expect(requests(started.kernel, SET)).toEqual([]);
    started.mcp = [allowed()];
    emit(started.kernel, "connector_status", { connector_id: 5, kind: "gmail", status: "connected" });
    await waitFor(() => expect(requests(started.kernel, SET).map((r) => [r.params?.["id"], r.body])).toEqual([["wright", { field: "connectors", value: `gmail/${ADDRESS}:email_search,email_read,email_send` }]]));
    expect(tick("Wright").checked).toBe(true);
    expect(tick("Mason").checked).toBe(false);
    // The toast itself: the same words are also in the stack's hidden announcer, a moment later.
    expect(await screen.findByText(/Every email still asks you first/, { selector: ".toast-text" })).toBeTruthy();
    // The next member's tick needs nothing at Google.
    fireEvent.click(tick("Mason"));
    await waitFor(() => expect(requests(started.kernel, SET)).toHaveLength(2));
    expect(requests(started.kernel, CONNECT)).toHaveLength(1);
  });

  it("not allowed at Google: nothing changed, no tick, and Try again asks for the same", async () => {
    const started = await start([without()], crew());
    await toGoogle(started);
    emit(started.kernel, "connector_status", refusal("permission_missing", { status: "connected", missing: ["send"] }));
    await waitFor(() => expect(screen.getByTestId(IDS.mcpRefused).textContent).toContain("Sending email wasn't allowed"));
    expect(screen.getByTestId(IDS.mcpRefused).textContent).toContain("Gmail is still connected, and still can't send");
    click(IDS.mcpRetry);
    await waitFor(() => expect(requests(started.kernel, CONNECT).map((r) => r.body)).toEqual([{ permissions: ["send"] }, { permissions: ["send"] }]));
    click(IDS.mcpCancel);
    expect(tick("Wright").checked).toBe(false);
    expect(requests(started.kernel, SET)).toEqual([]);
  });

  describe("a sign-in from before D251, which can't send a draft", () => {
    const lapsed = () => row({ can_ask: [{ ...SEND, again: ["email_send"] }] });
    const kept = () => [holding("wright", "Wright", READ, []), holding("mason", "Mason", [], [])].map((a) => (a.id === "wright" ? { ...a, connector_grants: { ...a.connector_grants, gmail: [...READ, "email_send"] } } : a)) as ReturnType<typeof crew>;

    it("says one more sign-in is needed, keeps the tick, and its button asks for it without changing a tick", async () => {
      const started = await start([lapsed()], kept());
      const band = screen.getByTestId(IDS.gmailSignInAgain);
      expect(band.textContent).toContain("Sending needs one more sign-in.");
      expect(tick("Wright").checked).toBe(true);
      expect(tick("Mason").checked).toBe(false);
      expect(screen.getByTestId(IDS.mcp).textContent).not.toContain("hasn't been asked to allow this yet");
      fireEvent.click(within(band).getByText("Continue to Google"));
      await waitFor(() => expect(requests(started.kernel, CONNECT).map((r) => r.body)).toEqual([{ permissions: ["send"] }]));
      await waitFor(() => expect(screen.getByTestId(IDS.mcpWait).textContent).toContain("This time Google also asks to manage drafts and send emails"));
      started.mcp = [allowed()];
      emit(started.kernel, "connector_status", { connector_id: 5, kind: "gmail", status: "connected" });
      await waitFor(() => expect(screen.queryByTestId(IDS.mcpWait)).toBeNull());
      expect(screen.queryByTestId(IDS.gmailSignInAgain)).toBeNull();
      expect(tick("Wright").checked).toBe(true);
      expect(requests(started.kernel, SET)).toEqual([]);
    });

    it("a sign-in cancelled or refused leaves the band, the tick and the connection as they were", async () => {
      const started = await start([lapsed()], kept());
      const go = () => fireEvent.click(within(screen.getByTestId(IDS.gmailSignInAgain)).getByText("Continue to Google"));
      const asBefore = () => {
        expect(screen.getByTestId(IDS.gmailSignInAgain).textContent).toContain("Don't disconnect.");
        expect(tick("Wright").checked).toBe(true);
        expect(requests(started.kernel, SET)).toEqual([]);
      };
      go();
      await waitFor(() => expect(screen.getByTestId(IDS.mcpWait).textContent).toContain("Your connection stays as it is until you allow that"));
      expect(within(screen.getByTestId(IDS.mcpWait)).getByTestId(IDS.gmailGoogleWarning).textContent).toContain("Manually add scopes");
      click(IDS.mcpCancel);
      asBefore();
      go();
      await waitFor(() => expect(screen.getByTestId(IDS.mcpWait).textContent).toContain("waiting for you"));
      emit(started.kernel, "connector_status", refusal("permission_missing", { status: "connected", missing: ["send"] }));
      await waitFor(() => expect(screen.getByTestId(IDS.mcpRefused).textContent).toContain("Nothing changed. Gmail is still connected"));
      expect(within(screen.getByTestId(IDS.mcpRefused)).getByTestId(IDS.gmailGoogleWarning)).toBeDefined();
      click(IDS.mcpDismiss);
      asBefore();
    });

    it("signed out as well: Reconnect says what else Google asks for, and never that Gmail is still connected", async () => {
      const started = await start([row({ status: "expired", can_ask: [{ ...SEND, again: ["email_send"] }] })], kept());
      expect(screen.getByTestId(IDS.mcpExpired).textContent).toContain("This time Google also asks to manage drafts and send emails");
      expect(screen.getByTestId(IDS.mcpSay).textContent).toContain("Emails waiting for your approval stay unsent.");
      click(IDS.mcpReconnect);
      await waitFor(() => expect(screen.getByTestId(IDS.mcpWait).textContent).toContain("waiting for you"));
      expect(screen.getByTestId(IDS.mcpWait).textContent).toContain("This time Google also asks to manage drafts and send emails");
      expect(screen.getByTestId(IDS.mcpWait).textContent).not.toContain("Your connection stays as it is");
      emit(started.kernel, "connector_status", refusal("permission_missing", { status: "expired", missing: ["send"] }));
      await waitFor(() => expect(screen.getByTestId(IDS.mcpRefused).textContent).toContain("Sending email wasn't allowed"));
      expect(screen.getByTestId(IDS.mcpRefused).textContent).not.toContain("still connected");
      expect(within(screen.getByTestId(IDS.mcpRefused)).getByTestId(IDS.gmailGoogleWarning)).toBeDefined();
    });

    it("a kept tick can be taken away without Google", async () => {
      const started = await start([lapsed()], kept());
      started.kernel.fake.route(SET, () => ok({ changed: true, agent: {} }));
      fireEvent.click(tick("Wright"));
      await waitFor(() => expect(requests(started.kernel, SET).map((r) => r.body)).toEqual([{ field: "connectors", value: `gmail/${ADDRESS}:email_search,email_read` }]));
      expect(requests(started.kernel, CONNECT)).toEqual([]);
    });
  });

  it("an older kernel, which names nothing to ask for, shows no such box", async () => {
    await start([row()], crew());
    expect(screen.queryByLabelText("Wright: Send email")).toBeNull();
  });
});
