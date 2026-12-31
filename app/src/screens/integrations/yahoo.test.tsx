// @vitest-environment jsdom
// Integrations, Yahoo Mail (D320): the one Email row over both services, the choice of the service, Yahoo's three steps and each
// way they can stop, a new password for an account Yahoo stopped accepting, and Disconnect with its second half at Yahoo.
// Over the scripted bridge of `test-support.tsx`; every value is invented, and no address of Yahoo's is reached.
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApiResult, McpConnection, McpFormerAccount, RosterEntry } from "../../api/contract";
import { ok } from "../../store/fake-bridge";
import { gmailAddressLinks } from "./gmail-link";
import { INTEGRATIONS_TEST_IDS as IDS, gmailRowMeta } from "./model";
import { agent, createKernel, deferred, mountScreen, refused, requests } from "./test-support";
import { YAHOO_SECURITY_URL } from "./YahooSetup";

const G = "sam@example.test";
const Y = "sam.home@example.org";
const CONNECT = "POST /connectors/yahoo/connect";
const DISCONNECT = "POST /connectors/yahoo/disconnect";
const DELETED = "POST /connectors/yahoo/password-deleted";
const SET = "POST /agents/:id/set";
/** Distinctive, so that finding it anywhere means it leaked. */
const PASSWORD = "SECRETapppassword";
const READ = ["email_search", "email_read"];

beforeEach(() => {
  window.location.hash = "";
});
afterEach(cleanup);

const row = (id: number, kind: "gmail" | "yahoo", address: string, overrides: Partial<McpConnection> = {}): McpConnection => ({
  id,
  kind,
  server_url: kind === "gmail" ? "https://gmail.example.test/mcp" : null,
  status: "connected",
  granted_tools: [...READ, "email_draft", "email_send"],
  capabilities: [
    { id: "read", label: "Search and read email", changes: false, tools: READ },
    { id: "draft", label: "Write drafts", changes: true, tools: ["email_draft"] },
    { id: "send", label: "Send email", changes: true, tools: ["email_send"] },
  ],
  other_tools: [],
  can_ask: [],
  token_expiry: null,
  account_address: address,
  first: kind === "gmail",
  ...overrides,
});
const holder = (id: string, name: string, mailboxes: Record<string, readonly string[]>): RosterEntry => ({ ...agent(id, name, []), connector_grants: { gmail: Object.values(mailboxes).flat(), mailboxes }, open_access: [] });
const CREW = [holder("wright", "Wright", { [G]: READ, [Y]: READ }), holder("mason", "Mason", {})];
const gmail = row(1, "gmail", G);
const yahoo = row(7, "yahoo", Y);

async function start({ rows = [gmail, yahoo], former = [], hash = "", roster = CREW }: { rows?: McpConnection[]; former?: McpFormerAccount[]; hash?: string; roster?: RosterEntry[] } = {}) {
  const state = { rows, former };
  const kernel = createKernel({ roster, connectors: () => ok({ connectors: [], mcp_connections: state.rows, mcp_former: state.former }) });
  kernel.fake.route("GET /connectors/mcp/:kind/setup", () => ok({ setup: null }));
  kernel.fake.route(CONNECT, (req) => {
    const body = req.body as { address?: string; connection?: number };
    const renewed = body.connection !== undefined;
    const next = renewed ? { ...(state.rows.find((r) => r.id === body.connection) as McpConnection), status: "connected" as const } : row(7, "yahoo", body.address ?? "");
    state.rows = [...state.rows.filter((r) => r.id !== next.id), next];
    return ok({ connection: next, renewed });
  });
  kernel.fake.route(DISCONNECT, (req) => {
    const { connection } = req.body as { connection: number };
    const gone = state.rows.find((r) => r.id === connection) as McpConnection;
    state.rows = state.rows.filter((r) => r !== gone);
    state.former = [{ id: connection, kind: "yahoo", account_address: gone.account_address ?? "" }];
    return ok({ connection: { ...gone, status: "disconnected" }, grants: { cleared: ["wright"], not_cleared: [] } });
  });
  kernel.fake.route(DELETED, () => {
    state.former = [];
    return ok({ forgotten: true });
  });
  window.location.hash = hash;
  await mountScreen(kernel);
  if (screen.queryByTestId(IDS.first) !== null) fireEvent.click(screen.getByRole("button", { name: "Connect Email" }));
  else if (hash === "") click(IDS.rowGmail);
  await waitFor(() => expect(screen.getByTestId(IDS.mcp).getAttribute("data-state")).not.toBe("loading"));
  return { kernel, state };
}

const click = (id: string) => fireEvent.click(screen.getByTestId(id));
const pane = () => screen.getByTestId(IDS.mcp).textContent ?? "";
const meta = () => screen.getByTestId(IDS.rowGmail).textContent;
const type = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });

async function toPassword(address = Y): Promise<void> {
  click(IDS.gmailAdd);
  click(IDS.emailChooseYahoo);
  type(IDS.yahooAddress, address);
  click(IDS.yahooAddressNext);
  click(IDS.yahooHaveIt);
}

describe("one Email row", () => {
  it("lists both services' accounts, each with its service, and saves a tick under its own address", async () => {
    const { kernel } = await start();
    expect(meta()).toBe("Email2 accounts");
    expect(screen.getAllByTestId(IDS.gmailAccountRow).map((el) => within(el).getAllByRole("button")[0]?.textContent)).toEqual([`${G} GmailWright can use it`, `${Y} YahooWright can use it`]);
    fireEvent.click(screen.getByRole("button", { name: new RegExp(Y) }));
    expect(screen.getByTestId(IDS.yahooLimits).textContent).toContain("Studio keeps the limits here, not Yahoo");
    kernel.fake.route(SET, () => ok({ agent: {}, field: "connectors", old: null, new: null, changed: true }));
    fireEvent.click(screen.getByRole("checkbox", { name: `Mason: Send email in ${Y}` }));
    await waitFor(() => expect(requests(kernel, SET).map((r) => [r.params?.["id"], r.body])).toEqual([["mason", { field: "connectors", value: `gmail/${Y}:email_send` }]]));
  });

  it("says in the row what needs the owner", () => {
    const say = (accounts: McpConnection[], left = 0) => gmailRowMeta(accounts, "none", false, CREW, left)?.text;
    expect(say([gmail])).toBeUndefined();
    expect(say([yahoo])).toBe("Wright can use it");
    expect(say([row(7, "yahoo", Y, { status: "expired" })])).toBe("Needs a new password");
    expect(say([gmail, row(7, "yahoo", Y, { status: "expired" })])).toBe("2 accounts, 1 needs you");
    expect(say([gmail, row(8, "yahoo", "new@example.org")])).toBe("2 accounts, 1 with nobody ticked");
    expect(say([gmail], 1)).toBe("1 account, 1 password to delete");
    expect(say([], 1)).toBe("1 password to delete");
  });

  it("asks which service when there is no account, and Gmail's own start is behind its choice", async () => {
    await start({ rows: [] });
    expect(screen.getByTestId(IDS.emailChoose).textContent).toContain("With a password you make at Yahoo, just for Studio");
    click(IDS.emailChooseGmail);
    expect(pane()).toContain("Google");
    click(IDS.gmailBack);
    expect(screen.getByTestId(IDS.emailChoose)).toBeTruthy();
  });

  it("links an address of either service to its account", async () => {
    expect([...gmailAddressLinks({ connectors: [], mcp_connections: [gmail, yahoo] })]).toEqual([[G, "#/integrations/gmail/1"], [Y, "#/integrations/gmail/7"]]);
    await start({ hash: "#/integrations/gmail/7" });
    await waitFor(() => expect(pane()).toContain(`These ticks are for ${Y} only.`));
  });
});

describe("setting up Yahoo", () => {
  it("takes three steps, sends the password once, and leaves it nowhere", async () => {
    const { kernel } = await start({ rows: [gmail] });
    click(IDS.gmailAdd);
    click(IDS.emailChooseYahoo);
    type(IDS.yahooAddress, "sam");
    click(IDS.yahooAddressNext);
    expect(pane()).toContain("Type the whole address.");
    type(IDS.yahooAddress, Y);
    click(IDS.yahooAddressNext);
    expect(screen.getByTestId(IDS.gmailFor).textContent).toContain(Y);
    click(IDS.yahooOpenPage);
    await waitFor(() => expect(kernel.opened).toEqual([YAHOO_SECURITY_URL]));
    click(IDS.yahooHaveIt);
    expect(screen.getByTestId(IDS.yahooLimits)).toBeTruthy();
    click(IDS.yahooConnect);
    expect(pane()).toContain("Paste the app password here.");
    expect(requests(kernel, CONNECT)).toEqual([]);
    const field = screen.getByTestId(IDS.yahooPassword) as HTMLInputElement;
    expect(field.type).toBe("password");
    type(IDS.yahooPassword, ` ${PASSWORD} `);
    click(IDS.yahooConnect);
    await waitFor(() => expect(screen.getByTestId(IDS.emailSaid).textContent).toBe("Connected. Nobody can use it until you tick them."));
    expect(requests(kernel, CONNECT).map((r) => r.body)).toEqual([{ address: Y, password: PASSWORD }]);
    expect(document.documentElement.outerHTML).not.toContain(PASSWORD);
    expect(String(JSON.stringify(window.history.state))).not.toContain(PASSWORD);
    expect(pane()).toContain(`These ticks are for ${Y} only.`);
  });

  it("says a wrong password plainly, keeps the field, and tries again", async () => {
    const { kernel } = await start({ rows: [gmail] });
    const answer = deferred<ApiResult<unknown>>();
    kernel.fake.route(CONNECT, () => answer.promise);
    await toPassword();
    type(IDS.yahooPassword, PASSWORD);
    click(IDS.yahooConnect);
    click(IDS.yahooConnect);
    expect(requests(kernel, CONNECT)).toHaveLength(1);
    await act(async () => answer.resolve(refused(409, { error: "password_refused", message: "no" })));
    expect(screen.getByTestId(IDS.yahooFailed).textContent).toBe("Yahoo didn't accept that password. Nothing was saved. Copy it again, or make a new one. It isn't your normal Yahoo password.");
    expect((screen.getByTestId(IDS.yahooPassword) as HTMLInputElement).value).toBe(PASSWORD);
    expect(screen.getByTestId(IDS.yahooConnect).textContent).toBe("Try again");
    // The keyboard stays where the next password goes.
    expect(document.activeElement).toBe(screen.getByTestId(IDS.yahooPassword));
  });

  it("a connect that ends late doesn't touch the next address the owner is setting up", async () => {
    const { kernel, state } = await start({ rows: [gmail] });
    const answer = deferred<ApiResult<unknown>>();
    kernel.fake.route(CONNECT, () => answer.promise);
    await toPassword();
    type(IDS.yahooPassword, PASSWORD);
    click(IDS.yahooConnect);
    click(IDS.gmailBack);
    await toPassword("second@example.org");
    type(IDS.yahooPassword, "anothersecretpw");
    state.rows = [gmail, yahoo];
    await act(async () => answer.resolve(ok({ connection: yahoo, renewed: false })));
    expect(screen.getByTestId(IDS.gmailFor).textContent).toContain("second@example.org");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect((screen.getByTestId(IDS.yahooPassword) as HTMLInputElement).value).toBe("anothersecretpw");
    expect(screen.getByTestId(IDS.gmailFor).textContent).toContain("second@example.org");
  });

  it.each([
    ["yahoo_unreachable", 502, "Studio couldn't reach Yahoo's mail server."],
    ["yahoo_refused", 502, "It didn't say the password is wrong."],
    ["yahoo_unsupported", 502, "Yahoo's mail server doesn't offer what Studio needs."],
    ["keychain_failed", 500, "didn't take the password."],
    ["something_new", 500, "Yahoo Mail didn't connect."],
  ])("says what happened on %s, without blaming the password", async (error, status, words) => {
    const { kernel } = await start({ rows: [gmail] });
    kernel.fake.route(CONNECT, () => refused(status, { error }));
    await toPassword();
    type(IDS.yahooPassword, PASSWORD);
    click(IDS.yahooConnect);
    await waitFor(() => expect(screen.getByTestId(IDS.yahooFailed).textContent).toContain(words));
    expect(pane()).not.toContain("didn't accept that password");
  });

  it("goes back to the address when it is the address that is wrong, and names one that is connected", async () => {
    const { kernel } = await start({ rows: [gmail, yahoo] });
    click(IDS.gmailAdd);
    click(IDS.emailChooseYahoo);
    type(IDS.yahooAddress, Y.toUpperCase());
    click(IDS.yahooAddressNext);
    expect(pane()).toContain("This one is already connected.");
    kernel.fake.route(CONNECT, () => refused(422, { error: "country_not_supported" }));
    type(IDS.yahooAddress, "sam@yahoo.co.jp");
    click(IDS.yahooAddressNext);
    click(IDS.yahooHaveIt);
    type(IDS.yahooPassword, PASSWORD);
    click(IDS.yahooConnect);
    await waitFor(() => expect(pane()).toContain("Yahoo Japan is a separate service that Studio can't connect."));
    expect(screen.getByTestId(IDS.yahooAddress)).toBeTruthy();
  });

  it("says so when Yahoo offers no app password", async () => {
    await start({ rows: [gmail] });
    click(IDS.gmailAdd);
    click(IDS.emailChooseYahoo);
    type(IDS.yahooAddress, Y);
    click(IDS.yahooAddressNext);
    fireEvent.click(screen.getByRole("button", { name: "There is no “Create app password”" }));
    expect(screen.getByTestId(IDS.yahooMissing).textContent).toContain("Don't paste your normal Yahoo password instead.");
    click(IDS.yahooLookAgain);
    expect(screen.getByTestId(IDS.yahooOpenPage)).toBeTruthy();
  });
});

describe("after it is connected", () => {
  it("opens on the account Yahoo stopped accepting, and takes a new password for that one", async () => {
    const { kernel } = await start({ rows: [gmail, row(7, "yahoo", Y, { status: "expired" })] });
    expect(screen.getByTestId(IDS.mcpExpired).textContent).toContain(`Yahoo no longer accepts Studio's password for ${Y}.`);
    expect((screen.getByRole("checkbox", { name: `Wright: Search and read email in ${Y}` }) as HTMLInputElement).disabled).toBe(true);
    click(IDS.mcpReconnect);
    expect(screen.queryByTestId(IDS.yahooChangeAddress)).toBeNull();
    click(IDS.yahooHaveIt);
    type(IDS.yahooPassword, PASSWORD);
    click(IDS.yahooConnect);
    await waitFor(() => expect(screen.getByTestId(IDS.emailSaid).textContent).toBe("Connected again, with the same ticks."));
    expect(requests(kernel, CONNECT).map((r) => r.body)).toEqual([{ connection: 7, password: PASSWORD }]);
  });

  it("disconnects after a question, then reminds of the password at Yahoo until the owner says it is gone", async () => {
    const { kernel } = await start({ rows: [yahoo] });
    click(IDS.mcpDisconnect);
    const question = screen.getByRole("alertdialog");
    expect(question.textContent).toContain("Then delete the password at Yahoo.");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(requests(kernel, DISCONNECT)).toEqual([]);
    click(IDS.mcpDisconnect);
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /^Disconnect/ }));
    await waitFor(() => expect(screen.getByTestId(IDS.yahooLeft).textContent).toContain(`Yahoo keeps it valid for ${Y} until you delete it`));
    expect(requests(kernel, DISCONNECT).map((r) => r.body)).toEqual([{ connection: 7 }]);
    expect(meta()).toBe("Email1 password to delete");
    click(IDS.yahooDeleted);
    await waitFor(() => expect(screen.queryByTestId(IDS.yahooLeft)).toBeNull());
    expect(requests(kernel, DELETED).map((r) => r.body)).toEqual([{ connection: 7 }]);
  });

  it("keeps the reminder in view on a lone Gmail's page, and says a failed press", async () => {
    const { kernel } = await start({ rows: [gmail], former: [{ id: 7, kind: "yahoo", account_address: Y }] });
    kernel.fake.route(DELETED, () => refused(500, { error: "connector_failed" }));
    click(IDS.yahooDeleted);
    await waitFor(() => expect(within(screen.getByTestId(IDS.mcp)).getByRole("alert").textContent).toContain("Something failed inside the kernel"));
    expect(screen.getByTestId(IDS.yahooLeft)).toBeTruthy();
  });
});
