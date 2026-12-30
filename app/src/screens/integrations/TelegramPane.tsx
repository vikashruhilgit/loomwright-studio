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
// Not set up, the pane says what it gives and what to know, and "Set up Telegram" shows those steps. Once paired: Remote mode
// ("Send every question to my phone": each decision goes to the phone as it is held; `/away` and `/back` do the same from
// the chat), and Disconnect behind a confirm (the token goes too). Under Details: the bot, the text mode (C8: full by
// default, brief sends no approval buttons), Pair again and Unpair (the token stays). Every write goes to the kernel and the pane shows the kernel's answer, never a local edit.
//
// Every string from the kernel or Telegram (the bot's @username) is untrusted data: a React text child, never markup.
import { ReadSentence, type Unread } from "../../components/Failure/ReadFailure";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ApiRequest, ApiResult, GatewayResponse, StudioBridge, TelegramChannelView, TelegramPairResponse, TelegramResponse } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { Dialog } from "../../components/Dialog/Dialog";
import { timeText } from "../../components/format";
import { useEscape } from "./McpConnect";
import { type Reply, type RowDot, CANT_CHECK, INTEGRATIONS_TEST_IDS as IDS, replyOf } from "./model";
import { CheckGlyph, ChevronGlyph, LockGlyph, ClockGlyph, ServiceTile, WarnGlyph } from "./parts";
import "./integrations.css";
import { Bar, Loading } from "../../components/Loader/Loader";
import { WORDS } from "../../platform/words";
import { openLink } from "../../shell/open-link";
import { FailureLine } from "../../components/Failure/Failure";
import type { FailedStep, Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

const BOTFATHER = "https://t.me/BotFather";
/** While a pairing code is live, the pane asks the kernel again this often, so a pairing from the phone shows. */
export const PAIRING_POLL_MS = 3_000;
/** While the pane is open, how often it asks how Telegram stands: losing Telegram, and finding it again, leave no event. */
export const PANE_POLL_MS = 15_000;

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
  readonly error: Unread | undefined;
}

/**
 * `GET /gateway/telegram` and `GET /gateway` (Remote mode), read on mount, on `refetch`, when the gateway's newest event
 * (`eventId`) is a new one, and when the feed is `live` again after a read that failed.
 */
export function useTelegram(api: StudioBridge, eventId: number, live: boolean): { readonly read: TelegramRead; readonly refetch: () => void; readonly replace: (view: TelegramChannelView) => void } {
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
        error: t.kind === "ok" ? undefined : t,
      }));
    });
  }, [api]);
  useEffect(() => {
    refetch();
    return () => {
      generation.current += 1;
    };
  }, [refetch]);
  useEffect(() => {
    if (eventId !== 0) refetch();
  }, [eventId, refetch]);
  const failed = read.error !== undefined;
  useEffect(() => {
    if (live && failed) refetch();
  }, [live, failed, refetch]);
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
      return "Telegram no longer accepts this bot's token (it was replaced, or the bot was deleted). Disconnect, then set Telegram up again with a new token.";
    case "unreachable":
      return "Telegram can't be reached right now. Studio keeps trying, and you can still answer everything here.";
    case "conflict":
      return "Another program is already using this bot. Disconnect, then set Telegram up again with a bot made only for Studio.";
    case "keychain_failed":
      return `Studio couldn't read the bot's token from this ${WORDS.computer}'s ${WORDS.keyStore}. It tries again in a minute.`;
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
  const [notice, setNotice] = useState<Failure | undefined>(undefined);
  /** The code in hand, and the pairing it is to replace (`paired_at`, null for the first): a newer one means the phone answered. */
  const [pairing, setPairing] = useState<(TelegramPairResponse["pairing"] & { readonly replaces: string | null }) | undefined>(undefined);
  const [filled, setFilled] = useState(false);
  const [settingUp, setSettingUp] = useState(false);
  const [confirming, setConfirming] = useState(false);
  useEscape(confirming, () => setConfirming(false));
  const tokenRef = useRef<HTMLInputElement>(null);
  const fieldId = useId();

  // A code works until its time is up. A phone that answered just before still shows, with the read made then.
  const [ranOut, setRanOut] = useState<string | undefined>(undefined);
  const over = pairing !== undefined && ranOut === pairing.code;
  useEffect(() => {
    if (pairing === undefined) return;
    const timer = window.setTimeout(
      () => {
        setRanOut(pairing.code);
        refetch();
      },
      Math.max(0, Date.parse(pairing.expires_at) - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [pairing, refetch]);

  // A pairing in flight: ask again until the phone's /start lands (or the code expires).
  const waiting = pairing !== undefined && !over;
  useEffect(() => {
    const timer = window.setInterval(refetch, waiting ? PAIRING_POLL_MS : PANE_POLL_MS);
    return () => window.clearInterval(timer);
  }, [waiting, refetch]);
  useEffect(() => {
    if (pairing !== undefined && t?.paired === true && t.paired_at !== pairing.replaces) setPairing(undefined);
  }, [pairing, t?.paired, t?.paired_at]);

  const write = async <R extends TelegramResponse>(step: Pick<FailedStep, "action" | "undone">, request: ApiRequest, onOk?: (body: R) => void): Promise<void> => {
    setBusy(true);
    setNotice(undefined);
    const reply = await call<R>(api, request);
    setBusy(false);
    if (reply.kind === "ok") {
      replace(reply.body.telegram);
      onOk?.(reply.body);
    } else {
      setNotice(replyFailed(reply, { ...step, request: `${request.method} ${request.path}`, check: "Look at Telegram's setup here before you press it again." }));
    }
    refetch();
  };

  const saveToken = (): void => {
    const token = tokenRef.current?.value.trim() ?? "";
    if (token === "") return;
    void write({ action: "Save the Telegram bot's token", undone: "nothing was saved" }, { method: "POST", path: "/gateway/telegram/token", body: { token } }, () => {
      if (tokenRef.current !== null) tokenRef.current.value = "";
      setFilled(false);
    });
  };
  const pair = (): void => void write<TelegramPairResponse>({ action: "Pair a phone", undone: "nothing was paired" }, { method: "POST", path: "/gateway/telegram/pair", body: {} }, (body) => setPairing({ ...body.pairing, replaces: body.telegram.paired_at }));
  const unpair = (): void => void write({ action: "Unpair the phone", undone: "nothing was changed" }, { method: "POST", path: "/gateway/telegram/unpair", body: {} }, () => setPairing(undefined));
  const disconnect = (): void => {
    setConfirming(false);
    void write({ action: "Disconnect Telegram", undone: "nothing was disconnected" }, { method: "POST", path: "/gateway/telegram/disconnect", body: {} }, () => {
      setPairing(undefined);
      setSettingUp(false);
    });
  };
  const textMode = (mode: "full" | "brief"): void => void write({ action: "Choose how much Telegram shows", undone: "nothing was changed" }, { method: "PUT", path: "/gateway/telegram/text-mode", body: { text_mode: mode } });
  const setRemote = async (on: boolean): Promise<void> => {
    setBusy(true);
    setNotice(undefined);
    const reply = await call<GatewayResponse>(api, { method: "POST", path: "/gateway/remote", body: { on } });
    setBusy(false);
    if (reply.kind !== "ok") setNotice(replyFailed(reply, { action: "Choose if questions go to Telegram", request: "POST /gateway/remote", undone: "nothing was changed", check: "Look at the switch here before you press it again." }));
    refetch();
  };
  const open = (url: string): void => {
    void openLink(api, url);
  };

  const disabled = offline || busy;
  const head = (action: "disconnect" | undefined) => (
    <div className="integrations-dhead">
      <ServiceTile service="telegram" size="big" />
      <h2>Telegram</h2>
      <span className="integrations-spacer" />
      {action === undefined ? null : (
        <Button size="row" variant="secondary" disabled={disabled} title={offline ? "Needs the kernel" : undefined} onClick={() => setConfirming(true)} data-testid={IDS.telegramDisconnect}>
          Disconnect
        </Button>
      )}
    </div>
  );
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
        <ReadSentence latest={read.error} step={{ action: "Read Telegram's setup", request: "GET /gateway/telegram" }} down="The kernel isn't answering.">
          {(why) => <p>{`Couldn't read Telegram's setup. ${why}`}</p>}
        </ReadSentence>
        <Button variant="secondary" onClick={refetch} data-testid={IDS.telegramRetry}>
          Try again
        </Button>
      </div>
    );
  } else if (t.token_stored !== true && !settingUp) {
    body = (
      <div className="integrations-empty">
        <ServiceTile service="telegram" size="big" />
        <h2>Connect Telegram</h2>
        <p>Get Studio&apos;s questions on your phone and answer them there.</p>
        <ul className="integrations-facts">
          <li>
            <ClockGlyph />
            <span>You make a small bot in Telegram, paste its token here once, and pair your phone. About three steps.</span>
          </li>
          <li>
            <LockGlyph />
            <span>Only your own account can answer it.</span>
          </li>
        </ul>
        {t.token_stored === null ? <p className="integrations-notice" data-tone="danger">Studio couldn&apos;t read this {WORDS.computer}&apos;s {WORDS.keyStore}, so it can&apos;t tell whether Telegram is already set up.</p> : null}
        <Button variant="primary" disabled={disabled} title={offline ? "Needs the kernel" : undefined} onClick={() => setSettingUp(true)} data-testid={IDS.telegramStart}>
          Set up Telegram
        </Button>
        <p className="integrations-cap">Studio works fine without it.</p>
      </div>
    );
  } else if (t.token_stored !== true) {
    body = (
      <>
        {head(undefined)}
        <ol className="integrations-steps">
          <li>
            Open <strong>@BotFather</strong> in Telegram, send <span className="integrations-mono">/newbot</span>, and pick a name and a username for Studio&apos;s bot.{" "}
            <Button size="row" variant="secondary" disabled={api.openExternal === undefined} onClick={() => open(BOTFATHER)} data-testid={IDS.telegramBotfather}>
              Open BotFather
            </Button>
          </li>
          <li>Copy the token BotFather sends back (it looks like 123456789:AAE…) and paste it here. Studio keeps it in this {WORDS.computer}&apos;s {WORDS.keyStore} and never shows it.</li>
          <li>Pair your phone with the bot, in one tap.</li>
        </ol>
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
            <Button variant="secondary" disabled={busy} onClick={() => setSettingUp(false)}>
              Cancel
            </Button>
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
        {head("disconnect")}
        {problem === undefined ? null : (
          <div className="integrations-inband" data-tone="danger" role="alert" data-testid={IDS.telegramPoll}>
            <WarnGlyph />
            <span>{problem}</span>
          </div>
        )}
        {t.paired && pairing === undefined ? (
          <>
            <div className="integrations-say" data-testid={IDS.telegramState} data-tone={offline ? "none" : problem === undefined ? "ok" : "danger"}>
              <h3>
                {!offline && problem === undefined ? <CheckGlyph /> : <WarnGlyph />}
                {offline ? "Studio can't check Telegram right now" : problem === undefined ? "Connected to your phone" : "Not reaching your phone right now"}
              </h3>
              <p>Only your own Telegram account can answer. From that chat you can do whatever you can do in Studio, so disconnect it here if you lose the phone.</p>
            </div>
            <label className="integrations-check">
              <input type="checkbox" checked={read.remote === true} disabled={disabled || read.remote === undefined} onChange={(event) => void setRemote(event.currentTarget.checked)} data-testid={IDS.telegramRemote} />
              <span>
                <b>Send every question to my phone</b>
                <span className="integrations-cap integrations-block">Remote mode. You can also type /away or /back in the chat.</span>
              </span>
            </label>
          </>
        ) : (
          <>
            <div className="integrations-say" data-testid={IDS.telegramState} data-tone="waiting">
              <h3>
                <WarnGlyph />
                {t.paired ? "Pair another phone" : "One step left: pair your phone"}
              </h3>
              <p>{pairing === undefined ? `Studio makes a one-time code, good for 10 minutes, that tells ${bot} the phone is yours.` : over ? "The code ran out before a phone answered. Make a new one." : `Before ${timeOf(pairing.expires_at)}, open the link on the phone or ${WORDS.computer} where your Telegram is, and press Start. Or send the code to ${bot} in a private chat.`}</p>
            </div>
            {pairing === undefined || over ? null : (
              <div className="integrations-sec" data-testid={IDS.telegramPairing}>
                <p className="integrations-mono" data-testid={IDS.telegramCode}>{`/start ${pairing.code}`}</p>
                <p className="integrations-cap" role="status">
                  Waiting for your phone…
                </p>
              </div>
            )}
            <div className="integrations-actions" data-align="start">
              {pairing === undefined || over ? null : (
                <Button variant="primary" disabled={api.openExternal === undefined} onClick={() => open(pairing.link)} data-testid={IDS.telegramOpenLink}>
                  Open the pairing link
                </Button>
              )}
              <Button variant={pairing === undefined || over ? "primary" : "secondary"} disabled={disabled} onClick={pair} data-testid={IDS.telegramPair}>
                {pairing === undefined ? "Pair my phone" : "New code"}
              </Button>
              {t.paired ? (
                <Button variant="ghost" onClick={() => setPairing(undefined)}>
                  Keep the phone I have
                </Button>
              ) : null}
            </div>
          </>
        )}
        <details className="integrations-more-fold" data-testid={IDS.telegramDetails}>
          <summary>
            <ChevronGlyph />
            Details
          </summary>
          <dl className="integrations-kv">
            <dt>Bot</dt>
            <dd className={t.bot_username === null ? undefined : "integrations-mono"}>{t.bot_username === null ? "Telegram hasn't said its name yet" : bot}</dd>
            <dt>Sign-in</dt>
            <dd>Kept in this {WORDS.computer}&apos;s {WORDS.keyStore} and never shown.</dd>
            <dt>What it sends</dt>
            <dd>
              <fieldset className="integrations-choices">
                <legend className="integrations-sr-only">What it sends</legend>
                <label className="integrations-check">
                  <input type="radio" name={`${fieldId}-text`} checked={t.text_mode === "full"} disabled={disabled} onChange={() => textMode("full")} data-testid={IDS.telegramFull} />
                  <span>Each question in full, with its buttons</span>
                </label>
                <label className="integrations-check">
                  <input type="radio" name={`${fieldId}-text`} checked={t.text_mode === "brief"} disabled={disabled} onChange={() => textMode("brief")} data-testid={IDS.telegramBrief} />
                  <span>Only its title and project, with no buttons. You answer in Studio.</span>
                </label>
              </fieldset>
            </dd>
          </dl>
          <div className="integrations-names">
            <p>What it sends leaves this {WORDS.computer} and passes through Telegram&apos;s servers. Turn on two-step verification in Telegram to keep the chat yours.</p>
            {t.paired && pairing === undefined ? (
              <div className="integrations-links" data-layout="row">
                <Button size="row" variant="secondary" disabled={disabled} onClick={pair} data-testid={IDS.telegramPair}>
                  Pair another phone
                </Button>
                <Button size="row" variant="secondary" disabled={disabled} onClick={unpair} data-testid={IDS.telegramUnpair}>
                  Unpair this phone
                </Button>
              </div>
            ) : null}
          </div>
        </details>
      </>
    );
  }

  return (
    <div className="integrations-detail" aria-label="Telegram" data-testid={IDS.telegram}>
      {notice === undefined ? null : (
        <FailureLine report={notice.report}>
          <p className="integrations-notice" data-tone="danger" role="alert" data-testid={IDS.telegramNotice}>
            {notice.text}
          </p>
        </FailureLine>
      )}
      {body}
      {confirming ? (
        <Dialog
          kind="confirm"
          title="Disconnect Telegram?"
          description="Studio's questions stop going to your phone. You can still answer them here."
          action={{ label: "Disconnect", onAction: disconnect }}
          cancelLabel="Cancel"
          onCancel={() => setConfirming(false)}
        />
      ) : null}
    </div>
  );
}
