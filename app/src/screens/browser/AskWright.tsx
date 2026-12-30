// "Ask Wright" beside the owner's own page (D296): their question and the page's address go to Wright, by a press. Wright opens the
// address in its own page, signed out. Nothing of the page itself goes, and nothing goes before the press.
//
// The address is the one the page had when this opened, shown in full. A page can change its address at any moment, also right under
// a press, so what goes is what the owner has read.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiResult, AskWrightResponse, OwnTab, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { failed } from "../../components/Failure/failure-log";
import { Glyph } from "../../components/Glyph";
import { WrightMark } from "../../shell/WrightFigure";
import { liveStoreFor } from "../../store/react";
import { messageHash } from "../chat/model";
import { fetchAgentEdit } from "../team/actions";
import { memberBrowserHash } from "../team/model";
import { HIDDEN } from "./glyphs";
import { useBrowserNow } from "./task";

/** As the kernel takes them (`kernel/src/browser/ask-wright.ts`). */
const ADDRESS_MAX = 1_000;
const QUESTION_MAX = 500;

/** The address that would go: without what follows `?` or `#`, which can hold secrets. Undefined where there is none to send. */
export function addressToSend(tab: OwnTab): string | undefined {
  // Of a tab the owner stays signed in with, an address alone is of no use to anybody signed out.
  if (!tab.page || tab.kept === true || tab.trouble?.instead === true) return undefined;
  const url = URL.parse(tab.address);
  return url !== null && /^https?:$/.test(url.protocol) && url.username === "" && url.password === "" ? url.origin + url.pathname : undefined;
}

/** Whether `addressToSend` left a part out. On many sites that part is the page: a video, a search, an item. */
export const leftOut = (tab: OwnTab): boolean => /[?#]./.test(tab.address);

/** This step's own words for a refusal of the kernel's. For any other the kernel's words are said. */
const REFUSED: Readonly<Record<string, string>> = {
  busy: "The browser is on another task. It does one at a time, so nothing was sent.",
  site_not_listed: "Wright may only open the sites you listed, and this isn't one of them. You can change the list in Team, under Edit. Nothing was sent.",
  stopped: "The browser task was stopped before Wright opened the page.",
  ask_model: "You want to pick the model for each task, and Studio can't ask you here yet. Name one in your question, such as “use Sonnet for this”. Nothing was sent.",
};

const go = (hash: string): void => {
  window.location.hash = hash;
};

export function AskWright({ api, tab }: { readonly api: StudioBridge; readonly tab: OwnTab }) {
  const [page, setPage] = useState<{ readonly address: string; readonly cut: boolean } | undefined>(undefined);
  const button = useRef<HTMLButtonElement>(null);
  const now = addressToSend(tab);
  const close = useCallback((back: boolean): void => {
    setPage(undefined);
    if (back) button.current?.focus();
  }, []);
  if (now === undefined && page === undefined) return null;
  return (
    <div className="ask-wright">
      <button ref={button} type="button" className="ask-wright-button" aria-haspopup="dialog" aria-expanded={page !== undefined} aria-label="Ask Wright" title="Ask Wright about this page" onClick={() => setPage(page === undefined && now !== undefined ? { address: now, cut: leftOut(tab) } : undefined)}>
        <WrightMark />
        <span>Ask Wright</span>
      </button>
      {page === undefined ? null : <AskPopup api={api} address={page.address} cut={page.cut} button={button} onClose={close} />}
    </div>
  );
}

interface PopupProps {
  readonly api: StudioBridge;
  readonly address: string;
  readonly cut: boolean;
  readonly button: { readonly current: HTMLButtonElement | null };
  /** `back`: the button gets the keyboard. */
  readonly onClose: (back: boolean) => void;
}

function AskPopup({ api, address, cut, button, onClose }: PopupProps) {
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const shown = useRef<HTMLDivElement>(null);
  const [question, setQuestion] = useState("");
  const [sending, setSending] = useState(false);
  const [trouble, setTrouble] = useState<string | undefined>(undefined);
  /** The question's message in Chat, once it is there. */
  const [sent, setSent] = useState<number | undefined>(undefined);
  const [off, setOff] = useState(false);
  const { running } = useBrowserNow(api);

  useEffect(() => {
    let over = false;
    // One that can't be read is left to the kernel to refuse.
    void fetchAgentEdit(api, "wright").then((read) => void (!over && setOff(read.ok && (read.body.values.browser?.access ?? "off") === "off")));
    return () => {
      over = true;
    };
  }, [api]);
  useEffect(() => (field.current ?? box.current)?.focus(), [off, sent]);
  useEffect(() => {
    const away = (event: Event): void => {
      if (event.target instanceof Node && !box.current?.contains(event.target) && !button.current?.contains(event.target)) onClose(false);
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [button, onClose]);

  const words = question.trim();
  const long = address.length > ADDRESS_MAX;
  const busy = running !== undefined;
  const ready = words !== "" && !long && !busy;

  async function send(): Promise<void> {
    if (!ready || sending) return;
    // In a small window the end of a long address, or the note under it, can lie below the edge, and Enter sends from the field above it.
    const [end, edge] = [shown.current?.getBoundingClientRect().bottom, box.current?.getBoundingClientRect().bottom];
    if (end !== undefined && edge !== undefined && end > edge) return shown.current?.scrollIntoView({ block: "end" });
    setSending(true);
    setTrouble(undefined);
    let result: ApiResult<AskWrightResponse> | undefined;
    try {
      result = await api.request<AskWrightResponse>({ method: "POST", path: "/browser/ask-wright", body: { question: words, address, cut } });
    } catch {
      // As no answer.
    }
    setSending(false);
    const store = liveStoreFor(api);
    for (const name of ["browserTasks", "thread:wright", "messages"] as const) store.refetch(name);
    if (result?.ok === true) return setSent(result.body.message);
    setTrouble(failed(result, { action: "Send a page's address to Wright", request: "POST /browser/ask-wright", undone: "nothing was sent", check: "Look in Chat before you send it again.", refused: (code) => (Object.hasOwn(REFUSED, code) ? REFUSED[code] : undefined) }).text);
  }

  return (
    <div
      ref={box}
      className="eye-popup ask-popup"
      role="dialog"
      aria-label="Ask Wright about this page"
      aria-busy={sending}
      tabIndex={-1}
      data-testid="ask-popup"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.stopPropagation();
        onClose(true);
      }}
    >
      <div className="ask-top">
        <h2>{sent === undefined ? "Ask Wright about this page" : "Sent to Wright"}</h2>
        <button type="button" className="own-row-button" aria-label="Close" onClick={() => onClose(true)}>
          <Glyph className="own-row-glyph">
            <path d="M18 6 6 18M6 6l12 12" />
          </Glyph>
        </button>
      </div>
      {sent !== undefined ? (
        <>
          <p role="status">Wright opens the address in its own page now. The answer comes in Chat.</p>
          <div className="eye-acts">
            <Button size="row" onClick={() => go(messageHash("wright", sent, "reply"))}>
              Open the chat
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="eye-top">
            <Glyph className="own-row-glyph">{HIDDEN}</Glyph>
            <span>Your page. Wright can&apos;t see it until you send something.</span>
          </p>
          {off ? (
            <>
              <p>Wright may not use the browser yet. You choose that, and on which sites, in Team under Edit.</p>
              <div className="eye-acts">
                <Button size="row" variant="primary" onClick={() => go(memberBrowserHash("wright"))}>
                  Let Wright use it
                </Button>
              </div>
            </>
          ) : (
            <form
              className="ask-form"
              // A held Enter would send what its first press only brought into view.
              onKeyDown={(event) => {
                if (event.key === "Enter" && event.repeat) event.preventDefault();
              }}
              onSubmit={(event) => {
                event.preventDefault();
                void send();
              }}
            >
              <input ref={field} className="ask-question" type="text" aria-label="Your question about this page" placeholder="What do you want to know?" maxLength={QUESTION_MAX} value={question} readOnly={sending} onChange={(event) => setQuestion(event.currentTarget.value)} />
              <div ref={shown} className="ask-way">
                <b>Wright opens this address in its own page, signed out</b>
                <p>
                  {/* Character for character what goes, never as short as in the address field. */}
                  Only the address goes, with your question: <bdi data-testid="ask-address">{address}</bdi>
                </p>
                {cut ? <p>The part after “?” or “#” was left out, because it can hold secrets. Wright may see a different page.</p> : null}
              </div>
              {long ? <p className="eye-quiet">This address is too long to send.</p> : busy ? <p className="eye-quiet">The browser is on another task. It does one at a time.</p> : null}
              {trouble === undefined ? null : (
                <p className="eye-failed" role="alert">
                  {trouble}
                </p>
              )}
              <div className="eye-acts">
                <Button type="submit" size="row" variant="primary" loading={sending} disabled={!ready && !sending}>
                  Send the address
                </Button>
              </div>
            </form>
          )}
        </>
      )}
    </div>
  );
}
