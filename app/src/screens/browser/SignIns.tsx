// The key beside the address, and what it opens: whether the owner stays signed in to the page in front, and every site where they do, each
// to open or to sign out of (D325).
//
// Locked, it says so and nothing more: no name, and not how many there are. A site's name is the host of its address, never its title.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode, Ref } from "react";
import type { KeptSite, KeptTabsAction, OwnTab, StudioBridge } from "../../api/contract";
import { siteAt } from "../../api/whose-site";
import { Button } from "../../components/Button/Button";
import { Glyph } from "../../components/Glyph";
import { FINGER, HIDDEN } from "./glyphs";
import { KEY, LIST, LOCK, anyKept, lookAgain, popupAt, popupGone, pressKept, useKeptTabs, useKeptWork } from "./kept-tabs";
import { siteOf, useOwnTabs } from "./own-tabs";
import { keyboardIsFree, onlyFirst, useGoesWithKeyboard, usePressBeside, useUnread } from "./popup";
import { Letter, ThisSite, frontOf, neverLine } from "./StaySignedIn";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "14:05" today, "Monday" within six days, else "3 Dec". */
export function sinceWhen(iso: string, now: Date): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  if (at.toDateString() === now.toDateString()) return `Since ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  const first = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
  return at < now && at >= first ? `Since ${DAYS[at.getDay()]}` : `Since ${at.getDate()} ${MONTHS[at.getMonth()]}`;
}
const howItIs = ({ tabs, saved, since }: KeptSite): string => (tabs.length > 0 ? (saved ? "Open now" : "Open now, not saved") : saved ? sinceWhen(since, new Date()) : "Not saved");

/** `onLost`: it went with the keyboard on it. */
export function KeyButton({ ref, locked, open, onPress, onLost }: { readonly onLost: () => void; readonly ref: Ref<HTMLButtonElement>; readonly locked: boolean; readonly open: boolean; readonly onPress: () => void }) {
  const label = locked ? "Sign-ins, locked" : "Sign-ins";
  useGoesWithKeyboard(".key-button", onLost);
  return (
    <button ref={ref} type="button" className="own-row-button key-button" aria-haspopup="dialog" aria-expanded={open} aria-label={label} title={label} onClick={onPress}>
      <Glyph className="own-row-glyph">{KEY}</Glyph>
      {locked ? (
        <span className="key-lock">
          <Glyph className="key-lock-glyph">{LOCK}</Glyph>
        </span>
      ) : null}
    </button>
  );
}

interface BoxProps {
  readonly api: StudioBridge;
  readonly tab: OwnTab;
  /** The key. There is none while its line stands in the "···" menu. */
  readonly button: { readonly current: HTMLButtonElement | null };
  /** `back`: what opened it gets the keyboard. */
  readonly onClose: (back: boolean) => void;
  /** Signed out of this site, and of nothing else since. Empty: that is over. */
  readonly onSignedOut: (name: string) => void;
  /** It went with the keyboard in it. */
  readonly onLost: () => void;
}

export function SignInsBox({ api, tab, button, onClose: close, onSignedOut, onLost }: BoxProps) {
  useGoesWithKeyboard(".sign-ins", onLost);
  const box = useRef<HTMLDivElement>(null);
  const state = useKeptTabs(api);
  const work = useKeptWork(api);
  const { tabs } = useOwnTabs(api);
  const [asking, setAsking] = useState(false);
  /** The owner closed it themself, so what it said is read. */
  const closed = useRef(false);
  const byKey = useCallback((): void => void (closed.current = true), []);
  const onClose = useCallback((back: boolean): void => {
    closed.current = true;
    close(back);
  }, [close]);
  const beside = useCallback((): void => onClose(false), [onClose]);
  usePressBeside(box, button, beside, byKey);

  // While Studio works on it, the list stays as it was when the owner pressed. But never a name once it is locked.
  const mine = work.busy?.from?.place === LIST ? work.busy : undefined;
  const kept = state.locked ? state : (mine?.from?.kept ?? state);
  const { locked, sites } = kept;
  // The page in front is shown as it was when the owner opened the box, or last pressed something here. A page could move the rows otherwise.
  const front = frontOf(tab, tabs);
  const here = tab.kept !== true && front.host !== "" && !sites.some(({ name }) => siteAt(`https://${name}/`) === siteAt(tab.address));
  const now = here ? JSON.stringify(front) : "";
  const turn = `${locked} ${mine === undefined}`;
  /** `changed`: the page has changed since, and stays so for the owner until they ask, also if it changes back. `asked`: how often they did. */
  const [taken, setTaken] = useState({ now, front, turn, changed: false, asked: 0 });
  // Only the owner makes a tab a kept one.
  if (taken.turn !== turn || (tab.kept === true && taken.now !== "" && mine === undefined)) setTaken(mine === undefined ? { ...taken, now, front, turn, changed: false } : { ...taken, turn });
  else if (mine === undefined && taken.now !== "" && taken.now !== now && !taken.changed) setTaken({ ...taken, changed: true });
  const showNow = (): void => {
    box.current?.focus();
    setTaken({ now, front, turn, changed: false, asked: taken.asked + 1 });
  };
  /** How high the page's part was drawn last. */
  const height = useRef<number | undefined>(undefined);
  const { host } = taken.front;
  const part = taken.now === "" || taken.changed ? "" : neverLine(kept, host);
  const some = anyKept(kept);
  const leaving = work.leaving === true;
  const any = work.busy !== undefined || leaving;
  const said = work.said?.place === LIST ? work.said.words : undefined;

  useEffect(() => {
    popupAt(api, LIST, "");
    return () => popupGone(api, LIST, closed.current);
  }, [api]);
  // A site is open or not by where the tabs are. Only their sites count: a page can change the rest of its address all the time.
  const where = tabs.map((one) => `${one.id} ${siteOf(one.address)}`).join("\n");
  useEffect(() => void lookAgain(api), [api, where]);
  useEffect(() => box.current?.focus(), [asking]);
  // Signed out of everything, or not: a message has said so if not.
  const left = useRef(false);
  useEffect(() => {
    if (left.current && !leaving) onClose(false);
    left.current = leaving;
  }, [leaving, onClose]);
  // The pressed button may be gone with the answer, and the keyboard with it.
  useEffect(() => {
    if (!any && keyboardIsFree()) box.current?.focus();
  }, [any, said, locked, sites, taken]);

  const press = (action: KeptTabsAction): void => {
    // The pressed button is about to be disabled, and would take the keyboard with it.
    box.current?.focus();
    onSignedOut("");
    void pressKept(api, action, { place: LIST, tab, kept: state, host }).then((done) => void (done && action.do === "sign-out" && onSignedOut(action.name)));
  };
  const waits = any && mine === undefined;
  // Whatever moves the rows can bring another site under the mouse, and "Lock now" comes where "Unlock" was.
  const moved = useUnread(JSON.stringify([sites.map(({ name }) => name), taken.now, taken.changed, taken.asked, kept.ready, part, waits, work.said?.at]));
  const turned = useUnread(String(locked));

  return (
    <div
      ref={box}
      className="eye-popup sign-ins"
      role="dialog"
      aria-label={asking || leaving ? "Sign out of everything" : "Sign-ins"}
      aria-busy={any}
      tabIndex={-1}
      data-testid="sign-ins"
      onClickCapture={onlyFirst}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose(true);
      }}
    >
      {asking || leaving ? (
        <div className="eye-part sign-ins-ask">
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
          {taken.now === "" ? null : <ThisSite tab={tab.id} front={taken.front} changed={taken.changed} height={height} onShow={showNow} kept={kept} busy={mine?.from?.tab?.id === tab.id ? mine.action.do : undefined} off={any || moved || turned} press={press} />}
          {some ? <div className="sign-ins-top">
            <div>
              <h2>{locked ? "Sign-ins are locked" : "Sign-ins"}</h2>
              {locked ? <p className="eye-quiet">Your finger shows the sites.</p> : <p className="eye-quiet">Signing out of a site closes its tabs, and those that were on it before. Save what you typed first.</p>}
            </div>
            {locked ? (
              <Button variant="primary" icon={<Glyph className="sign-ins-lock">{FINGER}</Glyph>} loading={mine?.action.do === "unlock"} disabled={mine?.action.do !== "unlock" && (any || turned)} onClick={() => press({ do: "unlock" })}>
                Unlock
              </Button>
            ) : (
              <Button size="row" icon={<Glyph className="sign-ins-lock">{LOCK}</Glyph>} disabled={turned} onClick={() => press({ do: "lock" })}>
                Lock now
              </Button>
            )}
          </div> : null}
          {said === undefined ? null : (
            <p className={`sign-ins-said ${said.kind === "failed" ? "eye-failed" : "eye-quiet"}`} role={said.kind === "failed" ? "alert" : "status"}>
              <b>{said.title}.</b> {said.body}
            </p>
          )}
          {waits ? <p className="sign-ins-said eye-quiet">Studio is still working on what you pressed before.</p> : null}
          {locked || sites.length === 0 ? null : (
            <ul className="sign-ins-list" aria-label="Sites you stay signed in to">
              {sites.map((site) => (
                <Site key={site.name} site={site} here={site.tabs.includes(tab.id)} off={any || moved} leaves={mine?.action.do === "sign-out" && mine.action.name === site.name} press={press} />
              ))}
            </ul>
          )}
          {/* Below the list, where it moves no row. */}
          {taken.now === "" && now !== "" && mine === undefined ? (
            <p className="sign-ins-later" role="status">
              This page has changed.{" "}
              <button type="button" className="sign-ins-link" onClick={showNow}>
                Show it
              </button>
            </p>
          ) : null}
          <footer>
            <span>
              <Glyph className="sign-ins-eye">{HIDDEN}</Glyph>
              Wright can&apos;t see these
            </span>
            {/* Also while they are locked: when a finger can't open them any more, this is the way out. */}
            <button type="button" className="eye-all" onClick={() => setAsking(true)}>
              Sign out of everything…
            </button>
          </footer>
        </>
      )}
    </div>
  );
}

function Site({ site, here, off, leaves, press }: { readonly site: KeptSite; readonly here: boolean; readonly off: boolean; readonly leaves: boolean; readonly press: (action: KeptTabsAction) => void }): ReactNode {
  const { name, tabs } = site;
  return (
    <li>
      <Letter name={name} />
      <div className="sign-ins-site">
        <span className="eye-site-name" title={name}>
          <bdi>{name}</bdi>
        </span>
        <span className="eye-quiet">{howItIs(site)}</span>
      </div>
      {here ? null : (
        <Button size="row" aria-label={tabs.length > 0 ? `Go to the tab of ${name}` : `Open ${name}`} disabled={off} onClick={() => press({ do: "open", name })}>
          {tabs.length > 0 ? "Go to tab" : "Open"}
        </Button>
      )}
      <Button size="row" variant="danger" aria-label={`Sign out of ${name}`} loading={leaves} disabled={off && !leaves} onClick={() => press({ do: "sign-out", name })}>
        Sign out
      </Button>
    </li>
  );
}
