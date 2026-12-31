// "Ask Wright" beside the owner's own page: their question goes with one of three things, by a press and not before.
//
// - The page's address (D296). Wright opens it in its own page, signed out. It gives away less, so it is the one chosen at first.
// - The page's text (D299), for what only the owner's page shows. Studio reads it once, when this opens, and it stays in this window
//   until the press. The owner can see all of it, and what they could see is what goes. Closing this drops it.
//
// - Parts of it that the owner picked, and distances they measured (D302, `HeldPage.tsx`). Once there are any, they are what goes: each
//   stands in a list, and can be taken out.
//
// The address is the one the page had when this opened, shown in full. A page can change its address at any moment, also right under
// a press, so what goes is what the owner has read.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ApiResult, AskWrightBody, AskWrightResponse, OwnPageText, OwnTab, ReadPageBody, ReadPartsBody, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { failed } from "../../components/Failure/failure-log";
import { Glyph } from "../../components/Glyph";
import { WrightMark } from "../../shell/WrightFigure";
import { liveStoreFor } from "../../store/react";
import { aboutWords, messageHash } from "../chat/model";
import { fetchAgentEdit } from "../team/actions";
import { memberBrowserHash } from "../team/model";
import { PartsForm } from "./AskParts";
import { HIDDEN } from "./glyphs";
import { takeOut, useHeld } from "./held";
import type { PickedDrawing, PickedGap, PickedPart } from "./held";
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
  stopped: "It was stopped. What you sent may have reached Claude already.",
  text_over_limit: "This page is longer than the tokens you allow for one browser task. You can change that in Team, under Edit. Nothing was sent.",
  ask_model: "You want to pick the model for each task, and Studio can't ask you here yet. Name one in your question, such as “use Sonnet for this”. Nothing was sent.",
};

/** Why the text can't go. */
export const NO_TEXT: Readonly<Record<Extract<OwnPageText, { ok: false }>["why"], string>> = {
  password: "Not on this page: it has a password field.",
  forbidden: "Not on this site: it forbids reading by programs.",
  empty: "Not on this page: Studio found no text on it.",
  unread: "Not now: Studio couldn't read this page.",
};

const go = (hash: string): void => {
  window.location.hash = hash;
};

export function AskWright({ api, tab }: { readonly api: StudioBridge; readonly tab: OwnTab }) {
  const [page, setPage] = useState<{ readonly tab: number; readonly address: string; readonly cut: boolean; readonly local: boolean } | undefined>(undefined);
  const button = useRef<HTMLButtonElement>(null);
  const now = addressToSend(tab);
  const picked = useHeld(api, tab.id, page?.address ?? now);
  const count = picked.parts.length + picked.gaps.length + picked.drawings.length;
  const close = useCallback((back: boolean): void => {
    setPage(undefined);
    if (back) button.current?.focus();
  }, []);
  if (now === undefined && page === undefined) return null;
  return (
    <div className="ask-wright">
      <button ref={button} type="button" className="ask-wright-button" aria-haspopup="dialog" aria-expanded={page !== undefined} aria-label={count === 0 ? "Ask Wright" : `Ask Wright, ${count} added`} title="Ask Wright about this page" onClick={() => setPage(page === undefined && now !== undefined ? { tab: tab.id, address: now, cut: leftOut(tab), local: tab.local === true } : undefined)}>
        <WrightMark />
        <span>Ask Wright</span>
        {count === 0 ? null : (
          <b className="ask-count" aria-hidden="true">
            {count}
          </b>
        )}
      </button>
      {page === undefined ? null : <AskPopup api={api} tab={page.tab} address={page.address} cut={page.cut} local={page.local} parts={picked.parts} gaps={picked.gaps} drawings={picked.drawings} button={button} onClose={close} />}
    </div>
  );
}

interface PopupProps {
  readonly api: StudioBridge;
  readonly tab: number;
  readonly address: string;
  readonly cut: boolean;
  /** From a program on this computer: Wright's own page can't open it, so only its text or parts of it can go. */
  readonly local: boolean;
  /** What the owner picked of this page. */
  readonly parts: readonly PickedPart[];
  readonly gaps: readonly PickedGap[];
  readonly drawings: readonly PickedDrawing[];
  readonly button: { readonly current: HTMLButtonElement | null };
  /** `back`: the button gets the keyboard. */
  readonly onClose: (back: boolean) => void;
}

function AskPopup({ api, tab, address, cut, local, parts, gaps, drawings, button, onClose }: PopupProps) {
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const shown = useRef<HTMLDivElement>(null);
  const [question, setQuestion] = useState("");
  const [sending, setSending] = useState(false);
  const [trouble, setTrouble] = useState<string | undefined>(undefined);
  /** The question's message in Chat, once it is there. */
  const [sent, setSent] = useState<number | undefined>(undefined);
  const [off, setOff] = useState(false);
  const [way, setWay] = useState<"address" | "text">(local ? "text" : "address");
  /** Undefined while it is read. */
  const [text, setText] = useState<OwnPageText | undefined>(undefined);
  const [open, setOpen] = useState(false);
  // Where a program on this computer stands says nothing to Claude, so it doesn't go.
  const [named, setNamed] = useState(!local);
  const id = useId();
  const { running } = useBrowserNow(api);
  const picked = parts.length + gaps.length + drawings.length > 0;
  /** What was sent last, for its words. */
  const gone = useRef<readonly number[]>([]);
  const [did, setDid] = useState<"address" | "text" | "parts">("address");

  useEffect(() => {
    let over = false;
    // One that can't be read is left to the kernel to refuse.
    void fetchAgentEdit(api, "wright").then(async (read) => {
      if (over) return;
      const none = read.ok && (read.body.values.browser?.access ?? "off") === "off";
      setOff(none);
      // Not read for nothing.
      if (none || picked || sent !== undefined || api.ownTabs?.read === undefined) return;
      const got = await api.ownTabs.read(tab, address).catch((): OwnPageText => ({ ok: false, why: "unread" }));
      if (!over) setText(got);
    });
    return () => {
      over = true;
    };
  }, [api, tab, address, picked, sent]);
  useEffect(() => (field.current ?? box.current)?.focus(), [off, sent, picked]);
  useEffect(() => {
    const away = (event: Event): void => {
      if (event.target instanceof Node && !box.current?.contains(event.target) && !button.current?.contains(event.target)) onClose(false);
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [button, onClose]);

  // What went is no longer waiting to go.
  useEffect(() => {
    if (sent !== undefined) takeOut(api, gone.current);
  }, [api, sent]);

  const words = question.trim();
  const given = !picked && way === "text" && text?.ok === true ? text : undefined;
  const long = !(local && !picked) && !(picked && !named) && given === undefined && address.length > ADDRESS_MAX;
  const busy = running !== undefined;
  const ready = words !== "" && !long && !busy && (picked || !local || given !== undefined);

  async function send(): Promise<void> {
    if (!ready || sending) return;
    // In a small window the end of a long address, or the note under it, can lie below the edge, and Enter sends from the field above it.
    const [end, edge] = [shown.current?.getBoundingClientRect().bottom, box.current?.getBoundingClientRect().bottom];
    if (end !== undefined && edge !== undefined && end > edge) return shown.current?.scrollIntoView({ block: "end" });
    setSending(true);
    setTrouble(undefined);
    let result: ApiResult<AskWrightResponse> | undefined;
    const what = picked ? "parts" : given === undefined ? "address" : "text";
    setDid(what);
    try {
      result = picked
        ? await api.request<AskWrightResponse>({ method: "POST", path: "/browser/read-parts", body: { question: words, address: named ? address : null, parts: parts.map(({ part, note, picture }) => ({ ...part, note, picture: picture === null ? null : { type: picture.type, data: picture.data } })), gaps: gaps.map(({ gap }) => gap), drawing: drawings.map(({ picture, words: drawn }) => ({ picture: { type: picture.type, data: picture.data }, words: drawn }))[0] ?? null } satisfies ReadPartsBody })
        : given === undefined
          ? await api.request<AskWrightResponse>({ method: "POST", path: "/browser/ask-wright", body: { question: words, address, cut } satisfies AskWrightBody })
          : await api.request<AskWrightResponse>({ method: "POST", path: "/browser/read-page", body: { question: words, site: given.site, text: given.text, cut: given.cut } satisfies ReadPageBody });
    } catch {
      // As no answer.
    }
    setSending(false);
    const store = liveStoreFor(api);
    for (const name of ["browserTasks", "thread:wright", "messages"] as const) store.refetch(name);
    if (result?.ok === true) {
      gone.current = [...parts, ...gaps, ...drawings].map((one) => one.id);
      // Closed meanwhile, so nothing below will take them out.
      if (box.current === null) takeOut(api, gone.current);
      return setSent(result.body.message);
    }
    setTrouble(failed(result, { ...(what === "parts" ? { action: "Send parts of a page to Wright", request: "POST /browser/read-parts" as const } : given === undefined ? { action: "Send a page's address to Wright", request: "POST /browser/ask-wright" as const } : { action: "Send a page's text to Wright", request: "POST /browser/read-page" as const }), undone: "nothing was sent", check: "Look in Chat before you send it again.", refused: (code) => (what === "parts" && code === "text_over_limit" ? "This is more than the tokens you allow for one browser task. You can take something out, or change that in Team, under Edit. Nothing was sent." : Object.hasOwn(REFUSED, code) ? REFUSED[code] : undefined) }).text);
  }

  const second = api.ownTabs?.read !== undefined;
  const pick = (which: "address" | "text") => (
    <input
      type="radio"
      id={`${id}-${which}-pick`}
      name={`${id}-way`}
      checked={(given === undefined && !local ? "address" : "text") === which}
      // A press under way sends what was chosen when it began.
      disabled={sending || (which === "text" && text?.ok !== true)}
      onChange={() => {
        setWay(which);
        setTrouble(undefined);
      }}
      aria-labelledby={`${id}-${which}`}
      aria-describedby={`${id}-${which}-text`}
    />
  );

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
          <p role="status">{did === "address" ? "Wright opens the address in its own page now." : did === "text" ? "Wright reads the text now." : "Wright looks at it now."} The answer comes in Chat.</p>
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
              {picked ? (
                <PartsForm api={api} address={address} named={named} onUnname={() => setNamed(false)} parts={parts} gaps={gaps} drawings={drawings} question={question} field={field} sending={sending} onQuestion={setQuestion} />
              ) : (
                <>
                  <input ref={field} className="ask-question" type="text" aria-label="Your question about this page" placeholder="What do you want to know?" maxLength={QUESTION_MAX} value={question} readOnly={sending} onChange={(event) => setQuestion(event.currentTarget.value)} />
                  {local ? null : (
                    <div ref={given === undefined ? shown : undefined} className="ask-way" data-chosen={given === undefined ? "" : undefined}>
                      {second ? pick("address") : null}
                      <label id={`${id}-address`} htmlFor={second ? `${id}-address-pick` : undefined}>
                        Wright opens this address in its own page, signed out
                      </label>
                      <div id={`${id}-address-text`}>
                        <p>
                          {/* Character for character what goes, never as short as in the address field. */}
                          Only the address goes, with your question: <bdi data-testid="ask-address">{address}</bdi>
                        </p>
                        {cut ? <p>The part after “?” or “#” was left out, because it can hold secrets. Wright may see a different page.</p> : null}
                      </div>
                    </div>
                  )}
                  {second ? (
                    <div ref={given === undefined ? undefined : shown} className="ask-way" data-chosen={given === undefined ? undefined : ""} data-testid="ask-text-way">
                      {pick("text")}
                      <label id={`${id}-text`} htmlFor={`${id}-text-pick`}>
                        Let Wright read this page
                      </label>
                      <div id={`${id}-text-text`}>
                        {text === undefined ? (
                          <p>Reading how much text it has…</p>
                        ) : !text.ok ? (
                          <p>{NO_TEXT[text.why]}</p>
                        ) : (
                          <p>
                            {text.cut ? `This page is very long. Its first ${aboutWords(text.words).replace("about ", "")} or so go to Claude.` : `The text of this whole page goes to Claude, ${aboutWords(text.words)}.`} If you are signed in, that includes what only you can see. Pictures and what stands in text fields don&apos;t.{" "}
                            <button type="button" className="ask-see" aria-expanded={open} aria-controls={`${id}-see`} onClick={() => setOpen(!open)}>
                              {open ? "Hide the text" : "See the text"}
                            </button>
                          </p>
                        )}
                      </div>
                      {text?.ok === true && open ? (
                        <div id={`${id}-see`} className="ask-text" role="region" aria-label="The text that goes" tabIndex={0} data-testid="ask-text">
                          {text.text}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </>
              )}
              {long ? <p className="eye-quiet">This address is too long to send.</p> : busy ? <p className="eye-quiet">The browser is on another task. It does one at a time.</p> : null}
              {trouble === undefined ? null : (
                <p className="eye-failed" role="alert">
                  {trouble}
                </p>
              )}
              <div className="eye-acts">
                <Button type="submit" size="row" variant="primary" loading={sending} disabled={!ready && !sending}>
                  {picked ? "Send" : given === undefined && !local ? "Send the address" : "Send the text"}
                </Button>
                {picked ? (
                  <Button size="row" disabled={sending} onClick={() => onClose(true)}>
                    Keep for later
                  </Button>
                ) : null}
              </div>
            </form>
          )}
        </>
      )}
    </div>
  );
}
