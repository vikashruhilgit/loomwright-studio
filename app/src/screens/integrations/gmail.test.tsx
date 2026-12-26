// @vitest-environment jsdom
// Integrations, Gmail (D212): the three steps of a first connect, one open at a time and in order; what is kept between
// them (never the client secret); every way it can stop; and the connected pane's words about reading a mailbox. Over the
// scripted bridge of `test-support.tsx`; every value here is invented fixture data.
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ApiRequest, McpConnection, RosterEntry } from "../../api/contract";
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
const AUTHORIZE_URL = "https://accounts.example.test/authorize?state=fixture-state-gmail";
const ADDRESS = "owner@example.test";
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
}

const holding = (id: string, name: string, grants: readonly string[], open: RosterEntry["open_access"]): RosterEntry => ({ ...agent(id, name, []), connector_grants: grants.length === 0 ? {} : { gmail: grants }, open_access: open ?? [] });

/** The kernel's own rule: with no key kept and none sent it answers `client_required`; a sent one is kept once a window opens. */
async function start(mcp: McpConnection[] = [], roster?: RosterEntry[]): Promise<Started> {
  let kept = mcp.length > 0;
  const kernel = createKernel({ ...(roster === undefined ? {} : { roster }), connectors: () => ok({ connectors: [], mcp_connections: started.mcp }) });
  const started: Started = {
    kernel,
    mcp,
    connect: (req) => {
      if (req.body !== undefined) kept = true;
      return kept ? ok({ authorize_url: AUTHORIZE_URL, expires_at: new Date(Date.now() + 600_000).toISOString() }) : refused(409, { error: "client_required" });
    },
    disconnect: () => {
      started.mcp = [row({ status: "disconnected", granted_tools: [], capabilities: [], account_address: null })];
      return ok({ connector: {}, service_told: true });
    },
  };
  kernel.fake.route(CONNECT, (req) => started.connect(req) as ReturnType<typeof ok>);
  kernel.fake.route(CANCEL, () => ok({ cancelled: true }));
  kernel.fake.route(DISCONNECT, () => started.disconnect() as ReturnType<typeof ok>);
  await mountScreen(kernel);
  fireEvent.click(screen.getByTestId(IDS.rowGmail));
  return started;
}

const click = (testId: string) => fireEvent.click(screen.getByTestId(testId));
const step = () => screen.getByTestId(IDS.gmailSetup).getAttribute("data-step");
const states = () => screen.getAllByTestId(IDS.gmailStep).map((el) => el.getAttribute("data-state"));
const idField = () => screen.getByTestId(IDS.gmailClientId) as HTMLInputElement;
const secretField = () => screen.getByTestId(IDS.gmailClientSecret) as HTMLInputElement;
const refusal = (code: string, extra: Record<string, unknown> = {}) => ({ connector_id: 5, kind: "gmail", status: "disconnected", refused: code, message: "kernel words", ...extra });

/** From the start page to step 2, with both values typed. */
async function toValues(): Promise<void> {
  click(IDS.mcpConnect);
  await waitFor(() => expect(step()).toBe("1"));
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
  it("is three steps in order with one open at a time, and says why Studio needs its own key", async () => {
    const { kernel } = await start();
    const page = screen.getByTestId(IDS.mcp).textContent;
    expect(page).toContain("Studio can't delete or forward email. It can send only if you allow that later");
    expect(page).toContain("Reading Gmail in the Outlook app? Connect it here too");
    click(IDS.mcpConnect);
    await waitFor(() => expect(step()).toBe("1"));
    expect(screen.getByTestId(IDS.gmailSetup).textContent).toContain("you make a key that works only for you");
    // The refusal that opened the steps is not an error to the owner.
    expect(screen.queryByTestId(IDS.mcpRefused)).toBeNull();
    expect(states()).toEqual(["now", "next", "next"]);
    expect(screen.getByTestId(IDS.mcp).querySelectorAll("input")).toHaveLength(0);
    click(IDS.gmailOpenKeyPage);
    await waitFor(() => expect(kernel.opened).toEqual([GOOGLE_KEY_URL]));
    click(IDS.gmailHaveKey);
    expect(states()).toEqual(["done", "now", "next"]);
    expect(document.activeElement).toBe(idField());
    expect(secretField().type).toBe("password");
    fireEvent.change(idField(), { target: { value: ID } });
    fireEvent.change(secretField(), { target: { value: SECRET } });
    click(IDS.gmailContinue);
    await waitFor(() => expect(screen.getByTestId(IDS.mcpWait)).toBeTruthy());
    expect(states()).toEqual(["done", "done", "now"]);
    expect(kernel.opened).toEqual([GOOGLE_KEY_URL, AUTHORIZE_URL]);
    expect(requests(kernel, CONNECT).map((r) => r.body)).toEqual([undefined, { client_id: ID, client_secret: SECRET }]);
    expect(screen.getByTestId(IDS.rowGmail).textContent).toContain("Waiting for you in the browser");
    // The secret is nowhere on the page, nor kept anywhere the page keeps things.
    expect(document.body.innerHTML).not.toContain(SECRET);
    expect(JSON.stringify([{ ...window.localStorage }, { ...window.sessionStorage }, window.history.state])).not.toContain(SECRET);
  });

  it("the main process opens the address of step 1", () => {
    expect(isAllowedExternal(GOOGLE_KEY_URL, 1)).toBe(true);
  });

  it("goes straight to Google when the kernel already has the key", async () => {
    const started = await start();
    started.connect = () => ok({ authorize_url: AUTHORIZE_URL, expires_at: new Date(Date.now() + 600_000).toISOString() });
    click(IDS.mcpConnect);
    await waitFor(() => expect(screen.getByTestId(IDS.mcpWait)).toBeTruthy());
    expect(step()).toBe("3");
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
    expect(step()).toBe("2");
    expect(secretField().value).toBe(SECRET);
    expect(screen.queryByTestId(IDS.mcpRefused)).toBeNull();
  });

  it("Cancel goes back to step 3 with the key kept, and the values can be changed", async () => {
    const { kernel } = await start();
    await toWaiting();
    click(IDS.mcpCancel);
    await waitFor(() => expect(screen.queryByTestId(IDS.mcpWait)).toBeNull());
    expect(requests(kernel, CANCEL)).toHaveLength(1);
    expect(step()).toBe("3");
    click(IDS.gmailContinue);
    await waitFor(() => expect(screen.getByTestId(IDS.mcpWait)).toBeTruthy());
    expect(requests(kernel, CONNECT).at(-1)?.body).toBeUndefined();
    click(IDS.mcpCancel);
    await waitFor(() => expect(screen.queryByTestId(IDS.mcpWait)).toBeNull());
    click(IDS.gmailChangeKey);
    expect(step()).toBe("2");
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

describe("a sign-in that stops", () => {
  it("a secret Google refuses goes back to step 2 with the field marked", async () => {
    const { kernel } = await start();
    await toWaiting();
    emit(kernel, "connector_status", refusal("client_rejected"));
    await waitFor(() => expect(step()).toBe("2"));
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
  ])("a permission left out (%j) is named, and step 3 tries again", async (missing, words) => {
    const { kernel } = await start();
    await toWaiting();
    emit(kernel, "connector_status", refusal("permission_missing", { missing }));
    await waitFor(() => expect(screen.getByTestId(IDS.mcpRefused).textContent).toContain(words));
    expect(step()).toBe("3");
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
    expect(pane).toContain("Saved in your Drafts folder. Nobody receives them");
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
    await waitFor(() => expect(screen.getByTestId(IDS.mcpConnect)).toBeTruthy());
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
    await waitFor(() => expect(screen.getByTestId(IDS.mcpWait).textContent).toContain("This time it also asks to send email"));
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
    await waitFor(() => expect(requests(started.kernel, SET).map((r) => [r.params?.["id"], r.body])).toEqual([["wright", { field: "connectors", value: "gmail:email_search,email_read,email_send" }]]));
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

  it("an older kernel, which names nothing to ask for, shows no such box", async () => {
    await start([row()], crew());
    expect(screen.queryByLabelText("Wright: Send email")).toBeNull();
  });
});
