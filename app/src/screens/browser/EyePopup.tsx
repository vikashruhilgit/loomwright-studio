// The eye in the address field, and what it opens: whose page this is, "I'm signed in", and the sites the owner stays signed in to
// (D283). Where that is off, the eye is only a sign.
//
// Nothing here is a page's: a site's name is the host of its address, never its title.
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { KeptSite, KeptTabsAction, KeptTabsWhy, OwnTab, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { Glyph } from "../../components/Glyph";
import { menubarActions } from "../menubar/MenubarHost";
import { CANT_OPEN, LOCK, actKept, lookAgain, useKeptTabs } from "./kept-tabs";
import { siteOf } from "./own-tabs";
import { stopTask, useBrowserNow } from "./task";

const HIDDEN = <path d="m2 2 20 20M6.7 6.7C4 8.4 2 12 2 12s3.5 7 10 7c2 0 3.8-.7 5.3-1.7M10 5.2c.6-.1 1.3-.2 2-.2 6.5 0 10 7 10 7s-.7 1.5-2.2 3.1M14.1 14.1a3 3 0 0 1-4.2-4.2" />;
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
        aria-label={tab.kept === true ? "Your page, and you stay signed in" : "Your page"}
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

/** Why the sign-in wasn't kept, where that has no picture of its own. */
const NOT_KEPT: Partial<Readonly<Record<KeptTabsWhy, string>>> = {
  locked: "Your other sign-ins stayed locked, so this one isn't kept.",
  moved: "The page went to another site, so nothing was kept.",
  already: "You already stay signed in to this site. Open it from the list below.",
};

interface PopupProps {
  readonly api: StudioBridge;
  readonly tab: OwnTab;
  readonly eye: { readonly current: HTMLButtonElement | null };
  /** `back`: the eye gets the keyboard. */
  readonly onClose: (back: boolean) => void;
}

function EyePopup({ api, tab: now, eye, onClose }: PopupProps) {
  const box = useRef<HTMLDivElement>(null);
  const state = useKeptTabs(api);
  const { running } = useBrowserNow(api);
  const [busy, setBusy] = useState<KeptTabsAction["do"]>();
  const [view, setView] = useState<"start" | "all" | "not-lasting">("start");
  const [failed, setFailed] = useState<string>();
  /** What else there is to say after it worked. */
  const [more, setMore] = useState<readonly string[]>([]);
  // While Studio works on it, the pop-up shows what the owner pressed on: tab and list change halfway.
  const before = useRef({ tab: now, kept: state });
  if (busy === undefined) before.current = { tab: now, kept: state };
  const { tab, kept } = before.current;
  const host = tab.page && tab.trouble?.instead !== true && /^https?:/.test(tab.address) ? siteOf(tab.address) : "";

  useEffect(() => void lookAgain(api), [api, now.address]);
  useEffect(() => box.current?.focus(), [view]);
  useEffect(() => {
    const away = (event: Event): void => {
      if (event.target instanceof Node && !box.current?.contains(event.target) && !eye.current?.contains(event.target)) onClose(false);
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [eye, onClose]);

  /** Answers why it didn't work, or undefined. `stay`: what is said about it here. */
  async function press(action: KeptTabsAction, stay: (why: KeptTabsWhy) => string | undefined): Promise<KeptTabsWhy | undefined> {
    if (busy !== undefined) return undefined;
    setBusy(action.do);
    setFailed(undefined);
    setMore([]);
    const answer = await actKept(api, action);
    setBusy(undefined);
    if (answer.ok) {
      setMore([
        ...(answer.left === true ? ["Another of your tabs may still be signed in there without the lock. Signing out of everything ends that too."] : []),
        ...(answer.also === undefined ? [] : [`You had signed in to ${answer.also.join(", ")} through this site. If it asks again, it gets the sign-in from this tab.`]),
      ]);
      return undefined;
    }
    setFailed(stay(answer.why));
    return answer.why;
  }
  const signOutOfEverything = async (): Promise<void> => {
    if (running !== undefined) void stopTask(api, running.id);
    const why = await press({ do: "sign-out-of-everything" }, () => undefined);
    // Its tab is gone by now, and this pop-up with it.
    if (why !== undefined) menubarActions.toast({ status: { state: "failed", label: "not all done" }, title: "Studio couldn't sign you out of everything.", body: "Your tabs are closed, but some of it may be left. Try again." });
    onClose(false);
  };

  return (
    <div
      ref={box}
      className="eye-popup"
      role="dialog"
      aria-label={view === "all" ? "Sign out of everything" : "Your page"}
      aria-busy={busy !== undefined}
      tabIndex={-1}
      data-testid="eye-popup"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose(true);
      }}
    >
      {view === "all" ? (
        <div className="eye-part">
          <h2>Sign out of everything?</h2>
          <p>All your tabs close, and what Wright is reading stops. Every site forgets you. Files you saved stay.</p>
          <div className="eye-acts">
            <Button size="row" variant="danger" loading={busy !== undefined} onClick={() => void signOutOfEverything()}>
              Sign out of everything
            </Button>
            <Button size="row" disabled={busy !== undefined} onClick={() => setView("start")}>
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
            {view === "not-lasting" ? (
              <>
                <h2>This sign-in can&apos;t be kept</h2>
                <p>{host} ends it when its page closes. Sign in again next time.</p>
                <div className="eye-acts">
                  <Button size="row" onClick={() => onClose(true)}>
                    OK
                  </Button>
                </div>
              </>
            ) : tab.kept === true ? (
              <KeptTab site={kept.sites.find((site) => site.tabs.includes(tab.id))} busy={busy} press={press} />
            ) : host === "" ? null : kept.ready ? (
              <Ordinary
                host={host}
                asks={kept.locked && kept.saved}
                busy={busy}
                onKeep={async () => {
                  const why = await press({ do: "keep", tab: tab.id, host }, (no) => (no === "not-lasting" ? undefined : (NOT_KEPT[no] ?? "That didn't work. You are still signed in here, but nothing was kept.")));
                  if (why === "not-lasting") setView("not-lasting");
                }}
              />
            ) : (
              <>
                <h2>Keeping a sign-in needs Touch ID</h2>
                <p>Set it up in System Settings. Until then sites forget you when you quit Studio.</p>
              </>
            )}
            {more.map((said) => (
              <p key={said} className="eye-quiet">
                {said}
              </p>
            ))}
            {failed === undefined ? null : (
              <p className="eye-failed" role="alert">
                {failed}
              </p>
            )}
          </div>
          {view === "not-lasting" || (kept.locked ? !kept.saved : kept.sites.length === 0) || unsaved(kept.sites, tab) !== undefined ? null : (
            <div className="eye-part">
              <h3>{kept.locked ? "Kept sign-ins" : "You stay signed in to"}</h3>
              {kept.locked ? (
                <div className="eye-site">
                  <span className="eye-site-name">Locked</span>
                  <Button size="row" loading={busy === "unlock"} onClick={() => void press({ do: "unlock" }, (why) => (why === "cancelled" ? undefined : why === "refused" ? CANT_OPEN.refused : CANT_OPEN.failed))}>
                    Unlock
                  </Button>
                </div>
              ) : (
                <ul className="eye-sites">
                  {kept.sites.map((site) => (
                    <li key={site.name} className="eye-site">
                      <span className="eye-site-name" title={site.name}>
                        {site.name}
                      </span>
                      <span className="eye-quiet">{site.tabs.includes(tab.id) ? "open now" : sinceWhen(site.since, new Date())}</span>
                      {site.tabs.includes(tab.id) ? null : (
                        <Button size="row" aria-label={`Open ${site.name}`} onClick={() => void press({ do: "open", name: site.name }, (why) => (why === "no-room" ? "Studio keeps up to 30 tabs open. Close one first." : undefined))}>
                          Open
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <button
                type="button"
                className="eye-all"
                disabled={busy !== undefined}
                onClick={() => {
                  setFailed(undefined);
                  setView("all");
                }}
              >
                Sign out of everything…
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

const unsaved = (sites: readonly KeptSite[], tab: OwnTab): KeptSite | undefined => sites.find((site) => !site.saved && site.tabs.includes(tab.id));

function Ordinary({ host, asks, busy, onKeep }: { readonly host: string; readonly asks: boolean; readonly busy: string | undefined; readonly onKeep: () => void }): ReactNode {
  /** The name the owner has had time to read. */
  const [read, setRead] = useState(host);
  useEffect(() => {
    if (read === host) return undefined;
    const timer = setTimeout(() => setRead(host), NEW_NAME_MS);
    return () => clearTimeout(timer);
  }, [host, read]);
  return (
    <>
      <h2>Signed in on this page?</h2>
      <p>
        Studio can keep you signed in to <b>{host}</b>, locked with your finger. The page loads once more, so send what you typed first.
      </p>
      <div className="eye-acts">
        <Button size="row" variant="primary" loading={busy === "keep"} disabled={read !== host} onClick={onKeep}>
          I&apos;m signed in
        </Button>
      </div>
      {asks ? <p className="eye-quiet">Asks for your finger first, because your other sign-ins are locked.</p> : null}
    </>
  );
}

function KeptTab({ site, busy, press }: { readonly site: KeptSite | undefined; readonly busy: string | undefined; readonly press: (action: KeptTabsAction, stay: (why: KeptTabsWhy) => string | undefined) => Promise<unknown> }): ReactNode {
  // A kept tab can go on to a site that isn't one of them. Then there is nothing to say about that site.
  if (site === undefined) return null;
  const { name } = site;
  if (!site.saved)
    return (
      <>
        <h2>You&apos;re signed in, but it isn&apos;t saved</h2>
        <p>If the tab locks now, you have to sign in to {name} again.</p>
        <div className="eye-acts">
          <Button size="row" variant="primary" loading={busy === "save"} onClick={() => void press({ do: "save", name }, () => "It still couldn't be saved.")}>
            Save again
          </Button>
        </div>
      </>
    );
  return (
    <>
      <h2>You stay signed in to {name}</h2>
      <p>Its tabs lock five minutes after you last used one, and with the screen.</p>
      <div className="eye-acts">
        <Button size="row" disabled={busy !== undefined} onClick={() => void press({ do: "lock" }, () => undefined)}>
          Lock now
        </Button>
        <Button size="row" variant="danger" loading={busy === "sign-out"} onClick={() => void press({ do: "sign-out", name }, () => "You are still signed in: the saved sign-ins couldn't be changed. Try again.")}>
          Sign out
        </Button>
      </div>
    </>
  );
}
