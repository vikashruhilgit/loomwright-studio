// The owner's own tab on the Browser screen (D263): the row above the page, and the page's place. The page itself is the main
// process's; it lies over the empty box drawn here, so the owner's mouse and keys reach it. While Studio draws something over the box
// (a dialog, the command palette, a message, a tip) the page goes below, and shows through the box.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, Ref } from "react";
import { SEARCH_ENGINES } from "../../api/contract";
import type { OwnTab, PageCover, SearchEngine, StudioBridge, WindowPlace } from "../../api/contract";
import { modalOpen } from "../../commands/keyboard";
import { commandRegistry } from "../../commands/registry";
import { Button } from "../../components/Button/Button";
import { Glyph } from "../../components/Glyph";
import { AskWright } from "./AskWright";
import { HeldPage, HoldButtons } from "./HeldPage";
import { useHeld } from "./held";
import { EyeButton } from "./EyePopup";
import { PageMenu, WidthChip, WidthEdge } from "./PageWidth";
import { keyboardIsFree } from "./popup";
import { FillOffer, loginsFor, usePutAway } from "./FillLogin";
import { KeyButton, SignInsBox } from "./SignIns";
import { StayOffer, askedOf, hostOf } from "./StaySignedIn";
import { anyKept, useKeptTabs } from "./kept-tabs";
import { ROOM, setShown, useWidth, useZoom } from "./page-width";
import { ENGINE_NAMES, act, shownAddress, tabName, troubleText, useOwnTabs } from "./own-tabs";

const LOOK_EVERY_MS = 100;
/** How far apart the points are that are looked at for something over the page. Nothing Studio lays there is smaller. */
const STEP = { x: 80, y: 20 };
/** What shows a tip while the mouse or the keyboard is on it. A tip is drawn by its owner's style, so no point finds it. */
const TIPS = ":is(.window.folded [data-tip], .iconbtn, .dock-btn, .dock-health)";

/** Where the page goes now, or null while there is no room for it. */
export function placeOf(box: Element): WindowPlace | null {
  const at = box.getBoundingClientRect();
  // Something above can push the box down; the page must not go over the bottom bar.
  const within = box.closest(".content")?.getBoundingClientRect() ?? at;
  const [x, y] = [Math.max(at.left, within.left), Math.max(at.top, within.top)];
  const [width, height] = [Math.min(at.right, within.right) - x, Math.min(at.bottom, within.bottom) - y];
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

/** What Studio draws over the page's place. `messages`: whether one of its messages counts. */
export function coverOf(box: Element, { x, y, width, height }: WindowPlace, messages = true): PageCover {
  if (modalOpen() || document.querySelector(".cp-overlay") !== null) return "dialog";
  if (document.querySelector(`${TIPS}:hover`) !== null || (document.hasFocus() && document.querySelector(`${TIPS}:focus-visible`) !== null)) return "over";
  return laidOver(box, { x, y, width, height }, messages) ? "over" : "none";
}
/** Whether something of Studio's lies over this place. `box`: the page's own, which is there to be seen through. */
export function laidOver(box: Element, { x, y, width, height }: WindowPlace, messages = true): boolean {
  const last = { x: x + width - 2, y: y + height - 2 };
  for (let down = y + 2; ; down = Math.min(down + STEP.y, last.y)) {
    for (let right = x + 2; ; right = Math.min(right + STEP.x, last.x)) {
      const top = document.elementFromPoint(right, down);
      if (top !== null && !box.contains(top) && !top.contains(box) && (messages || top.closest(".toast-stack") === null)) return true;
      if (right >= last.x) break;
    }
    if (down >= last.y) return false;
  }
}

/** The empty box, and the page in it. `there`: the page is, so the box is see-through. */
function PageBox({ api, tab }: { readonly api: StudioBridge; readonly tab: number }) {
  const box = useRef<HTMLDivElement>(null);
  /** Where Find's box lies over it. */
  const { find } = useOwnTabs(api);
  const findAt = useRef(find);
  findAt.current = find;
  const [there, setThere] = useState(false);
  const { points } = useWidth(api, tab);
  const zoom = useZoom(api);
  useLayoutEffect(() => {
    const el = box.current;
    if (el === null || typeof ResizeObserver === "undefined") return undefined;
    const watch = new ResizeObserver(() => setShown(api, Math.round(el.getBoundingClientRect().width * zoom)));
    watch.observe(el);
    return () => watch.disconnect();
  }, [api, zoom]);
  useEffect(() => {
    const own = api.ownTabs;
    const el = box.current;
    if (own === undefined || el === null) return undefined;
    let last: string | undefined;
    let over = false;
    /** The owner pressed the page beside messages that lie over it: it comes back up, until they are gone or a new one comes. */
    let pressed: ReadonlySet<Element> | undefined;
    const messages = (): Element[] => [...document.querySelectorAll(".toast")];
    const look = (): void => {
      if (over) return;
      const place = placeOf(el);
      const found = place === null ? "none" : coverOf(el, place);
      // One that says something failed always stays in sight.
      const said = messages();
      if (found !== "over" || said.length === 0 || said.some((m) => pressed?.has(m) !== true || m.querySelector('[data-state="failed"]') !== null)) pressed = undefined;
      const cover = pressed === undefined || place === null ? found : coverOf(el, place, false);
      // Find's box stays in use under a message or a tip that lies elsewhere. In a narrow page it can stand beside it, and be covered alone.
      const free = cover === "dialog" || findAt.current === undefined ? undefined : !laidOver(el, findAt.current);
      const now = JSON.stringify([place, cover, free]);
      if (now === last) return;
      last = now;
      (free === undefined ? own.place(place, cover) : own.place(place, cover, undefined, free)).then(
        (is) => void (last === now && !over && setThere(is)),
        // Asked again at the next look.
        () => void (last === now && (last = undefined)),
      );
    };
    const press = (): void => {
      pressed = new Set(messages());
      look();
    };
    el.addEventListener("pointerdown", press);
    look();
    // The box can move without changing its size, which no single event says. What is laid over it is seen at once.
    const timer = setInterval(look, LOOK_EVERY_MS);
    let frame = 0;
    const soon = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(look);
    };
    const seen = new MutationObserver(soon);
    seen.observe(document.body, { childList: true, subtree: true });
    const size = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(soon);
    size?.observe(el);
    const events = ["resize", "pointerover", "focusin"] as const;
    for (const event of events) window.addEventListener(event, soon);
    return () => {
      over = true;
      clearInterval(timer);
      cancelAnimationFrame(frame);
      seen.disconnect();
      size?.disconnect();
      for (const event of events) window.removeEventListener(event, soon);
      void own.place(null, "none").catch(() => undefined);
    };
  }, [api]);
  const width = points === undefined ? undefined : `min(100% - ${2 * ROOM}px, ${points / zoom}px)`;
  return (
    <div ref={box} className="own-page" data-testid="own-page" data-there={there ? "" : undefined} data-width={width} style={{ width }}>
      {points === undefined ? null : <WidthEdge api={api} tab={tab} box={box} zoom={zoom} />}
    </div>
  );
}

function Trouble({ api, tab }: { readonly api: StudioBridge; readonly tab: OwnTab }) {
  if (tab.trouble === null) return null;
  const [title, more] = troubleText(tab.trouble);
  const again = tab.address !== "" && ["not-found", "could-not-load", "stopped", "crashed", "bad-certificate", "no-answer", "studio-unsure"].includes(tab.trouble.reason);
  if (tab.trouble.instead)
    return (
      <section className="browser-card own-trouble" role="alert" data-testid="own-trouble">
        <h2>{title}</h2>
        {tab.address === "" ? null : <p className="own-trouble-address">{shownAddress(tab.address)}</p>}
        <p>{more}</p>
        {again || tab.back ? (
          <div className="browser-acts">
            {again ? (
              <Button variant="primary" onClick={() => act(api, { do: "reload", tab: tab.id })}>
                Try again
              </Button>
            ) : null}
            {tab.back ? <Button onClick={() => act(api, { do: "back", tab: tab.id })}>Go back</Button> : null}
          </div>
        ) : null}
      </section>
    );
  const { site } = tab.trouble;
  if (site !== undefined && tab.trouble.reason === "window")
    return (
      <div className="own-note" role="alert" data-testid="own-note">
        <p>
          <b>{title}.</b> It leads to {shownAddress(site)}
        </p>
        <div className="own-note-acts">
          <Button size="row" onClick={() => act(api, { do: "open-window", tab: tab.id, site })}>
            Open it
          </Button>
          <Button size="row" onClick={() => act(api, { do: "dismiss", tab: tab.id })}>
            Not now
          </Button>
        </div>
      </div>
    );
  return (
    <div className="own-note" role="alert" data-testid="own-note">
      <p>
        <b>{title}.</b> {more}
      </p>
      <Button size="row" onClick={() => act(api, { do: "dismiss", tab: tab.id })}>
        OK
      </Button>
    </div>
  );
}

function NewTab({ api }: { readonly api: StudioBridge }) {
  const [engine, setEngine] = useState<SearchEngine | undefined>(undefined);
  useEffect(() => {
    let over = false;
    api.prefs?.get().then(
      (prefs) => !over && setEngine(prefs.searchEngine ?? SEARCH_ENGINES[0]),
      () => undefined,
    );
    return () => {
      over = true;
    };
  }, [api]);
  return (
    <section className="own-new" data-testid="own-new">
      <p>Words go to {engine === undefined ? "your search engine" : ENGINE_NAMES[engine]}. An address opens the page.</p>
      <p>These pages are yours: Wright can&apos;t see them. When you quit Studio they close, and sites forget you{api.keptTabs === undefined ? "" : ", except those you stay signed in to"}.</p>
    </section>
  );
}

export function OwnPage({ api, tab }: { readonly api: StudioBridge; readonly tab: OwnTab }) {
  const instead = tab.trouble?.instead === true;
  return (
    <>
      <Trouble api={api} tab={tab} />
      {instead ? null : tab.page ? <PageBox key={tab.id} api={api} tab={tab.id} /> : tab.address === "" && tab.empty !== true ? <NewTab api={api} /> : <p className="browser-quiet own-opening">{tab.address === "" ? "Opening…" : `Opening ${shownAddress(tab.address)}…`}</p>}
      {instead || !tab.page ? null : <HeldPage key={`held-${tab.id}`} api={api} tab={tab} />}
    </>
  );
}

const ICONS = {
  back: <path d="m15 18-6-6 6-6" />,
  forward: <path d="m9 18 6-6-6-6" />,
  reload: <path d="M21 12a9 9 0 1 1-2.6-6.4L21 8M21 3v5h-5" />,
  stop: <path d="M18 6 6 18M6 6l12 12" />,
} as const;

function RowButton({ icon, label, off = false, onPress }: { readonly icon: keyof typeof ICONS; readonly label: string; readonly off?: boolean; readonly onPress: () => void }) {
  return (
    <button type="button" className="own-row-button" aria-label={label} title={label} disabled={off} onClick={onPress}>
      <Glyph className="own-row-glyph">{ICONS[icon]}</Glyph>
    </button>
  );
}

function AddressField({ api, tab, field, eye }: { readonly api: StudioBridge; readonly tab: OwnTab; readonly eye: ReactNode; readonly field: Ref<HTMLInputElement> }) {
  /** What the owner types. Undefined while the field shows where the page is. */
  const [typed, setTyped] = useState<string | undefined>(undefined);
  /** While the owner is in it, the field shows the whole address, as it would be copied. */
  const [inside, setInside] = useState(false);
  const said = useId();
  return (
    <form
      className="own-address"
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        const input = event.currentTarget.querySelector("input");
        const words = (typed ?? tab.address).trim();
        if (words === "") return;
        act(api, { do: "open", tab: tab.id, words });
        setTyped(undefined);
        input?.blur();
      }}
    >
      {eye}
      <span id={said} className="vh">
        Your page. Wright can&apos;t see it.
      </span>
      <input
        ref={field}
        className="own-address-input"
        type="text"
        inputMode="url"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        aria-label="Address or search"
        aria-describedby={said}
        placeholder="Type an address, or words to search for"
        value={typed ?? (inside ? tab.address : shownAddress(tab.address))}
        onFocus={(event) => {
          setInside(true);
          const input = event.currentTarget;
          requestAnimationFrame(() => input.select());
        }}
        onChange={(event) => setTyped(event.currentTarget.value)}
        onBlur={() => {
          setInside(false);
          setTyped(undefined);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing) event.currentTarget.blur();
        }}
      />
    </form>
  );
}

/** The least the address keeps beside the key, in points, and what the key takes of it. */
const ADDRESS_LEAST = 220;
const KEY_TAKES = 40;
/** Whether the row is too full for the key. With some room between yes and no, so that it doesn't go to and fro. */
function useTooFull(field: { readonly current: HTMLInputElement | null }, tab: number): boolean {
  const [full, setFull] = useState(false);
  useLayoutEffect(() => {
    const address = field.current?.form;
    if (address === null || address === undefined || typeof ResizeObserver === "undefined") return undefined;
    const watch = new ResizeObserver(() => {
      const { width } = address.getBoundingClientRect();
      if (width > 0) setFull((was) => width < ADDRESS_LEAST + (was ? KEY_TAKES : 0));
    });
    watch.observe(address);
    return () => watch.disconnect();
  }, [field, tab]);
  return full;
}

export function OwnRow({ api, tab, talk }: { readonly api: StudioBridge; readonly tab: OwnTab; readonly talk?: ReactNode }) {
  const field = useRef<HTMLInputElement>(null);
  const { id } = tab;
  const empty = !tab.page && tab.address === "" && tab.trouble === null && tab.empty !== true;
  // A new tab is there to be typed in.
  useLayoutEffect(() => {
    if (empty) field.current?.focus();
  }, [id, empty]);
  useEffect(
    () =>
      commandRegistry.register("browser-tab", [
        { id: "browser.address", title: "Type an address", group: "Browser", shortcut: "⌘L", run: () => field.current?.focus() },
        { id: "browser.reload", title: "Load the page again", group: "Browser", shortcut: "⌘R", run: () => act(api, { do: "reload", tab: id }) },
        { id: "browser.close-tab", title: "Close the tab", group: "Browser", shortcut: "⌘W", run: () => act(api, { do: "close", tab: id }) },
      ]),
    [api, id],
  );
  // "Load again" stands where "Stop loading" was a moment ago: the second of two presses there was still meant for that.
  // So was a press just as the page got ready by itself.
  const notBefore = useRef(-Infinity);
  const was = useRef({ id, loading: tab.loading });
  useLayoutEffect(() => {
    if (was.current.id === id && was.current.loading && !tab.loading) notBefore.current = Math.max(notBefore.current, performance.now() + 300);
    was.current = { id, loading: tab.loading };
  }, [id, tab.loading]);
  const again = (): void => void (performance.now() >= notBefore.current && act(api, { do: "reload", tab: id }));
  // Studio says something in the page's place, so there is nothing to make narrower or keep.
  const instead = tab.trouble?.instead === true;
  const kept = useKeptTabs(api);
  // On a page of a site also when nothing is kept: that is where the owner says they want to stay signed in.
  // A tab becomes a kept one before the window hears that something is kept.
  const host = hostOf(tab);
  const some = api.keptTabs !== undefined && (anyKept(kept) || host !== "" || tab.kept === true);
  const locked = kept.locked && anyKept(kept);
  const key = useRef<HTMLButtonElement>(null);
  /** The tab in whose row the list of sign-ins is open. */
  const [listIn, setListIn] = useState<number | undefined>(undefined);
  const [signedOut, setSignedOut] = useState("");
  if (listIn !== undefined && (listIn !== id || !some)) setListIn(undefined);
  // Not kept for later: they may be signed in there again by then.
  if (signedOut !== "" && (kept.locked || kept.sites.some(({ name }) => name === signedOut))) setSignedOut("");
  const offers = api.keptTabs !== undefined && tab.offer !== undefined && tab.offer === host && listIn !== id;
  // Never beside another question: a page after a sign-in asks for no password.
  const away = usePutAway(api);
  const { put, back } = away;
  const fillable = loginsFor(tab, kept).length > 0;
  const fills = fillable && !offers && listIn !== id && !away.away(tab);
  const putAway = useCallback((): void => put(tab), [put, tab]);
  // The owner opened the list while it was locked, and unlocked it there. The page in front wants a password, so they came for that.
  const cameLocked = useRef(false);
  useEffect(() => {
    if (listIn !== id) return void (cameLocked.current = false);
    back(id);
    if (locked) cameLocked.current = true;
    else if (cameLocked.current && fillable) setListIn(undefined);
  }, [id, listIn, locked, fillable, back]);
  // The list begins with the same.
  useEffect(() => {
    if (listIn === id && tab.offer !== undefined) act(api, { do: "not-now", tab: id });
  }, [api, id, listIn, tab.offer]);
  const inMenu = useTooFull(field, id) && tab.page && !instead;
  // The key or its list went with the keyboard in it, as after signing out of the last site. Only then does the address get it, and only in the
  // same tab: a page could move the keyboard otherwise, by opening a window.
  const lost = useRef<number | undefined>(undefined);
  const onLost = useCallback((): void => void (lost.current = id), [id]);
  useEffect(() => {
    if (lost.current === id && !some && keyboardIsFree()) field.current?.focus();
    lost.current = undefined;
  });
  const closeList = useCallback((back: boolean): void => {
    setListIn(undefined);
    if (back) (key.current ?? document.querySelector<HTMLElement>(".page-more"))?.focus();
  }, []);
  // A page held still is a picture.
  const { tool } = useHeld(api, id, tab.address);
  const canFind = tab.page && !instead && tool === undefined;
  useEffect(() => (canFind ? commandRegistry.register("browser-find", [{ id: "browser.find", title: "Find in this page", group: "Browser", shortcut: "⌘F", run: () => act(api, { do: "find", tab: id }) }]) : undefined), [api, canFind, id]);
  return (
    <header className="browser-row own-row" data-testid="own-row">
      <h1 className="vh">Browser</h1>
      <RowButton icon="back" label="Back" off={!tab.back} onPress={() => act(api, { do: "back", tab: id })} />
      <RowButton icon="forward" label="Forward" off={!tab.forward} onPress={() => act(api, { do: "forward", tab: id })} />
      {tab.loading ? (
        <RowButton icon="stop" label="Stop loading" onPress={() => {
          notBefore.current = performance.now() + 500;
          act(api, { do: "stop", tab: id });
        }} />
      ) : (
        <RowButton icon="reload" label="Load again" off={!tab.page && tab.address === ""} onPress={again} />
      )}
      <AddressField key={id} api={api} tab={tab} field={field} eye={<EyeButton api={api} tab={tab} />} />
      {some && !inMenu ? <KeyButton ref={key} onLost={onLost} locked={locked} open={listIn === id} onPress={() => setListIn(listIn === id ? undefined : id)} /> : null}
      {some && listIn === id ? <SignInsBox api={api} tab={tab} button={key} onClose={closeList} onSignedOut={setSignedOut} onLost={onLost} /> : null}
      {offers ? <StayOffer key={`offer-${id}-${host}`} api={api} tab={tab} button={key} /> : null}
      {fills ? <FillOffer key={`fill-${id}-${tab.fills}-${tab.fillsOn}`} api={api} tab={tab} button={key} onAway={putAway} /> : null}
      <span className="vh" role="status">
        {fills ? "A password is saved for this page. Fill in is beside the address." : ""}
      </span>
      <span className="vh" role="status">
        {offers ? `${tab.login === undefined ? "Stay signed in to" : "Remember"} ${askedOf(host, tab)}? The question is beside the address.` : ""}
      </span>
      <span className="vh" role="status">
        {signedOut === "" ? "" : `Signed out of ${signedOut}`}
      </span>
      <span className="vh" role="status">
        {tab.loading ? "Loading" : tab.page ? `${tabName(tab)} is open` : ""}
      </span>
      {instead ? null : <WidthChip api={api} tab={tab} />}
      <HoldButtons key={`hold-${id}`} api={api} tab={tab} />
      <AskWright key={`ask-${id}`} api={api} tab={tab} />
      {instead ? null : <PageMenu key={`more-${id}`} api={api} tab={tab} onFind={canFind ? () => act(api, { do: "find", tab: id }) : undefined} signIns={some && inMenu ? { locked, open: () => setListIn(id) } : undefined} />}
      {talk}
    </header>
  );
}
