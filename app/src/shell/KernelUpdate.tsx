// The kernel's update on Windows (docs/architecture/windows-updates.md) and on a Mac with a Studio from a DMG
// (docs/architecture/mac-dmg.md): the shell's band and the row in Settings, with the same words. They name no kernel, and no newer version: the installer can also have been an older one. The main
// process or the keeper does the update; this asks how it goes and passes on the owner's presses. Elsewhere the bridge has
// no `kernelUpdate`, and neither is drawn.
import { useCallback, useEffect, useRef, useState } from "react";
import type { KernelUpdate, KernelUpdateStop, StudioBridge } from "../api/contract";
import { Button } from "../components/Button/Button";
import "../components/Toast/Toast.css";
import { WORDS } from "../platform/words";

const ASK_EVERY_MS = 10_000;
const ASK_WHILE_BUSY_MS = 1_000;
const isBusy = ({ state }: KernelUpdate): boolean => state === "copying" || state === "waiting" || state === "changing";

export interface KernelUpdateView {
  readonly now: KernelUpdate;
  /** It was changed while this window looked. */
  readonly done: boolean;
  readonly start: () => void;
  readonly stop: () => void;
  readonly keep: () => void;
}

export function useKernelUpdate(api: StudioBridge): KernelUpdateView {
  const bridge = api.kernelUpdate;
  const [now, setNow] = useState<KernelUpdate>({ state: "none" });
  const [done, setDone] = useState(false);
  const last = useRef(now.state);
  const take = useCallback((next: KernelUpdate): void => {
    if (last.current === "changing" && next.state === "none") setDone(true);
    else if (next.state !== "none") setDone(false);
    last.current = next.state;
    setNow(next);
  }, []);
  // A question that fails is asked again: the keeper may be starting.
  const ask = useCallback((what: "get" | "start" | "stop" | "keep"): void => void bridge?.[what]?.().then(take, () => undefined), [bridge, take]);
  const busy = isBusy(now);
  useEffect(() => {
    if (bridge === undefined) return;
    ask("get");
    const timer = setInterval(() => ask("get"), busy ? ASK_WHILE_BUSY_MS : ASK_EVERY_MS);
    return () => clearInterval(timer);
  }, [bridge, ask, busy]);
  return { now, done, start: () => ask("start"), stop: () => ask("stop"), keep: () => ask("keep") };
}

const FAILED: Readonly<Record<KernelUpdateStop, string>> = {
  damaged: "The file that came with Studio is damaged, so nothing was changed. Install Studio again.",
  no_claude: "The Studio you installed has no Claude tool inside, so its sessions couldn't start. Nothing was changed. Install your own build of Studio.",
  copy: "The new part couldn't be copied, so nothing was changed.",
  no_start: "The new part didn't start, so Studio went back to the one from before.",
  interrupted: "It was cut off, so Studio went back to the part from before.",
  no_kernel: "The new part didn't start, and the one from before doesn't run either, so Studio has no background part now. Your data is kept.",
};

export const OWN_ASKS = "Studio's background part is changed for the one in this file, and the one from the code isn't started again by itself. Your data stays. To go back later, install it from the code again.";

/** One sentence or two for each state, and what its button does. `null`: nothing to say. */
export function updateWords(now: KernelUpdate): { readonly text: string; readonly button?: { readonly label: string; readonly does: "start" | "stop" } } | null {
  switch (now.state) {
    case "none":
      return null;
    case "offered": {
      const said = now.failed === undefined ? undefined : FAILED[now.failed];
      const misfit = now.fits ? undefined : "Studio can't run until its install is finished.";
      const text = said === undefined && misfit === undefined ? "Studio's install isn't finished: one part is still from before." : [said, misfit].filter(Boolean).join(" ");
      return { text, button: { label: said === undefined ? "Finish installing" : "Try again", does: "start" } };
    }
    case "own": {
      const said = now.failed === undefined ? undefined : FAILED[now.failed];
      const text = now.kept ? "The background part was put in from the code, and Studio leaves it as it is." : `On this ${WORDS.computer} the background part was put in from the code. Studio leaves it as it is. It can use the one in this file instead.`;
      return { text: said ?? text, button: { label: "Change it…", does: "start" } };
    }
    case "copying":
      return { text: `Getting the new part ready: ${now.percent}%. Work goes on meanwhile.`, button: { label: "Stop", does: "stop" } };
    case "waiting": {
      const what = now.running === null ? "the running work" : now.running === 1 ? "1 session" : `${now.running} sessions`;
      return { text: `The new part is ready. It waits for ${what} to finish${now.holds === false ? ", and then changes over" : "; new sessions start after it"}.`, button: { label: "Stop waiting", does: "stop" } };
    }
    case "changing":
      return { text: "Finishing the install. This can take a few minutes." };
    case "misfit":
      return { text: "Studio can't run: its two parts are from different versions. Install the newest Studio." };
    case "stuck":
      return { text: "The part from before couldn't be put back, so Studio can't run. Your projects are not touched.", button: { label: "Try again", does: "start" } };
  }
}

/** Whether this says why there is no kernel now, so the red "couldn't reach" band would only say it worse. */
const saysWhy = (now: KernelUpdate): boolean => now.state === "changing" || now.state === "misfit" || now.state === "stuck" || (now.state === "offered" && !now.fits) || ((now.state === "offered" || now.state === "own") && now.failed === "no_kernel");

/** The band above every screen. `otherwise` is the kernel's own band, drawn when this one doesn't say why there is no kernel. */
export function KernelUpdateBand({ api, otherwise }: { readonly api: StudioBridge; readonly otherwise: React.ReactNode }) {
  const view = useKernelUpdate(api);
  const [closed, setClosed] = useState("");
  const [asks, setAsks] = useState(false);
  const { now } = view;
  const words = view.done ? { text: "Studio's install is finished." } : updateWords(now);
  // Closed is closed for what it said, not for what comes next.
  const canClose = view.done || (now.state === "offered" && !saysWhy(now));
  const own = now.state === "own" && !view.done;
  const hidden = words === null || (own && now.kept && now.failed === undefined) || (canClose && closed === words.text);
  const danger = !view.done && saysWhy(now) && now.state !== "changing";
  return (
    <>
      {hidden ? null : (
        <div className={`band ${danger ? "band-danger" : "nav-notice"} kernel-update`} role="status" data-testid="kernel-update-band">
          <span>{own && asks ? OWN_ASKS : words.text}</span>
          {own ? <OwnButtons view={view} asks={asks} setAsks={setAsks} className="toast-band-action" /> : null}
          {!own && "button" in words && words.button !== undefined ? (
            <button type="button" className="toast-band-action" onClick={view[words.button.does]}>
              {words.button.label}
            </button>
          ) : null}
          {canClose ? (
            <button type="button" className="toast-band-action" onClick={() => setClosed(words.text)}>
              {view.done ? "Close" : "Later"}
            </button>
          ) : null}
        </div>
      )}
      {saysWhy(now) ? null : otherwise}
    </>
  );
}

/** The change of a kernel from the code is asked twice: it is the owner's own doing that it replaces. */
function OwnButtons({ view, asks, setAsks, className }: { readonly view: KernelUpdateView; readonly asks: boolean; readonly setAsks: (asks: boolean) => void; readonly className?: string }) {
  const kept = view.now.state === "own" && view.now.kept;
  const button = (label: string, press: () => void, quiet = false) =>
    className === undefined ? (
      <Button size="row" variant={quiet ? "ghost" : "secondary"} onClick={press}>
        {label}
      </Button>
    ) : (
      <button type="button" className={className} onClick={press}>
        {label}
      </button>
    );
  const close = (): void => setAsks(false);
  if (asks) return <>{button("Change it", () => (close(), view.start()))}{button("Cancel", close, true)}</>;
  return <>{button("Change it…", () => setAsks(true))}{kept ? null : button("Leave it", view.keep, true)}</>;
}

/** The row in Settings: there also after "Later" and "Leave it". */
export function KernelUpdateRow({ api }: { readonly api: StudioBridge }) {
  const view = useKernelUpdate(api);
  const [asks, setAsks] = useState(false);
  const { now, start, stop } = view;
  if (api.kernelUpdate === undefined) return null;
  const words = updateWords(now);
  return (
    <li data-testid="settings-kernel-update">
      <span className="settings-ttext">
        <b>Studio's install</b>
        <span className="settings-cap">{now.state === "own" && asks ? OWN_ASKS : (words?.text ?? "There is nothing left to finish.")}</span>
      </span>
      {now.state === "own" ? <OwnButtons view={view} asks={asks} setAsks={setAsks} /> : words?.button === undefined ? null : (
        <Button size="row" variant={words.button.does === "stop" ? "ghost" : "secondary"} onClick={words.button.does === "start" ? start : stop}>
          {words.button.label}
        </Button>
      )}
    </li>
  );
}
