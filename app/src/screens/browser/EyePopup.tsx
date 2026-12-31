// The eye in the address field, and what it opens: whose page this is, "I'm signed in", and the sites the owner stays signed in to
// (D283). Where that is off, the eye is only a sign. For a page from this computer it says what such a page can do (D329).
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

const YOURS = "Your page. Wright can't see it.";
/** After the page went to another site, the button waits this long, so that the owner sees the new name first. */
const NEW_NAME_MS = 1_000;

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "14:05" today, "Monday" within six days, else "3 Dec". */
export function sinceWhen(iso: string, now: Date): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  if (at.toDateString() === now.toDateString()) return `since ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  const first = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
  return at < now && at >= first ? `since ${DAYS[at.getDay()]}` : `since ${at.getDate()} ${MONTHS[at.getMonth()]}`;
}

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

/** As the owner is shown it. Empty while the tab has no page of a site. */
const hostOf = (tab: OwnTab): string => (tab.page && tab.trouble?.instead !== true && /^https?:/.test(tab.address) ? siteOf(tab.address) : "");

function EyePopup({ api, tab: now, eye, onClose: close }: PopupProps) {
  const box = useRef<HTMLDivElement>(null);
  const state = useKeptTabs(api);
  const work = useKeptWork(api);
  const { tabs } = useOwnTabs(api);
  const [asking, setAsking] = useState(false);
  /** The owner closed it themself, so what it said is read. */
  const closed = useRef(false);
  const onClose = useCallback((back: boolean): void => {
    closed.current = true;
    close(back);
  }, [close]);
  // While Studio works on it, the pop-up shows what the owner pressed on: tab and list change halfway.
  const mine = work.busy?.from?.tab.id === now.id ? work.busy : undefined;
  // But never a name once it is locked.
  const tab = mine?.from?.tab ?? now;
  const kept = state.locked ? state : (mine?.from?.kept ?? state);
  const busy = mine?.action.do;
  /** Something is under way, here or for another tab. */
  const leaving = work.leaving === true;
  const any = work.busy !== undefined || leaving;
  const host = hostOf(tab);
  const site = tab.kept === true ? kept.sites.find((one) => one.tabs.includes(tab.id)) : undefined;
  const said = work.said?.tab === now.id && (host === "" || work.said.host === host) ? work.said.words : undefined;

  /** The name that a press is about, and the one the owner has had time to read. */
  const name = tab.kept === true ? (site?.name ?? "") : host;
  const [read, setRead] = useState(name);
  const unread = read !== name;
  useEffect(() => {
    if (!unread) return undefined;
    const timer = setTimeout(() => setRead(name), NEW_NAME_MS);
    return () => clearTimeout(timer);
  }, [name, unread]);

  const at = hostOf(now);
  useEffect(() => popupAt(api, now.id, at), [api, now.id, at]);
  useEffect(() => () => popupGone(api, now.id, closed.current), [api, now.id]);
  useEffect(() => void lookAgain(api), [api, now.address]);
  useEffect(() => box.current?.focus(), [asking]);
  // Signed out of everything, or not: a message has said so if not.
  const left = useRef(false);
  useEffect(() => {
    if (left.current && !leaving) onClose(false);
    left.current = leaving;
  }, [leaving, onClose]);
  // The pressed button may be gone with the answer, and the keyboard with it.
  useEffect(() => {
    if (!any && document.activeElement === document.body) box.current?.focus();
  }, [any, said, unread]);
  useEffect(() => {
    const away = (event: Event): void => {
      if (event.target instanceof Node && !box.current?.contains(event.target) && !eye.current?.contains(event.target)) onClose(false);
    };
    // The eye closes it by its own press, also from the keyboard.
    const button = eye.current;
    const byEye = (): void => void (closed.current = true);
    button?.addEventListener("click", byEye, true);
    document.addEventListener("pointerdown", away, true);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      button?.removeEventListener("click", byEye, true);
    };
  }, [eye, onClose]);

  const press = (action: KeptTabsAction): void => {
    // The pressed button is about to be disabled, and would take the keyboard with it.
    box.current?.focus();
    void pressKept(api, action, { tab, kept, host });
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
      aria-label={asking || leaving ? "Sign out of everything" : "Your page"}
      aria-busy={any}
      tabIndex={-1}
      data-testid="eye-popup"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose(true);
      }}
    >
      {asking || leaving ? (
        <div className="eye-part">
          <h2>Sign out of everything?</h2>
          <p>All your tabs close, and what Wright is reading stops. Every site forgets you. Files you saved stay.</p>
          <div className="eye-acts">
            <Button size="row" variant="danger" loading={leaving} onClick={() => press({ do: "sign-out-of-everything" })}>
              Sign out of everything
            </Button>
            <Button size="row" disabled={leaving} onClick={() => setAsking(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <>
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
          {said?.kind === "not-lasting" || (kept.locked ? !kept.saved : kept.sites.length === 0) || site?.saved === false ? null : (
            <div className="eye-part">
              <h3>{kept.locked ? "Kept sign-ins" : "You stay signed in to"}</h3>
              {kept.locked ? (
                <div className="eye-site">
                  <span className="eye-site-name">Locked</span>
                  <Button size="row" loading={busy === "unlock"} disabled={any && busy !== "unlock"} onClick={() => press({ do: "unlock" })}>
                    Unlock
                  </Button>
                </div>
              ) : (
                <ul className="eye-sites">
                  {kept.sites.map((one) => (
                    <li key={one.name} className="eye-site">
                      <span className="eye-site-name" title={one.name}>
                        <bdi>{one.name}</bdi>
                      </span>
                      <span className="eye-quiet">{one.tabs.includes(tab.id) ? "open now" : one.saved ? sinceWhen(one.since, new Date()) : "not saved"}</span>
                      {one.tabs.includes(tab.id) ? null : (
                        <Button size="row" aria-label={`Open ${one.name}`} disabled={any} onClick={() => press({ do: "open", name: one.name })}>
                          Open
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <button type="button" className="eye-all" onClick={() => setAsking(true)}>
                Sign out of everything…
              </button>
            </div>
          )}
        </>
      )}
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
