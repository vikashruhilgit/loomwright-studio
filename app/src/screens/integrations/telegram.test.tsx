// @vitest-environment jsdom
// Integrations, Telegram (D77 build 3): the messaging gateway's first channel. Create a bot (BotFather opens), paste
// the token (sent once, never shown or kept), pair with a one-time code and link, then Remote mode, the text mode,
// Unpair and Disconnect, each one call to the kernel. Over the scripted bridge of `test-support.tsx`; every value here
// is invented fixture data.
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ApiRequest, TelegramChannelView } from "../../api/contract";
import { ok } from "../../store/fake-bridge";
import { INTEGRATIONS_TEST_IDS as IDS } from "./model";
import { createKernel, mountScreen, refused, requests } from "./test-support";
import type { Kernel } from "./test-support";

afterEach(() => {
  cleanup();
});

const BOT_TOKEN = "123456789:AAEfixtureFixtureFixtureFixture-xyz";
const CODE = "AbCdEfGhIjKlMnOpQrStUv";
const LINK = `https://t.me/studio_fixture_bot?start=${CODE}`;

interface Started {
  readonly kernel: Kernel;
  view: TelegramChannelView;
  remote: boolean;
  tokenAnswer: (req: ApiRequest) => unknown;
}

const NONE: TelegramChannelView = { token_stored: false, bot_username: null, paired: false, paired_at: null, text_mode: "full", status: null, poll: "no_token", pairing_until: null };
const STORED: TelegramChannelView = { ...NONE, token_stored: true, bot_username: "studio_fixture_bot", poll: "polling" };
const PAIRED: TelegramChannelView = { ...STORED, paired: true, paired_at: "2026-12-13T10:00:00.000Z", status: "connected" };

async function start(view: TelegramChannelView = NONE, remote = false): Promise<Started> {
  const kernel = createKernel({ connectors: () => ok({ connectors: [], mcp_connections: [] }) });
  const s: Started = { kernel, view, remote, tokenAnswer: () => ok({ telegram: (s.view = STORED) }) };
  const gateway = () => ok({ settings: { remote: s.remote, remote_since_event: null, send_after_minutes: null, outcomes: true, digest: false }, channels: [], open_messages: 0 });
  kernel.fake.route("GET /gateway/telegram", () => ok({ telegram: s.view }));
  kernel.fake.route("GET /gateway", gateway);
  kernel.fake.route("POST /gateway/remote", (req) => {
    s.remote = (req.body as { on: boolean }).on;
    return gateway();
  });
  kernel.fake.route("POST /gateway/telegram/token", (req) => s.tokenAnswer(req) as ReturnType<typeof ok>);
  kernel.fake.route("POST /gateway/telegram/pair", () => ok({ telegram: s.view, pairing: { code: CODE, link: LINK, expires_at: new Date(Date.now() + 600_000).toISOString() } }));
  kernel.fake.route("POST /gateway/telegram/unpair", () => ok({ telegram: (s.view = { ...STORED }) }));
  kernel.fake.route("POST /gateway/telegram/disconnect", () => ok({ telegram: (s.view = { ...NONE, status: "disconnected" }) }));
  kernel.fake.route("PUT /gateway/telegram/text-mode", (req) => ok({ telegram: (s.view = { ...s.view, text_mode: (req.body as { text_mode: "full" | "brief" }).text_mode }) }));
  await mountScreen(kernel);
  return s;
}

const select = (testId: string) => fireEvent.click(screen.getByTestId(testId));

describe("Telegram on Integrations (D77 build 3)", () => {
  it("lists Telegram; not connected, its pane opens BotFather and takes a token in a password field", async () => {
    const { kernel } = await start();
    // Nothing is connected, so it is offered on the first-time page.
    fireEvent.click(await screen.findByRole("button", { name: "Set up Telegram" }));
    expect(screen.getByTestId(IDS.rowTelegram).textContent).toContain("Not connected");
    // The pane says what it gives first; the steps and the field come with "Set up Telegram".
    expect(screen.getByRole("heading", { name: "Connect Telegram" })).toBeTruthy();
    expect(screen.queryByTestId(IDS.telegramToken)).toBeNull();
    select(IDS.telegramStart);
    expect(screen.getByTestId(IDS.telegramToken).getAttribute("type")).toBe("password");
    select(IDS.telegramBotfather);
    expect(kernel.opened).toEqual(["https://t.me/BotFather"]);
    expect(screen.getByTestId(IDS.telegram).textContent).not.toMatch(/claude code/i);
  });

  it("Save token sends it once, clears the field and never shows it; a refusal is shown in words", async () => {
    const s = await start();
    fireEvent.click(await screen.findByRole("button", { name: "Set up Telegram" }));
    select(IDS.telegramStart);
    const field = screen.getByTestId(IDS.telegramToken) as HTMLInputElement;
    s.tokenAnswer = () => refused(422, { error: "token_refused", message: "Telegram refused this token" });
    fireEvent.change(field, { target: { value: BOT_TOKEN } });
    select(IDS.telegramSave);
    await waitFor(() => expect(screen.getByTestId(IDS.telegramNotice).textContent).toBe("Telegram refused this token. Nothing was saved."));
    s.tokenAnswer = () => ok({ telegram: (s.view = STORED) });
    select(IDS.telegramSave);
    await waitFor(() => expect(screen.getByTestId(IDS.telegramState).textContent).toContain("One step left: pair your phone"));
    expect(requests(s.kernel, "POST /gateway/telegram/token").map((r) => r.body)).toEqual([{ token: BOT_TOKEN }, { token: BOT_TOKEN }]);
    expect(document.body.innerHTML).not.toContain(BOT_TOKEN.split(":")[1]);
  });

  it("Pair shows the /start code and opens the kernel's link; once the phone pairs, Remote mode and the text mode show", async () => {
    const s = await start(STORED);
    select(IDS.rowTelegram);
    await waitFor(() => screen.getByTestId(IDS.telegramPair));
    select(IDS.telegramPair);
    await waitFor(() => expect(screen.getByTestId(IDS.telegramCode).textContent).toBe(`/start ${CODE}`));
    select(IDS.telegramOpenLink);
    expect(s.kernel.opened).toEqual([LINK]);
    // The owner's /start lands: the pane's next read shows the pairing.
    s.view = PAIRED;
    await waitFor(() => expect(screen.getByTestId(IDS.telegramState).textContent).toContain("Connected to your phone"), { timeout: 5_000 });
    expect(screen.queryByTestId(IDS.telegramPairing)).toBeNull();
    select(IDS.telegramRemote);
    await waitFor(() => expect(requests(s.kernel, "POST /gateway/remote").map((r) => r.body)).toEqual([{ on: true }]));
    await waitFor(() => expect((screen.getByTestId(IDS.telegramRemote) as HTMLInputElement).checked).toBe(true));
    select(IDS.telegramBrief);
    await waitFor(() => expect((screen.getByTestId(IDS.telegramBrief) as HTMLInputElement).checked).toBe(true));
    expect(requests(s.kernel, "PUT /gateway/telegram/text-mode").map((r) => r.body)).toEqual([{ text_mode: "brief" }]);
  });

  it("Unpair keeps the token; Disconnect asks first, then deletes it", async () => {
    const s = await start(PAIRED);
    select(IDS.rowTelegram);
    await waitFor(() => screen.getByTestId(IDS.telegramUnpair));
    select(IDS.telegramUnpair);
    await waitFor(() => expect(screen.getByTestId(IDS.telegramState).textContent).toContain("One step left: pair your phone"));
    select(IDS.telegramDisconnect);
    const confirm = screen.getByRole("alertdialog", { name: "Disconnect Telegram?" });
    expect(confirm.textContent).toContain("Studio's questions stop going to your phone. You can still answer them here.");
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    select(IDS.telegramDisconnect);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(requests(s.kernel, "POST /gateway/telegram/disconnect")).toHaveLength(0);
    select(IDS.telegramDisconnect);
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(screen.getByTestId(IDS.telegramStart)).toBeTruthy());
    expect(requests(s.kernel, "POST /gateway/telegram/unpair")).toHaveLength(1);
    expect(requests(s.kernel, "POST /gateway/telegram/disconnect")).toHaveLength(1);
  });

  it("pairing another phone shows its code while the first stays paired, and ends when the new phone answers", async () => {
    const s = await start(PAIRED);
    select(IDS.rowTelegram);
    await waitFor(() => screen.getByTestId(IDS.telegramPair));
    select(IDS.telegramPair);
    await waitFor(() => expect(screen.getByTestId(IDS.telegramCode).textContent).toBe(`/start ${CODE}`));
    expect(screen.getByTestId(IDS.telegramState).textContent).toContain("Pair another phone");
    s.view = { ...PAIRED, paired_at: "2026-12-25T10:00:00.000Z" };
    await waitFor(() => expect(screen.queryByTestId(IDS.telegramPairing)).toBeNull(), { timeout: 5_000 });
    expect(screen.getByTestId(IDS.telegramState).textContent).toContain("Connected to your phone");
  });

  it("a revoked token shows on the row and the pane", async () => {
    await start({ ...PAIRED, poll: "unauthorized" });
    await waitFor(() => expect(screen.getByTestId(IDS.rowTelegram).textContent).toContain("Needs a new token"));
    select(IDS.rowTelegram);
    await waitFor(() => expect(screen.getByTestId(IDS.telegramPoll).textContent).toContain("Telegram no longer accepts this bot's token"));
  });
});

describe("Telegram's page keeps up (D312)", () => {
  it("shows a pairing the gateway reports, without a press", async () => {
    const s = await start(STORED);
    select(IDS.rowTelegram);
    await waitFor(() => expect(screen.getByTestId(IDS.telegramState).textContent).toContain("One step left"));
    s.view = PAIRED;
    await act(async () => s.kernel.fake.emit({ type: "event", id: 1, at: "2026-12-13T10:00:00.000Z", kind: "gateway_channel_paired", session_id: null, task_id: null, payload: {} }));
    await waitFor(() => expect(screen.getByTestId(IDS.telegramState).textContent).toContain("Connected to your phone"));
  });

  it("a setup it couldn't read offers Try again", async () => {
    const kernel = createKernel({ connectors: () => ok({ connectors: [], mcp_connections: [] }) });
    kernel.fake.route("GET /gateway", () => ok({ settings: { remote: false }, channels: [], open_messages: 0 }));
    kernel.fake.route("GET /gateway/telegram", () => refused(500, { error: "keychain_failed", message: "the keychain didn't answer" }));
    await mountScreen(kernel);
    fireEvent.click(await screen.findByTestId(IDS.rowTelegram));
    const again = await screen.findByTestId(IDS.telegramRetry);
    kernel.fake.route("GET /gateway/telegram", () => ok({ telegram: PAIRED }));
    fireEvent.click(again);
    await waitFor(() => expect(screen.getByTestId(IDS.telegramState).textContent).toContain("Connected to your phone"));
  });

  it("a code that ran out says so and offers a new one, and no longer waits for the phone", async () => {
    const s = await start(STORED);
    s.kernel.fake.route("POST /gateway/telegram/pair", () => ok({ telegram: s.view, pairing: { code: CODE, link: LINK, expires_at: new Date(Date.now() + 300).toISOString() } }));
    select(IDS.rowTelegram);
    fireEvent.click(await screen.findByTestId(IDS.telegramPair));
    await screen.findByText("Waiting for your phone…");
    await waitFor(() => expect(screen.getByTestId(IDS.telegramState).textContent).toContain("The code ran out before a phone answered. Make a new one."));
    expect(screen.queryByText("Waiting for your phone…")).toBeNull();
    expect(screen.queryByTestId(IDS.telegramOpenLink)).toBeNull();
    expect(screen.getByTestId(IDS.telegramPair).textContent).toBe("New code");
  });
});
