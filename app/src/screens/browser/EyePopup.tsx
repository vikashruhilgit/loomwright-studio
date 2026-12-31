// The eye in the address field, and what it opens: whose page this is, "I'm signed in", and what the owner can do about this site's
// sign-in (D283). All the others are under the key beside the field (`SignIns.tsx`). Where that is off, the eye is only a sign.
//
// Nothing here is a page's: a site's name is the host of its address, never its title.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { KeptSite, KeptTabsAction, OwnTab, StudioBridge } from "../../api/contract";
import { siteAt } from "../../api/whose-site";
import { Button } from "../../components/Button/Button";
import { Glyph } from "../../components/Glyph";
import { WORDS } from "../../platform/words";
import { HIDDEN } from "./glyphs";
import { LOCK, lookAgain, popupAt, popupGone, pressKept, useKeptTabs, useKeptWork } from "./kept-tabs";
import { siteOf, useOwnTabs } from "./own-tabs";
import { usePressBeside, useUnread } from "./popup";

const YOURS = "Your page. Wright can't see it.";

export function EyeButton({ api, tab }: { readonly api: StudioBridge; readonly tab: OwnTab }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  if (api.keptTabs === undefined)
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
      {open ? (
        <EyePopup
          api={api}
          tab={tab}
          eye={button}
          onClose={(back) => {
            setOpen(false);
            if (back) button.current?.focus();
          }}
        />
      ) : null}
    </>
  );
}

interface PopupProps {
  readonly api: StudioBridge;
  readonly tab: OwnTab;
  readonly eye: { readonly current: HTMLButtonElement | null };
  /** `back`: the eye gets the keyboard. */
  readonly onClose: (back: boolean) => void;
}

/** As the owner is shown it. Empty while the tab has no page of a site. */
const hostOf = (tab: OwnTab): string => (tab.page && tab.trouble?.instead !== true && /^https?:/.test(tab.address) ? siteOf(tab.address) : "");

function EyePopup({ api, tab: now, eye, onClose: close }: PopupProps) {
  const box = useRef<HTMLDivElement>(null);
  const state = useKeptTabs(api);
  const work = useKeptWork(api);
  const { tabs } = useOwnTabs(api);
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
    if (!any && document.activeElement === document.body) box.current?.focus();
  }, [any, said, unread]);

  const press = (action: KeptTabsAction): void => {
    // The pressed button is about to be disabled, and would take the keyboard with it.
    box.current?.focus();
    void pressKept(api, action, { place: now.id, tab, kept, host });
  };
  const others = tabs.some((one) => one.id !== tab.id && one.kept !== true && host !== "" && hostOf(one) === host);
  // Keeping empties the whole site out of the ordinary tabs, but takes only this address along.
  const whole = host === "" ? undefined : siteAt(tab.address);
  const apart = whole !== undefined && tabs.some((one) => one.kept !== true && siteOf(one.address) !== host && siteAt(one.address) === whole);

  return (
    <div
      ref={box}
      className="eye-popup"
      role="dialog"
      aria-label="Your page"
      aria-busy={any}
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
        {said?.kind === "not-lasting" ? (
          <>
            <h2>{said.title}</h2>
            <p>{said.body}</p>
            <div className="eye-acts">
              <Button size="row" onClick={() => onClose(true)}>
                OK
              </Button>
            </div>
          </>
        ) : tab.kept === true ? (
          <KeptTab site={site} busy={busy} any={any} unread={unread} press={press} />
        ) : host === "" ? null : kept.ready ? (
          <>
            <h2>Signed in on this page?</h2>
            <p>
              Studio can keep you signed in to <b>{host}</b>, locked with your finger. {others ? "Your tabs of this site load once more" : "The page loads once more"}, so send what you typed first.
            </p>
            {apart ? (
              <p>
                Your other tabs of <b>{whole}</b> will be signed out. Save what you typed there first.
              </p>
            ) : null}
            <p className="eye-quiet">If this site signs you in through another one, such as Google, someone at your computer may get back in through it without your finger.</p>
            <div className="eye-acts">
              <Button size="row" variant="primary" loading={busy === "keep"} disabled={busy !== "keep" && (any || unread)} onClick={() => press({ do: "keep", tab: tab.id, host })}>
                I&apos;m signed in
              </Button>
            </div>
            {kept.locked && kept.saved ? <p className="eye-quiet">Asks for your finger first, because your other sign-ins are locked.</p> : null}
          </>
        ) : (
          <>
            <h2>Keeping a sign-in needs Touch ID</h2>
            <p>Set it up in {WORDS.settingsApp}. Until then sites forget you when you quit Studio.</p>
          </>
        )}
        {any && mine === undefined ? <p className="eye-quiet">Studio is still working on what you pressed before.</p> : null}
        {said === undefined || said.kind === "not-lasting" ? null : (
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
