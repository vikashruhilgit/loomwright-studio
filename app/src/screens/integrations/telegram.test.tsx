// @vitest-environment jsdom
// Integrations, Telegram (D77 build 3): the messaging gateway's first channel. Create a bot (BotFather opens), paste
// the token (sent once, never shown or kept), pair with a one-time code and link, then Remote mode, the text mode,
// Unpair and Disconnect, each one call to the kernel. Over the scripted bridge of `test-support.tsx`; every value here
// is invented fixture data.
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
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
    await waitFor(() => expect(screen.getByTestId(IDS.telegramToken)).toBeTruthy());
    expect(screen.getByTestId(IDS.telegramToken).getAttribute("type")).toBe("password");
    select(IDS.telegramBotfather);
    expect(kernel.opened).toEqual(["https://t.me/BotFather"]);
    expect(screen.getByTestId(IDS.telegram).textContent).not.toMatch(/claude code/i);
  });

  it("Save token sends it once, clears the field and never shows it; a refusal is shown in words", async () => {
    const s = await start();
    fireEvent.click(await screen.findByRole("button", { name: "Set up Telegram" }));
    const field = (await waitFor(() => screen.getByTestId(IDS.telegramToken))) as HTMLInputElement;
    s.tokenAnswer = () => refused(422, { error: "token_refused", message: "Telegram refused this token" });
    fireEvent.change(field, { target: { value: BOT_TOKEN } });
    select(IDS.telegramSave);
    await waitFor(() => expect(screen.getByTestId(IDS.telegramNotice).textContent).toBe("Telegram refused this token"));
    s.tokenAnswer = () => ok({ telegram: (s.view = STORED) });
    select(IDS.telegramSave);
    await waitFor(() => expect(screen.getByTestId(IDS.telegramState).textContent).toBe("@studio_fixture_bot · not paired"));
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
    await waitFor(() => expect(screen.getByTestId(IDS.telegramState).textContent).toBe("@studio_fixture_bot · paired"), { timeout: 5_000 });
    expect(screen.queryByTestId(IDS.telegramPairing)).toBeNull();
    select(IDS.telegramRemote);
    await waitFor(() => expect(requests(s.kernel, "POST /gateway/remote").map((r) => r.body)).toEqual([{ on: true }]));
    await waitFor(() => expect((screen.getByTestId(IDS.telegramRemote) as HTMLInputElement).checked).toBe(true));
    select(IDS.telegramBrief);
    await waitFor(() => expect(screen.getByTestId(IDS.telegramBrief).getAttribute("aria-pressed")).toBe("true"));
    expect(requests(s.kernel, "PUT /gateway/telegram/text-mode").map((r) => r.body)).toEqual([{ text_mode: "brief" }]);
  });

  it("Unpair keeps the token; Disconnect deletes it", async () => {
    const s = await start(PAIRED);
    select(IDS.rowTelegram);
    await waitFor(() => screen.getByTestId(IDS.telegramUnpair));
    select(IDS.telegramUnpair);
    await waitFor(() => expect(screen.getByTestId(IDS.telegramState).textContent).toBe("@studio_fixture_bot · not paired"));
    select(IDS.telegramDisconnect);
    await waitFor(() => expect(screen.getByTestId(IDS.telegramToken)).toBeTruthy());
    expect(requests(s.kernel, "POST /gateway/telegram/unpair")).toHaveLength(1);
    expect(requests(s.kernel, "POST /gateway/telegram/disconnect")).toHaveLength(1);
  });

  it("a revoked token shows on the row and the pane", async () => {
    await start({ ...PAIRED, poll: "unauthorized" });
    await waitFor(() => expect(screen.getByTestId(IDS.rowTelegram).textContent).toContain("Needs a new token"));
    select(IDS.rowTelegram);
    await waitFor(() => expect(screen.getByTestId(IDS.telegramPoll).textContent).toContain("Telegram refused the stored token"));
  });
});
