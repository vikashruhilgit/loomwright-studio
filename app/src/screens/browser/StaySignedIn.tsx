// "Stay signed in" (D325): the question that comes by itself after a sign-in, which can save the password too (D328), and the same for the page in front in the box under the
// key. Both do the same, and say the same of what it brings along.
//
// That somebody signed in is a guess, which a page can bring about for itself. So all that is said is the host of the page's own
// address, and nothing happens without the owner's press.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { KeptTabsAction, KeptTabsState, OwnTab, StudioBridge } from "../../api/contract";
import { siteAt } from "../../api/whose-site";
import { Button } from "../../components/Button/Button";
import { Glyph } from "../../components/Glyph";
import { WORDS } from "../../platform/words";
import { LIST, pressKept, useKeptTabs, useKeptWork } from "./kept-tabs";
import { act, siteOf, useOwnTabs } from "./own-tabs";
import { onlyFirst, useUnread } from "./popup";
import { Dots, Username, placeOf, plainly } from "./SavedLogin";

/** The question goes by itself after this, unless the owner is at it. The key stays. */
const GOES_MS = 30_000;
/** It comes unasked, so what is pressed just then was meant for the page. */
const NOT_YET_MS = 800;

/** As the owner is shown it. Empty while the tab has no page of a site. One from this computer (D329) is none: nothing of it is kept. */
export const hostOf = (tab: OwnTab): string => (tab.page && tab.local !== true && tab.trouble?.instead !== true && /^https?:/.test(tab.address) ? siteOf(tab.address) : "");

export function Letter({ name }: { readonly name: string }) {
  return (
    <span className="sign-ins-letter" aria-hidden="true">
      {[...name][0]?.toUpperCase()}
    </span>
  );
}

/** What the page in front, and the owner's other tabs, say of staying signed in there. Pages can change all of it. */
export interface Front {
  readonly host: string;
  /** Another tab is at the same host, and goes along. */
  readonly others: boolean;
  /** The site, if a tab at another host of it is signed out. */
  readonly apart: string | null;
  readonly through: boolean;
}
export function frontOf(tab: OwnTab, tabs: readonly OwnTab[]): Front {
  const host = hostOf(tab);
  // Keeping empties the whole site out of the ordinary tabs, but takes only this address along.
  const whole = siteAt(tab.address);
  return {
    host,
    others: tabs.some((one) => one.id !== tab.id && one.kept !== true && hostOf(one) === host),
    apart: whole !== undefined && tabs.some((one) => one.kept !== true && siteOf(one.address) !== host && siteAt(one.address) === whole) ? whole : null,
    through: tab.through === true,
  };
}

/** What the page's part says of Studio not asking there. */
export const neverLine = ({ never }: KeptTabsState, host: string): "" | "lost" | "never" => (never === "unreadable" ? "lost" : never?.includes(host) === true ? "never" : "");

/** What it brings along, each only where it does. */
function Brings({ front, kept }: { readonly front: Front; readonly kept: KeptTabsState }): ReactNode {
  return (
    <>
      <p>
        {front.others ? "Your tabs of this site load once more" : "The page loads once more"}.{kept.locked && kept.saved ? " Your finger is asked first." : ""}
      </p>
      {front.apart !== null ? (
        <p>
          Your other tabs of <b>{front.apart}</b> will be signed out. Save what you typed there first.
        </p>
      ) : null}
      {front.through ? <p>If you signed in through another site, such as Google, someone at your computer may get back in through it without your finger.</p> : null}
    </>
  );
}

/**
 * The page in front, at the top of the box under the key. Everything below it stands where it stood, whatever a page does: `front` is as
 * the owner was shown it, and once the page has changed, this says so at the same height until they ask for it.
 */
export function ThisSite({ tab, front, changed, height, onShow, kept, busy, off, press }: { readonly tab: number; readonly front: Front; readonly changed: boolean; /** Outlives this part, which goes while the owner is asked about signing out of everything. */ readonly height: { current: number | undefined }; readonly onShow: () => void; readonly kept: KeptTabsState; readonly busy: string | undefined; readonly off: boolean; readonly press: (action: KeptTabsAction) => void }) {
  const { host } = front;
  const part = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!changed) height.current = part.current?.getBoundingClientRect().height;
  });
  if (changed)
    return (
      <section ref={part} className="sign-ins-here sign-ins-changed" aria-label="This page" style={{ height: height.current }}>
        <p role="status">
          This page has changed.{" "}
          <button type="button" className="sign-ins-link" onClick={onShow}>
            Show it
          </button>
        </p>
      </section>
    );
  if (!kept.ready)
    return (
      <section ref={part} className="sign-ins-here" aria-label="This page">
        <h2>Keeping a sign-in needs Touch ID</h2>
        <div className="sign-ins-brings">
          <p>Set it up in {WORDS.settingsApp}. Until then sites forget you when you quit Studio.</p>
        </div>
      </section>
    );
  const never = neverLine(kept, host);
  const lost = never === "lost";
  return (
    <section ref={part} className="sign-ins-here" aria-label="This page">
      <div className="sign-ins-one">
        <Letter name={host} />
        <div className="sign-ins-site">
          <span className="eye-site-name" title={host}>
            <bdi>{host}</bdi>
          </span>
          <span className="eye-quiet">Forgotten when you quit Studio</span>
        </div>
        <Button variant="primary" aria-label={`Stay signed in to ${host}`} loading={busy === "keep"} disabled={off && busy !== "keep"} onClick={() => press({ do: "keep", tab, host })}>
          Stay signed in
        </Button>
      </div>
      <div className="sign-ins-brings">
        <Brings front={front} kept={kept} />
        {never !== "" ? (
          <p>
            {lost ? `Studio can't read your list of "Never" sites, so it asks nowhere.` : "Studio doesn't ask here after a sign-in."}{" "}
            <button type="button" className="sign-ins-link" disabled={off} onClick={() => press({ do: "ask-again", tab, host })}>
              {lost ? "Forget that list" : "Ask again"}
            </button>
          </p>
        ) : null}
      </div>
    </section>
  );
}

/** The site as the question names it: with its port where that isn't the usual one, as a password is for that port alone. A sign-in is for all of them. */
export function askedOf(host: string, { address, login }: Pick<OwnTab, "address" | "login">): string {
  const url = URL.parse(address);
  return login !== undefined && url !== null && url.origin === login.site && url.port !== "" ? `${host}:${url.port}` : host;
}

/** The question. It takes no keyboard, and goes as soon as the owner goes on with the page. `button`: the key. */
export function StayOffer({ api, tab, button }: { readonly api: StudioBridge; readonly tab: OwnTab; readonly button: { readonly current: HTMLButtonElement | null } }) {
  const box = useRef<HTMLDivElement>(null);
  const kept = useKeptTabs(api);
  const work = useKeptWork(api);
  const { tabs } = useOwnTabs(api);
  const { id } = tab;
  const front = frontOf(tab, tabs);
  const { host } = front;
  /** What it says of the press has only just changed. */
  const { login } = tab;
  const asked = askedOf(host, tab);
  const unread = useUnread(JSON.stringify([front, kept.locked && kept.saved, login]));
  const [ticked, setTicked] = useState({ stay: true, login: true });
  const what = { stay: ticked.stay, login: login !== undefined && ticked.login };
  const came = useRef(-Infinity);
  const asks = work.busy?.from?.place === LIST && work.busy.from.tab?.id === id ? work.busy.action.do : undefined;
  const busy = useRef(false);
  useEffect(() => void (busy.current = asks !== undefined), [asks]);
  const notNow = useCallback((): void => act(api, { do: "not-now", tab: id }), [api, id]);
  /** The keyboard was in the question, which is about to go. */
  const leave = (): void => {
    notNow();
    // Not out of the page, where the owner may be typing by now.
    if (document.hasFocus()) (button.current ?? document.querySelector<HTMLElement>(".page-more"))?.focus();
  };
  useEffect(() => {
    came.current = performance.now();
    const early = (): boolean => performance.now() - came.current < NOT_YET_MS;
    const away = (event: Event): void => {
      if (!busy.current && !early() && event.target instanceof Node && !box.current?.contains(event.target) && !button.current?.contains(event.target)) notNow();
    };
    let timer = setTimeout(function go(): void {
      if (busy.current || box.current?.matches(":hover, :focus-within") === true) timer = setTimeout(go, GOES_MS / 3);
      else notNow();
    }, GOES_MS);
    for (const event of ["pointerdown", "wheel"] as const) document.addEventListener(event, away, { capture: true, passive: true });
    return () => {
      clearTimeout(timer);
      for (const event of ["pointerdown", "wheel"] as const) document.removeEventListener(event, away, { capture: true });
    };
  }, [host, button, notNow]);
  const press = (action: KeptTabsAction): void => {
    if (performance.now() - came.current < NOT_YET_MS || work.busy !== undefined || work.leaving === true) return;
    // Whatever comes of it is said in a message, so the question has done its part.
    void pressKept(api, action, { place: LIST, tab, kept, host }).then(() => (document.activeElement === document.body || box.current?.contains(document.activeElement) === true ? leave() : notNow()));
  };
  const works = asks === "keep" || asks === "remember";
  const off = unread || work.leaving === true || (work.busy !== undefined && asks === undefined);
  return (
    <div
      ref={box}
      className="eye-popup sign-ins stay-offer"
      role="group"
      aria-label={login === undefined ? `Stay signed in to ${host}?` : `Remember ${asked}?`}
      aria-busy={asks !== undefined}
      data-testid="stay-offer"
      onClickCapture={onlyFirst}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || asks !== undefined) return;
        event.stopPropagation();
        leave();
      }}
    >
      <div className="sign-ins-one">
        <Letter name={host} />
        <h2 title={asked}>
          {login === undefined ? "Stay signed in to " : "Remember "}
          <bdi>{asked}</bdi>?
        </h2>
        <button type="button" className="own-row-button" aria-label="Close" title="Close" disabled={asks !== undefined} onClick={leave}>
          <Glyph className="own-row-glyph">
            <path d="M18 6 6 18M6 6l12 12" />
          </Glyph>
        </button>
      </div>
      <div className="sign-ins-brings">
        <p>Locked on this {WORDS.computer}. Only your finger opens it.</p>
        {login === undefined ? <Brings front={front} kept={kept} /> : null}
      </div>
      {login === undefined ? null : (
        <>
          <div className="stay-ticks">
            <label>
              <input type="checkbox" checked={ticked.stay} disabled={asks !== undefined} onChange={(event) => setTicked({ ...ticked, stay: event.currentTarget.checked })} />
              <span>Stay signed in</span>
              <small>No signing in next time</small>
            </label>
            <label>
              <input type="checkbox" checked={ticked.login} disabled={asks !== undefined} aria-label={`Save the password of ${plainly(login.username)} for ${placeOf(login.site)}`} onChange={(event) => setTicked({ ...ticked, login: event.currentTarget.checked })} />
              <span>Save the password</span>
              <small>
                <Username of={login.username} /> <Dots />
              </small>
            </label>
            {/* It can be typed at another address than the one the owner ends up at. */}
            {login.site === URL.parse(tab.address)?.origin ? null : (
              <p>
                The password is for <b>{placeOf(login.site)}</b>.
              </p>
            )}
          </div>
          {/* Its room stays without the tick, so that no button moves. */}
          <div className="sign-ins-brings" style={what.stay ? undefined : { visibility: "hidden" }}>
            <Brings front={front} kept={kept} />
          </div>
          {!what.stay && kept.locked && kept.saved ? <span className="vh">Your finger is asked first.</span> : null}
        </>
      )}
      <div className="stay-acts">
        <Button size="row" variant="primary" loading={works} disabled={(off && !works) || asks === "never" || (login !== undefined && !what.stay && !what.login)} onClick={() => press(login === undefined ? { do: "keep", tab: id, host } : { do: "remember", tab: id, host, ...what })}>
          {login === undefined ? "Stay signed in" : "Remember"}
        </Button>
        <Button size="row" disabled={asks !== undefined} onClick={leave}>
          Not now
        </Button>
        <button type="button" className="sign-ins-link" disabled={off || asks !== undefined} onClick={() => press({ do: "never", tab: id, host })}>
          Never for this site
        </button>
      </div>
    </div>
  );
}
