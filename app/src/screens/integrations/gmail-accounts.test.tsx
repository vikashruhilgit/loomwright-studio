// @vitest-environment jsdom
// Integrations, several Gmail accounts (D226, part 5): one row in the list and every account inside it; each account's own
// ticks, sign-in and Disconnect, named to the kernel by its row's number; adding one, leaving it unfinished and removing it;
// and the link to one account, also when it is gone. Over the scripted bridge of `test-support.tsx`; every value is invented.
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { McpConnection, McpFormerAccount, McpSetup, RosterEntry } from "../../api/contract";
import { ok } from "../../store/fake-bridge";
import { gmailAddressLinks } from "./gmail-link";
import { INTEGRATIONS_TEST_IDS as IDS, gmailRowMeta } from "./model";
import { agent, createKernel, emit, mountScreen, requests } from "./test-support";

const A = "sam@example.test";
const B = "studio@example.test";
const C = "third@example.test";
const CONNECT = "POST /connectors/mcp/:kind/connect";
const DISCONNECT = "POST /connectors/mcp/:kind/disconnect";
const REMOVE = "POST /connectors/mcp/:kind/setup/remove";
const SET = "POST /agents/:id/set";
const READ = ["email_search", "email_read"];

beforeEach(() => {
  window.location.hash = "";
});
afterEach(cleanup);

const row = (id: number, address: string, overrides: Partial<McpConnection> = {}): McpConnection => ({
  id,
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
  account_address: address,
  first: id === 1,
  ...overrides,
});

const holder = (id: string, name: string, mailboxes: Record<string, readonly string[]>): RosterEntry => ({ ...agent(id, name, []), connector_grants: { gmail: Object.values(mailboxes).flat(), mailboxes }, open_access: [] });
const CREW = [holder("wright", "Wright", { [A]: READ, [B]: READ }), holder("mason", "Mason", { [A]: READ })];

async function start({ rows = [row(1, A), row(2, B)], former = [], kept = null, roster = CREW, hash = "", open = true }: { rows?: McpConnection[]; former?: McpFormerAccount[]; kept?: McpSetup | null; roster?: RosterEntry[]; hash?: string; open?: boolean } = {}) {
  const state = { rows, former, kept };
  const kernel = createKernel({ roster, connectors: () => ok({ connectors: [], mcp_connections: state.rows, mcp_former: state.former }) });
  kernel.fake.route(CONNECT, (req) => {
    const body = (req.body ?? {}) as { another?: boolean; connection?: number; account_address?: string };
    if (body.connection === undefined) state.kept = { connection: 9, account_address: body.account_address ?? state.kept?.account_address ?? null, signed_in_as: null };
    return ok({ authorize_url: "https://accounts.example.test/authorize?state=x", expires_at: new Date(Date.now() + 600_000).toISOString() });
  });
  kernel.fake.route("POST /connectors/mcp/:kind/connect/cancel", () => ok({ cancelled: true }));
  kernel.fake.route("GET /connectors/mcp/:kind/setup", () => ok({ setup: state.kept }));
  kernel.fake.route(REMOVE, () => {
    state.kept = null;
    return ok({ setup: null });
  });
  kernel.fake.route(DISCONNECT, (req) => {
    const { connection } = (req.body ?? {}) as { connection?: number };
    state.rows = state.rows.filter((r) => r.id !== connection);
    return ok({ connector: {}, service_told: true });
  });
  window.location.hash = hash;
  await mountScreen(kernel);
  if (open && hash === "") click(IDS.rowGmail);
  await waitFor(() => expect(screen.getByTestId(IDS.mcp).getAttribute("data-state")).not.toBe("loading"));
  await waitFor(() => expect(requests(kernel, "GET /connectors/mcp/:kind/setup").length).toBeGreaterThan(0));
  return { kernel, state };
}

const click = (id: string) => fireEvent.click(screen.getByTestId(id));
const accountRows = () => screen.getAllByTestId(IDS.gmailAccountRow);
const words = () => accountRows().map((el) => within(el).getAllByRole("button")[0]?.textContent);
const opened = () => accountRows().filter((el) => el.dataset["open"] === "true").map((el) => el.querySelector("b")?.textContent);
const toggle = (at: number) => fireEvent.click(within(accountRows()[at] as HTMLElement).getAllByRole("button")[0] as HTMLElement);
const meta = () => screen.getByTestId(IDS.rowGmail).textContent;
const pane = () => screen.getByTestId(IDS.mcp).textContent ?? "";

describe("one row, every account inside", () => {
  it("lists each account with who can use it, one open at a time, each with its own ticks", async () => {
    const { kernel } = await start();
    expect(meta()).toBe("Email2 accounts");
    expect(pane()).toContain("2 accounts connected");
    expect(words()).toEqual([`${A} GmailWright and Mason can use it`, `${B} GmailWright can use it`]);
    expect(opened()).toEqual([A]);
    expect(pane()).toContain(`These ticks are for ${A} only.`);
    toggle(1);
    expect(opened()).toEqual([B]);
    const box = screen.getByRole("checkbox", { name: `Mason: Search and read email in ${B}` });
    expect((box as HTMLInputElement).checked).toBe(false);
    kernel.fake.route(SET, () => ok({ agent: {}, field: "connectors", old: null, new: null, changed: true }));
    fireEvent.click(box);
    await waitFor(() => expect(requests(kernel, SET).map((r) => [r.params?.["id"], r.body])).toEqual([["mason", { field: "connectors", value: `gmail/${B}:email_search,email_read` }]]));
    toggle(1);
    expect(opened()).toEqual([]);
  });

  it("opens on the account that needs the owner, and reconnects that one only", async () => {
    const { kernel, state } = await start({ rows: [row(1, A), row(2, B, { status: "expired" })] });
    expect(meta()).toBe("Email2 accounts, 1 needs you");
    expect(opened()).toEqual([B]);
    expect(screen.getByTestId(IDS.mcpExpired).textContent).toContain(`Google ended Studio's sign-in for ${B}.`);
    click(IDS.mcpReconnect);
    await waitFor(() => expect(screen.getByTestId(IDS.mcpWait).textContent).toContain(`Choose ${B}`));
    expect(requests(kernel, CONNECT).map((r) => r.body)).toEqual([{ connection: 2 }]);
    // The other account working is not the one that was asked for.
    act(() => emit(kernel, "connector_status", { connector_id: 1, kind: "gmail", status: "connected" }));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId(IDS.mcpWait)).not.toBeNull();
    state.rows = [row(1, A), row(2, B)];
    act(() => emit(kernel, "connector_status", { connector_id: 2, kind: "gmail", status: "connected" }));
    await waitFor(() => expect(opened()).toEqual([B]), { timeout: 4000 });
  });

  it("disconnects one by its number, and the question names the account that stays", async () => {
    const { kernel } = await start();
    toggle(1);
    fireEvent.click(screen.getByRole("button", { name: `Disconnect ${B}` }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain(`Disconnect ${B}?`);
    expect(dialog.textContent).toContain(`${A} stays connected, with the same ticks.`);
    fireEvent.click(within(dialog).getByRole("button", { name: /^Disconnect/ }));
    await waitFor(() => expect(requests(kernel, DISCONNECT).map((r) => r.body)).toEqual([{ connection: 2 }]));
    await waitFor(() => expect(screen.getByTestId(IDS.mcp).getAttribute("data-state")).toBe("connected"));
    expect(screen.getByTestId(IDS.mcpAccount).textContent).toBe(A);
  });
});

describe("adding one", () => {
  it("one account keeps its page, with one line more; the new one is asked for by address, and never twice", async () => {
    const { kernel, state } = await start({ rows: [row(1, A)] });
    expect(meta()).toBe("Email2 of 2 can use it");
    expect(screen.queryByTestId(IDS.gmailAccounts)).toBeNull();
    click(IDS.gmailAdd);
    click(IDS.emailChooseGmail);
    expect(screen.getByTestId(IDS.gmailSetup).textContent).toContain("Add another account");
    expect(document.activeElement).toBe(screen.getByTestId(IDS.gmailAddress));
    const say = (value: string) => {
      fireEvent.change(screen.getByTestId(IDS.gmailAddress), { target: { value } });
      click(IDS.gmailAddressNext);
    };
    say("SAM@example.test");
    expect(pane()).toContain("SAM@example.test is already connected. Open it to change who can use it.");
    say(B);
    expect(screen.getByTestId(IDS.gmailFor).textContent).toContain(B);
    click(IDS.gmailHaveKey);
    fireEvent.change(screen.getByTestId(IDS.gmailClientId), { target: { value: "1-x.apps.googleusercontent.com" } });
    fireEvent.change(screen.getByTestId(IDS.gmailClientSecret), { target: { value: "GOCSPX-fixture" } });
    click(IDS.gmailContinue);
    await waitFor(() => expect(screen.getByTestId(IDS.mcpWait)).toBeTruthy());
    expect(requests(kernel, CONNECT).at(-1)?.body).toEqual({ another: true, client_id: "1-x.apps.googleusercontent.com", client_secret: "GOCSPX-fixture", account_address: B });
    expect(meta()).toBe("Email1 account, 1 waiting in your browser");
    // The first account can be looked at meanwhile.
    click(IDS.gmailBack);
    expect(pane()).toContain("1 account connected, 1 being set up");
    expect(opened()).toEqual([A]);
    state.rows = [row(1, A), row(9, B)];
    act(() => emit(kernel, "connector_status", { connector_id: 9, kind: "gmail", status: "connected" }));
    await waitFor(() => expect(opened()).toEqual([B]), { timeout: 4000 });
    expect(words()).toHaveLength(2);
    // A next one starts from the first step.
    click(IDS.gmailAdd);
    click(IDS.emailChooseGmail);
    expect(screen.getByTestId(IDS.gmailSetup).getAttribute("data-step")).toBe("1");
    expect((screen.getByTestId(IDS.gmailAddress) as HTMLInputElement).value).toBe("");
    click(IDS.gmailLeave);
    expect(words()).toHaveLength(2);
  });

  it("a setup left at Google's page waits in the list, and removing it names what stays", async () => {
    const { kernel } = await start({ rows: [row(1, A)], kept: { connection: 9, account_address: B, signed_in_as: null } });
    await waitFor(() => expect(meta()).toBe("Email1 account, 1 setup not finished"));
    expect(words()).toEqual([`${A} GmailWright and Mason can use it`, `${B} GmailSetup not finished`]);
    // The begun one is opened, never a second beside it.
    click(IDS.gmailAdd);
    expect(screen.getByTestId(IDS.emailChooseGmail).textContent).toContain("You began this one.");
    click(IDS.gmailBack);
    toggle(1);
    expect(pane()).toContain("One step left: allow Studio at Google");
    click(IDS.gmailRemove);
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("No sign-in was finished, so no email was ever read.");
    expect(dialog.textContent).toContain(`${A} stays connected`);
    fireEvent.click(within(dialog).getByRole("button", { name: /^Remove this setup/ }));
    await waitFor(() => expect(screen.getByTestId(IDS.mcp).getAttribute("data-state")).toBe("connected"));
    expect(requests(kernel, REMOVE)).toHaveLength(1);
    expect(requests(kernel, DISCONNECT)).toHaveLength(0);
  });

  it("a sign-in as another account than the one typed offers that one, on the setup's own page", async () => {
    await start({ rows: [row(1, A)], kept: { connection: 9, account_address: B, signed_in_as: C } });
    await waitFor(() => expect(accountRows()).toHaveLength(2));
    toggle(1);
    expect(screen.getByTestId(IDS.gmailOtherAccount).textContent).toContain(`Set up ${C} instead`);
  });
});

describe("a link to one account", () => {
  it("opens it, whichever needs the owner", async () => {
    await start({ rows: [row(1, A), row(2, B, { status: "expired" })], hash: "#/integrations/gmail/1" });
    await waitFor(() => expect(opened()).toEqual([A]));
    act(() => {
      window.location.hash = "#/integrations/gmail/2";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await waitFor(() => expect(opened()).toEqual([B]));
  });

  it("says when it is gone, and opens no other in its place", async () => {
    await start({ hash: "#/integrations/gmail/7", former: [{ id: 7, kind: "gmail", account_address: C }] });
    await waitFor(() => expect(screen.getByTestId(IDS.gmailGone).textContent).toContain(`${C} isn't connected any more. You disconnected it`));
    expect(opened()).toEqual([]);
    toggle(0);
    expect(screen.queryByTestId(IDS.gmailGone)).toBeNull();
  });

  it("an account connected again under another number is the one it opens; an unknown number names nobody", async () => {
    await start({ hash: "#/integrations/gmail/7", former: [{ id: 7, kind: "gmail", account_address: B.toUpperCase() }] });
    await waitFor(() => expect(opened()).toEqual([B]));
    act(() => {
      window.location.hash = "#/integrations/gmail/99";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await waitFor(() => expect(screen.getByTestId(IDS.gmailGone).textContent).toContain("That account isn't connected any more. There is nothing to show"));
  });
});

describe("the words of the row, and the known addresses", () => {
  it("what needs the owner comes before who can use it", () => {
    const [a, b] = [row(1, A), row(2, B)];
    const ended = row(2, B, { status: "expired" });
    const text = (...args: Parameters<typeof gmailRowMeta>) => gmailRowMeta(...args)?.text;
    expect(text([], "none", false, CREW)).toBeUndefined();
    expect(text([], "unfinished", false, CREW)).toBe("Setup not finished");
    expect(text([a], "none", false, CREW)).toBeUndefined();
    expect(text([a, ended], "unfinished", false, CREW)).toBe("2 accounts, 1 needs you");
    expect(text([a, b, row(3, C)], "none", false, CREW)).toBe("3 accounts, 1 with nobody ticked");
    expect(text([a, b], "none", false, CREW)).toBe("2 accounts");
  });

  it("an address links to the account it is now; one account alone needs no link", () => {
    const answer = { connectors: [], mcp_connections: [row(1, A), row(2, B)], mcp_former: [{ id: 7, kind: "gmail" as const, account_address: B }, { id: 8, kind: "gmail" as const, account_address: C }] };
    expect([...gmailAddressLinks(answer)]).toEqual([[B, "#/integrations/gmail/2"], [C, "#/integrations/gmail/8"], [A, "#/integrations/gmail/1"]]);
    expect(gmailAddressLinks({ connectors: [], mcp_connections: [row(1, A)] }).size).toBe(0);
  });
});
