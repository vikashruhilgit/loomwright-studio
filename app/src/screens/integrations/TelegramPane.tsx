// D77 build 3: Telegram on Integrations, the messaging gateway's first channel. The owner answers Studio's decisions from
// a phone chat. Setup with no terminal step (§8):
//
//   1. Create a bot: BotFather opens in the browser (`https://t.me/BotFather`, on the main process's allowlist), and
//      the three steps are spelled out.
//   2. Paste the token: read once from an uncontrolled password field and sent to the kernel, which checks it with
//      Telegram and keeps it in the Keychain only. It is never kept here, echoed or logged.
//   3. Pair: a one-time code good for 10 minutes and the `t.me/<bot>?start=<code>` link that sends it. The first
//      `/start <code>` from a private chat pins that account; everything else is refused by the kernel.
//
// Once paired: Remote mode (every decision goes to the phone as it is held; `/away` and `/back` do the same from the
// chat), the text mode (C8: full by default, brief sends no approval buttons), Unpair (the token stays) and Disconnect
// (the token goes too). Every write goes to the kernel and the pane shows the kernel's answer, never a local edit.
//
// Every string from the kernel or Telegram (the bot's @username) is untrusted data: a React text child, never markup.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ApiRequest, ApiResult, GatewayResponse, StudioBridge, TelegramChannelView, TelegramPairResponse, TelegramResponse } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { timeText } from "../../components/format";
import { type Reply, type RowDot, CANT_CHECK, INTEGRATIONS_TEST_IDS as IDS, replyOf, replyText } from "./model";
import { Bar, Loading } from "../../components/Loader/Loader";

const BOTFATHER = "https://t.me/BotFather";
/** While a pairing code is live, the pane asks the kernel again this often, so a pairing from the phone shows. */
export const PAIRING_POLL_MS = 3_000;

async function call<R>(api: StudioBridge, request: ApiRequest): Promise<Reply<R>> {
  let result: ApiResult<R> | undefined;
  try {
    result = await api.request<R>(request);
  } catch {
    result = undefined;
  }
  return replyOf(result);
}

export interface TelegramRead {
  readonly telegram: TelegramChannelView | undefined;
  readonly remote: boolean | undefined;
  /** Why the last read failed, when it did. */
  readonly error: string | undefined;
}

/** `GET /gateway/telegram` and `GET /gateway` (Remote mode), read on mount and on `refetch`. */
export function useTelegram(api: StudioBridge): { readonly read: TelegramRead; readonly refetch: () => void; readonly replace: (view: TelegramChannelView) => void } {
  const [read, setRead] = useState<TelegramRead>({ telegram: undefined, remote: undefined, error: undefined });
  const generation = useRef(0);
  const refetch = useCallback(() => {
    generation.current += 1;
    const mine = generation.current;
    void Promise.all([call<TelegramResponse>(api, { method: "GET", path: "/gateway/telegram" }), call<GatewayResponse>(api, { method: "GET", path: "/gateway" })]).then(([t, g]) => {
      if (generation.current !== mine) return;
      setRead((prev) => ({
        telegram: t.kind === "ok" ? t.body.telegram : prev.telegram,
        remote: g.kind === "ok" ? g.body.settings.remote : prev.remote,
        error: t.kind === "ok" ? undefined : replyText(t),
      }));
    });
  }, [api]);
  useEffect(() => {
    refetch();
    return () => {
      generation.current += 1;
    };
  }, [refetch]);
  const replace = useCallback((view: TelegramChannelView) => setRead((prev) => ({ ...prev, telegram: view, error: undefined })), []);
  return { read, refetch, replace };
}

/** The list row's dot and words. */
export function telegramRowMeta(read: TelegramRead, offline: boolean): { readonly dot: RowDot; readonly text: string } {
  const t = read.telegram;
  if (offline) return { dot: "none", text: CANT_CHECK };
  if (t === undefined) return { dot: "none", text: read.error === undefined ? "Checking…" : CANT_CHECK };
  if (t.token_stored !== true) return { dot: "none", text: "Not connected" };
  if (!t.paired) return { dot: "waiting", text: "Your phone isn't paired yet" };
  if (t.poll === "unauthorized") return { dot: "danger", text: "Needs a new token" };
  if (t.poll === "unreachable" || t.poll === "conflict") return { dot: "danger", text: "Can't reach Telegram" };
  return { dot: "ok", text: read.remote === true ? "Questions go to your phone" : "Connected, sending is off" };
}

/** How the long poll stands, in words, or nothing when it is fine. */
function pollLine(t: TelegramChannelView): string | undefined {
  switch (t.poll) {
    case "unauthorized":
      return "Telegram refused the stored token (it was revoked, or the bot deleted). Paste a new token from @BotFather.";
    case "unreachable":
      return "Telegram can't be reached right now. Studio keeps trying; decisions stay answerable here.";
    case "conflict":
      return "Another program is reading this bot's messages (or a webhook is set on it). Give Studio its own bot.";
    case "keychain_failed":
      return "The Keychain couldn't be read for the token. Studio tries again in a minute.";
    default:
      return undefined;
  }
}

function timeOf(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : timeText(d, { hour: "2-digit", minute: "2-digit" });
}

export interface TelegramPaneProps {
  readonly api: StudioBridge;
  readonly read: TelegramRead;
  readonly offline: boolean;
  readonly refetch: () => void;
  readonly replace: (view: TelegramChannelView) => void;
}

export function TelegramPane({ api, read, offline, refetch, replace }: TelegramPaneProps) {
  const t = read.telegram;
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [pairing, setPairing] = useState<TelegramPairResponse["pairing"] | undefined>(undefined);
  const [filled, setFilled] = useState(false);
  const tokenRef = useRef<HTMLInputElement>(null);
  const fieldId = useId();

  // A pairing in flight: ask again until the phone's /start lands (or the code expires).
  const waiting = pairing !== undefined && t?.paired !== true;
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(refetch, PAIRING_POLL_MS);
    return () => window.clearInterval(timer);
  }, [waiting, refetch]);
  useEffect(() => {
    if (t?.paired === true) setPairing(undefined);
  }, [t?.paired]);

  const write = async <R extends TelegramResponse>(request: ApiRequest, onOk?: (body: R) => void): Promise<void> => {
    setBusy(true);
    setNotice(undefined);
    const reply = await call<R>(api, request);
    setBusy(false);
    if (reply.kind === "ok") {
      replace(reply.body.telegram);
      onOk?.(reply.body);
    } else {
      setNotice(replyText(reply));
    }
    refetch();
  };

  const saveToken = (): void => {
    const token = tokenRef.current?.value.trim() ?? "";
    if (token === "") return;
    void write({ method: "POST", path: "/gateway/telegram/token", body: { token } }, () => {
      if (tokenRef.current !== null) tokenRef.current.value = "";
      setFilled(false);
    });
  };
  const pair = (): void => void write<TelegramPairResponse>({ method: "POST", path: "/gateway/telegram/pair", body: {} }, (body) => setPairing(body.pairing));
  const unpair = (): void => void write({ method: "POST", path: "/gateway/telegram/unpair", body: {} }, () => setPairing(undefined));
  const disconnect = (): void => void write({ method: "POST", path: "/gateway/telegram/disconnect", body: {} }, () => setPairing(undefined));
  const textMode = (mode: "full" | "brief"): void => void write({ method: "PUT", path: "/gateway/telegram/text-mode", body: { text_mode: mode } });
  const setRemote = async (on: boolean): Promise<void> => {
    setBusy(true);
    setNotice(undefined);
    const reply = await call<GatewayResponse>(api, { method: "POST", path: "/gateway/remote", body: { on } });
    setBusy(false);
    if (reply.kind !== "ok") setNotice(replyText(reply));
    refetch();
  };
  const open = (url: string): void => {
    void api.openExternal?.(url);
  };

  const disabled = offline || busy;
  let body;
  if (t === undefined) {
    body = read.error === undefined ? (
      <Loading text="Reading Telegram's setup…" className="integrations-loading">
        <Bar className="integrations-skel integrations-skel-title" />
        <Bar className="integrations-skel" move={0} />
      </Loading>
    ) : (
      <div className="integrations-empty" data-testid={IDS.telegramError}>
        <h2>Status unknown</h2>
        <p>{`Couldn't read Telegram's setup: ${read.error}`}</p>
      </div>
    );
  } else if (t.token_stored !== true) {
    body = (
      <>
        <div className="integrations-dhead">
          <h2>Telegram</h2>
          <span className="integrations-cap">optional</span>
        </div>
        <p>Answer Studio's approvals and questions from your phone. Decisions go to Telegram only in Remote mode, or by a timer you set; nothing streams.</p>
        <ol className="integrations-steps">
          <li>
            Open <strong>@BotFather</strong> in Telegram, send <span className="integrations-mono">/newbot</span>, and pick a name and a username for Studio's bot.{" "}
            <Button variant="secondary" disabled={api.openExternal === undefined} onClick={() => open(BOTFATHER)} data-testid={IDS.telegramBotfather}>
              Open BotFather
            </Button>
          </li>
          <li>Copy the token BotFather sends back (it looks like 123456789:AAE…) and paste it here. Studio keeps it in the Keychain only.</li>
          <li>Pair your own chat with the bot, in one tap.</li>
        </ol>
        {t.token_stored === null ? <p className="integrations-notice" data-tone="danger">The Keychain couldn't be read to check for a stored token.</p> : null}
        <form
          className="integrations-sec"
          onSubmit={(event) => {
            event.preventDefault();
            saveToken();
          }}
        >
          <label className="field-label" htmlFor={fieldId}>
            Bot token
          </label>
          <div className="field" data-variant="text">
            <input
              ref={tokenRef}
              id={fieldId}
              className="field-control"
              type="password"
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="off"
              disabled={disabled}
              data-testid={IDS.telegramToken}
              onChange={(event) => setFilled(event.currentTarget.value.trim() !== "")}
            />
          </div>
          <div className="integrations-actions">
            <Button type="submit" variant="primary" disabled={disabled || !filled} data-testid={IDS.telegramSave}>
              {busy ? "Checking with Telegram…" : "Save token"}
            </Button>
          </div>
        </form>
      </>
    );
  } else {
    const problem = pollLine(t);
    const bot = t.bot_username === null ? "your bot" : `@${t.bot_username}`;
    body = (
      <>
        <div className="integrations-dhead">
          <h2>Telegram</h2>
          <span className="integrations-cap" data-testid={IDS.telegramState}>
            {t.paired ? `${bot} · paired` : `${bot} · not paired`}
          </span>
        </div>
        {problem === undefined ? null : (
          <p className="integrations-notice" data-tone="danger" role="alert" data-testid={IDS.telegramPoll}>
            {problem}
          </p>
        )}
        {t.paired ? (
          <>
            <p>{`Your Telegram account is paired with ${bot}. Only that account, in its private chat with the bot, is accepted.`}</p>
            <label className="integrations-check">
              <input type="checkbox" checked={read.remote === true} disabled={disabled || read.remote === undefined} onChange={(event) => void setRemote(event.currentTarget.checked)} data-testid={IDS.telegramRemote} />
              <span>Remote mode: send every decision to Telegram the moment it's held (from the chat: /away and /back).</span>
            </label>
            <div className="integrations-sec">
              <p className="integrations-label">Card text</p>
              <div className="integrations-chips" role="group" aria-label="Card text">
                <button type="button" className="integrations-chip" aria-pressed={t.text_mode === "full"} disabled={disabled} onClick={() => textMode("full")} data-testid={IDS.telegramFull}>
                  Full
                </button>
                <button type="button" className="integrations-chip" aria-pressed={t.text_mode === "brief"} disabled={disabled} onClick={() => textMode("brief")} data-testid={IDS.telegramBrief}>
                  Brief
                </button>
              </div>
              <p className="integrations-cap">Full sends each card as Studio shows it, with its buttons. Brief sends the header and project only, with no buttons: answer in Studio. Card text leaves this Mac for Telegram's servers.</p>
            </div>
            <p className="integrations-cap">This chat can do what you can do in Studio. Turn on Telegram's two-step verification, and Unpair here if the phone is lost.</p>
          </>
        ) : pairing === undefined ? (
          <p>{`Pair your own Telegram account with ${bot}: Studio makes a one-time code good for 10 minutes.`}</p>
        ) : (
          <div className="integrations-sec" data-testid={IDS.telegramPairing}>
            <p>{`Within 10 minutes (until ${timeOf(pairing.expires_at)}), open the link on the phone or Mac where your Telegram is, and press Start. Or send this to ${bot} in a private chat:`}</p>
            <p className="integrations-mono" data-testid={IDS.telegramCode}>{`/start ${pairing.code}`}</p>
            <div className="integrations-actions">
              <Button variant="primary" disabled={api.openExternal === undefined} onClick={() => open(pairing.link)} data-testid={IDS.telegramOpenLink}>
                Open the pairing link
              </Button>
            </div>
            <p className="integrations-cap" role="status">
              Waiting for your /start…
            </p>
          </div>
        )}
        <div className="integrations-actions">
          <Button variant={t.paired ? "secondary" : "primary"} disabled={disabled} onClick={pair} data-testid={IDS.telegramPair}>
            {t.paired ? "Pair again" : pairing === undefined ? "Pair" : "New code"}
          </Button>
          {t.paired ? (
            <Button variant="secondary" disabled={disabled} onClick={unpair} data-testid={IDS.telegramUnpair}>
              Unpair
            </Button>
          ) : null}
          <Button variant="secondary" disabled={disabled} onClick={disconnect} data-testid={IDS.telegramDisconnect}>
            Disconnect
          </Button>
        </div>
      </>
    );
  }

  return (
    <div className="integrations-detail" aria-label="Telegram" data-testid={IDS.telegram}>
      {notice === undefined ? null : (
        <p className="integrations-notice" data-tone="danger" role="alert" data-testid={IDS.telegramNotice}>
          {notice}
        </p>
      )}
      {body}
    </div>
  );
}
