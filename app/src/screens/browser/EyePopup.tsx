// The eye in the address field, and what it opens: whose page this is, and for a kept one what the owner can do about its sign-in (D283).
// Keeping one, and all the others, are under the key beside the field (`SignIns.tsx`). Where that is off, the eye is only a sign. For a page
// from this computer it says what such a page can do (D329).
//
// Nothing here is a page's: a site's name is the host of its address, never its title.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { KeptSite, KeptTabsAction, OwnTab, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { Glyph } from "../../components/Glyph";
import { WORDS } from "../../platform/words";
import { HIDDEN } from "./glyphs";
import { LOCK, lookAgain, popupAt, popupGone, pressKept, useKeptTabs, useKeptWork } from "./kept-tabs";
import { hostOf } from "./StaySignedIn";
import { keyboardIsFree, onlyFirst, usePressBeside, useUnread } from "./popup";

const YOURS = "Your page. Wright can't see it.";

export function EyeButton({ api, tab }: { readonly api: StudioBridge; readonly tab: OwnTab }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  if (api.keptTabs === undefined && tab.local !== true)
    return (
      <span className="own-address-eye" title={YOURS}>
        <Glyph className="own-row-glyph">{HIDDEN}</Glyph>
      </span>
    );
  return (
    <>
      <button
        ref={button}
        type="button"
        className="eye-button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={tab.kept === true ? "Your page, in a tab that locks" : "Your page"}
        title={YOURS}
        onClick={() => setOpen(!open)}
      >
        <Glyph className="own-row-glyph">{HIDDEN}</Glyph>
        {tab.kept === true ? <Glyph className="eye-lock">{LOCK}</Glyph> : null}
      </button>
      {!open ? null : tab.local === true ? (
        <LocalPopup
          eye={button}
          onClose={(back) => {
            setOpen(false);
            if (back) button.current?.focus();
          }}
        />
      ) : (
        <EyePopup
          api={api}
          tab={tab}
          eye={button}
          onClose={(back) => {
            setOpen(false);
            if (back) button.current?.focus();
          }}
        />
      )}
    </>
  );
}

/** Whose page this is, and the two things the owner should know about it. Nothing to press: typing its address was the yes. */
function LocalPopup({ eye, onClose }: Pick<PopupProps, "eye" | "onClose">) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    box.current?.focus();
    const away = (event: Event): void => {
      if (event.target instanceof Node && !box.current?.contains(event.target) && !eye.current?.contains(event.target)) close.current(false);
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [eye]);
  return (
    <div
      ref={box}
      className="eye-popup"
      role="dialog"
      aria-label="Your page"
      tabIndex={-1}
      data-testid="eye-popup"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose(true);
      }}
    >
      <div className="eye-part">
        <div className="eye-top">
          <Glyph className="own-row-glyph">{HIDDEN}</Glyph>
          <p>{YOURS}</p>
        </div>
        <h2>This page comes from a program on your {WORDS.computer}</h2>
        <p>Scripts it loads from the web can do whatever the page can.</p>
        <p>If another program takes over this address, it opens here too, until you quit Studio.</p>
      </div>
    </div>
  );
}

interface PopupProps {
  readonly api: StudioBridge;
  readonly tab: OwnTab;
  readonly eye: { readonly current: HTMLButtonElement | null };
  /** `back`: the eye gets the keyboard. */
  readonly onClose: (back: boolean) => void;
}

function EyePopup({ api, tab: now, eye, onClose: close }: PopupProps) {
  const box = useRef<HTMLDivElement>(null);
  const state = useKeptTabs(api);
  const work = useKeptWork(api);
  /** The owner closed it themself, so what it said is read. */
  const closed = useRef(false);
  const onClose = useCallback((back: boolean): void => {
    closed.current = true;
    close(back);
  }, [close]);
  const beside = useCallback((): void => onClose(false), [onClose]);
  // The eye closes it by its own press.
  const byEye = useCallback((): void => void (closed.current = true), []);
  usePressBeside(box, eye, beside, byEye);
  // While Studio works on it, the pop-up shows what the owner pressed on: tab and list change halfway.
  const mine = work.busy?.from?.place === now.id ? work.busy : undefined;
  // But never a name once it is locked.
  const tab = mine?.from?.tab ?? now;
  const kept = state.locked ? state : (mine?.from?.kept ?? state);
  const busy = mine?.action.do;
  /** Something is under way, here or elsewhere. */
  const any = work.busy !== undefined || work.leaving === true;
  const host = hostOf(tab);
  const site = tab.kept === true ? kept.sites.find((one) => one.tabs.includes(tab.id)) : undefined;
  const said = work.said?.place === now.id && (host === "" || work.said.host === host) ? work.said.words : undefined;

  /** The name that a press is about. */
  const unread = useUnread(tab.kept === true ? (site?.name ?? "") : host);

  const at = hostOf(now);
  useEffect(() => popupAt(api, now.id, at), [api, now.id, at]);
  useEffect(() => () => popupGone(api, now.id, closed.current), [api, now.id]);
  useEffect(() => void lookAgain(api), [api, now.address]);
  useEffect(() => box.current?.focus(), []);
  // The pressed button may be gone with the answer, and the keyboard with it.
  useEffect(() => {
    if (!any && keyboardIsFree()) box.current?.focus();
  }, [any, said, unread]);

  const press = (action: KeptTabsAction): void => {
    // The pressed button is about to be disabled, and would take the keyboard with it.
    box.current?.focus();
    void pressKept(api, action, { place: now.id, tab, kept, host });
  };
  return (
    <div
      ref={box}
      className="eye-popup"
      role="dialog"
      aria-label="Your page"
      aria-busy={any}
      tabIndex={-1}
      data-testid="eye-popup"
      onClickCapture={onlyFirst}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose(true);
      }}
    >
      <div className="eye-part">
        <div className="eye-top">
          <Glyph className="own-row-glyph">{HIDDEN}</Glyph>
          <p>{YOURS}</p>
        </div>
        {tab.kept === true ? <KeptTab site={site} busy={busy} any={any} unread={unread} press={press} /> : null}
        {any && mine === undefined ? <p className="eye-quiet">Studio is still working on what you pressed before.</p> : null}
        {said === undefined ? null : (
          <p className={said.kind === "failed" ? "eye-failed" : "eye-quiet"} role={said.kind === "failed" ? "alert" : "status"}>
            {said.body}
          </p>
        )}
      </div>
    </div>
  );
}

function KeptTab({ site, busy, any, unread, press }: { readonly site: KeptSite | undefined; readonly busy: string | undefined; readonly any: boolean; readonly unread: boolean; readonly press: (action: KeptTabsAction) => void }): ReactNode {
  // A kept tab can go on to a site that isn't one of them. Then there is nothing to say about that site.
  if (site === undefined) return null;
  const { name } = site;
  const off = any || unread;
  if (!site.saved)
    return (
      <>
        <h2>You&apos;re signed in, but it isn&apos;t saved</h2>
        <p>If the tab locks now, you have to sign in to {name} again.</p>
        <div className="eye-acts">
          <Button size="row" variant="primary" loading={busy === "save"} disabled={off && busy !== "save"} onClick={() => press({ do: "save", name })}>
            Save again
          </Button>
        </div>
      </>
    );
  return (
    <>
      <h2>You stay signed in to {name}</h2>
      <p>Its tabs lock five minutes after you last used one, and with the screen.</p>
      <p className="eye-quiet">Signing out closes all your tabs of this site, so save what you typed first.</p>
      <div className="eye-acts">
        <Button size="row" disabled={unread} onClick={() => press({ do: "lock" })}>
          Lock now
        </Button>
        <Button size="row" variant="danger" loading={busy === "sign-out"} disabled={off && busy !== "sign-out"} onClick={() => press({ do: "sign-out", name })}>
          Sign out
        </Button>
      </div>
    </>
  );
}
