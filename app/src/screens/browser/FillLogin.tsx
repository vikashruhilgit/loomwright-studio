// "Fill in" (D333): the page in front asks for a password, and one is saved for its exact address. The owner presses, gives a finger, and
// username and password stand in the page. They press "Sign in" there themselves.
//
// The window has the username and the site, and never the password. While the saved ones are locked nothing here appears by itself:
// Studio doesn't know then that there is one.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { KeptLogin, KeptTabsState, OwnTab, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { Glyph } from "../../components/Glyph";
import { FINGER } from "./glyphs";
import { LIST, pressKept, useKeptTabs, useKeptWork } from "./kept-tabs";
import { useOwnTabs } from "./own-tabs";
import { onlyFirst, useUnread } from "./popup";
import { Username, placeOf, plainly } from "./SavedLogin";
import { Letter } from "./StaySignedIn";

/** It comes unasked, so what is pressed just then was meant for the page. */
const NOT_YET_MS = 800;

/** The logins for the page in front. None while they are locked. */
export const loginsFor = (tab: OwnTab, { locked, logins = [] }: KeptTabsState): readonly KeptLogin[] => (locked || tab.fills === undefined || tab.trouble?.instead === true ? [] : logins.filter(({ site }) => site === tab.fills));

/** Whether the owner has put the line away, or used it, on this page. It comes back on the next page, also one at the same address, and when they open the key's list. */
export function usePutAway(api: StudioBridge): { readonly away: (tab: OwnTab) => boolean; readonly put: (tab: OwnTab) => void; readonly back: (tab: number) => void } {
  const { tabs } = useOwnTabs(api);
  const [gone, setGone] = useState<ReadonlyMap<number, number | undefined>>(new Map());
  const stale = [...gone].filter(([id, on]) => {
    const tab = tabs.find((one) => one.id === id);
    // While it asks for no password nothing says which page it is.
    return tab === undefined || (tab.fills !== undefined && tab.fillsOn !== on);
  });
  if (stale.length > 0) setGone(new Map([...gone].filter(([id]) => !stale.some(([other]) => other === id))));
  const put = useCallback((tab: OwnTab): void => setGone((was) => new Map(was).set(tab.id, tab.fillsOn)), []);
  const back = useCallback((id: number): void => setGone((was) => (was.has(id) ? new Map([...was].filter(([other]) => other !== id)) : was)), []);
  return { away: (tab) => gone.has(tab.id) && gone.get(tab.id) === tab.fillsOn, put, back };
}

/** It takes no keyboard, and goes as soon as the owner goes on with the page. `button`: the key. */
export function FillOffer({ api, tab, button, onAway }: { readonly api: StudioBridge; readonly tab: OwnTab; readonly button: { readonly current: HTMLButtonElement | null }; readonly onAway: () => void }): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  const kept = useKeptTabs(api);
  const work = useKeptWork(api);
  const logins = loginsFor(tab, kept);
  const site = tab.fills ?? "";
  const mine = work.busy?.action.do === "fill-login" && work.busy.action.tab === tab.id ? work.busy.action.id : undefined;
  const unread = useUnread(JSON.stringify(logins));
  const came = useRef(-Infinity);
  const busy = useRef(false);
  useEffect(() => void (busy.current = mine !== undefined), [mine]);
  const leave = (): void => {
    // Not out of the page, where the owner may be typing by now.
    if (document.hasFocus() && (document.activeElement === document.body || box.current?.contains(document.activeElement) === true)) (button.current ?? document.querySelector<HTMLElement>(".page-more"))?.focus();
    onAway();
  };
  // The window draws anew with every word from Studio, such as a title that changes. The line came only once.
  const goes = useRef(onAway);
  useEffect(() => void (goes.current = onAway));
  useEffect(() => {
    came.current = performance.now();
    const away = (event: Event): void => {
      if (!busy.current && performance.now() - came.current >= NOT_YET_MS && event.target instanceof Node && !box.current?.contains(event.target) && !button.current?.contains(event.target)) goes.current();
    };
    for (const event of ["pointerdown", "wheel"] as const) document.addEventListener(event, away, { capture: true, passive: true });
    return () => {
      for (const event of ["pointerdown", "wheel"] as const) document.removeEventListener(event, away, { capture: true });
    };
  }, [button]);
  const press = (id: string): void => {
    if (performance.now() - came.current < NOT_YET_MS || work.busy !== undefined || work.leaving === true) return;
    // What went wrong is said in a message, and the line stays for another try.
    void pressKept(api, { do: "fill-login", tab: tab.id, id, site }, { place: LIST, tab, kept, host: placeOf(site) }).then((done) => done && leave());
  };
  return (
    <div
      ref={box}
      className="eye-popup sign-ins fill-offer"
      role="group"
      aria-label={`Fill in your password for ${placeOf(site)}`}
      aria-busy={mine !== undefined}
      data-testid="fill-offer"
      onClickCapture={onlyFirst}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || mine !== undefined) return;
        event.stopPropagation();
        leave();
      }}
    >
      <ul>
        {logins.map(({ id, username }) => (
          <li key={id} className="sign-ins-one">
            <Letter name={placeOf(site)} />
            <div className="sign-ins-site">
              <span className="fill-who">
                <Username of={username} />
              </span>
              <span className="eye-quiet fill-place" title={placeOf(site)}>
                Saved for <bdi>{placeOf(site)}</bdi>
              </span>
            </div>
            <Button variant="primary" icon={<Glyph className="sign-ins-lock">{FINGER}</Glyph>} aria-label={`Fill in ${plainly(username)}`} loading={mine === id} disabled={mine !== id && (unread || work.busy !== undefined || work.leaving === true)} onClick={() => press(id)}>
              Fill in
            </Button>
          </li>
        ))}
      </ul>
      <button type="button" className="own-row-button" aria-label="Close" title="Close" disabled={mine !== undefined} onClick={leave}>
        <Glyph className="own-row-glyph">
          <path d="M18 6 6 18M6 6l12 12" />
        </Glyph>
      </button>
    </div>
  );
}
