// "Stay signed in" (D325): the question that comes by itself after a sign-in, and the same for the page in front in the box under the
// key. Both do the same, and say the same of what it brings along.
//
// That somebody signed in is a guess, which a page can bring about for itself. So all that is said is the host of the page's own
// address, and nothing happens without the owner's press.
import { useCallback, useEffect, useRef } from "react";
import type { ReactNode } from "react";
import type { KeptTabsAction, KeptTabsState, OwnTab, StudioBridge } from "../../api/contract";
import { siteAt } from "../../api/whose-site";
import { Button } from "../../components/Button/Button";
import { Glyph } from "../../components/Glyph";
import { WORDS } from "../../platform/words";
import { LIST, pressKept, useKeptTabs, useKeptWork } from "./kept-tabs";
import { act, siteOf, useOwnTabs } from "./own-tabs";
import { onlyFirst } from "./popup";

/** The question goes by itself after this, unless the owner is at it. The key stays. */
const GOES_MS = 30_000;
/** It comes unasked, so what is pressed just then was meant for the page. */
const NOT_YET_MS = 800;

/** As the owner is shown it. Empty while the tab has no page of a site. */
export const hostOf = (tab: OwnTab): string => (tab.page && tab.trouble?.instead !== true && /^https?:/.test(tab.address) ? siteOf(tab.address) : "");

export function Letter({ name }: { readonly name: string }) {
  return (
    <span className="sign-ins-letter" aria-hidden="true">
      {[...name][0]?.toUpperCase()}
    </span>
  );
}

/** What it brings along, each only where it does. */
function Brings({ api, tab, kept }: { readonly api: StudioBridge; readonly tab: OwnTab; readonly kept: KeptTabsState }): ReactNode {
  const { tabs } = useOwnTabs(api);
  const host = hostOf(tab);
  const others = tabs.some((one) => one.id !== tab.id && one.kept !== true && hostOf(one) === host);
  // Keeping empties the whole site out of the ordinary tabs, but takes only this address along.
  const whole = siteAt(tab.address);
  const apart = whole !== undefined && tabs.some((one) => one.kept !== true && siteOf(one.address) !== host && siteAt(one.address) === whole);
  return (
    <>
      <p>
        {others ? "Your tabs of this site load once more" : "The page loads once more"}.{kept.locked && kept.saved ? " Your finger is asked first." : ""}
      </p>
      {apart ? (
        <p>
          Your other tabs of <b>{whole}</b> will be signed out. Save what you typed there first.
        </p>
      ) : null}
      {tab.through === true ? <p>If you signed in through another site, such as Google, someone at your computer may get back in through it without your finger.</p> : null}
    </>
  );
}

/** The page in front, at the top of the box under the key. */
export function ThisSite({ api, tab, kept, busy, off, press }: { readonly api: StudioBridge; readonly tab: OwnTab; readonly kept: KeptTabsState; readonly busy: string | undefined; readonly off: boolean; readonly press: (action: KeptTabsAction) => void }) {
  const host = hostOf(tab);
  if (!kept.ready)
    return (
      <section className="sign-ins-here" aria-label="This page">
        <h2>Keeping a sign-in needs Touch ID</h2>
        <div className="sign-ins-brings">
          <p>Set it up in {WORDS.settingsApp}. Until then sites forget you when you quit Studio.</p>
        </div>
      </section>
    );
  return (
    <section className="sign-ins-here" aria-label="This page">
      <div className="sign-ins-one">
        <Letter name={host} />
        <div className="sign-ins-site">
          <span className="eye-site-name" title={host}>
            <bdi>{host}</bdi>
          </span>
          <span className="eye-quiet">Forgotten when you quit Studio</span>
        </div>
        <Button variant="primary" aria-label={`Stay signed in to ${host}`} loading={busy === "keep"} disabled={off && busy !== "keep"} onClick={() => press({ do: "keep", tab: tab.id, host })}>
          Stay signed in
        </Button>
      </div>
      <div className="sign-ins-brings">
        <Brings api={api} tab={tab} kept={kept} />
        {kept.never?.includes(host) === true ? (
          <p>
            Studio doesn&apos;t ask here after a sign-in.{" "}
            <button type="button" className="sign-ins-link" disabled={off} onClick={() => press({ do: "ask-again", tab: tab.id, host })}>
              Ask again
            </button>
          </p>
        ) : null}
      </div>
    </section>
  );
}

/** The question. It takes no keyboard, and goes as soon as the owner goes on with the page. `button`: the key. */
export function StayOffer({ api, tab, button }: { readonly api: StudioBridge; readonly tab: OwnTab; readonly button: { readonly current: HTMLButtonElement | null } }) {
  const box = useRef<HTMLDivElement>(null);
  const kept = useKeptTabs(api);
  const work = useKeptWork(api);
  const { id } = tab;
  const host = hostOf(tab);
  const came = useRef(-Infinity);
  const asks = work.busy?.from?.place === LIST && work.busy.from.tab?.id === id ? work.busy.action.do : undefined;
  const busy = useRef(false);
  useEffect(() => void (busy.current = asks !== undefined), [asks]);
  const notNow = useCallback((): void => act(api, { do: "not-now", tab: id }), [api, id]);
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
    void pressKept(api, action, { place: LIST, tab, kept, host }).then(notNow);
  };
  const off = work.leaving === true || (work.busy !== undefined && asks === undefined);
  return (
    <div
      ref={box}
      className="eye-popup sign-ins stay-offer"
      role="group"
      aria-label={`Stay signed in to ${host}?`}
      aria-busy={asks !== undefined}
      data-testid="stay-offer"
      onClickCapture={onlyFirst}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || asks !== undefined) return;
        event.stopPropagation();
        notNow();
        button.current?.focus();
      }}
    >
      <div className="sign-ins-one">
        <Letter name={host} />
        <h2 title={host}>
          Stay signed in to <bdi>{host}</bdi>?
        </h2>
        <button type="button" className="own-row-button" aria-label="Close" title="Close" disabled={asks !== undefined} onClick={notNow}>
          <Glyph className="own-row-glyph">
            <path d="M18 6 6 18M6 6l12 12" />
          </Glyph>
        </button>
      </div>
      <div className="sign-ins-brings">
        <p>Locked on this {WORDS.computer}. Only your finger opens it.</p>
        <Brings api={api} tab={tab} kept={kept} />
      </div>
      <div className="stay-acts">
        <Button size="row" variant="primary" loading={asks === "keep"} disabled={off || asks === "never"} onClick={() => press({ do: "keep", tab: id, host })}>
          Stay signed in
        </Button>
        <Button size="row" disabled={asks !== undefined} onClick={notNow}>
          Not now
        </Button>
        <button type="button" className="sign-ins-link" disabled={off || asks !== undefined} onClick={() => press({ do: "never", tab: id, host })}>
          Never for this site
        </button>
      </div>
    </div>
  );
}
