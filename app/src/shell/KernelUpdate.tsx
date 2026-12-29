// The kernel's update on Windows (docs/architecture/windows-updates.md): the shell's band and the row in Settings, with
// the same words. The keeper does the update; this asks how it goes and passes on the owner's presses. On the Mac the
// bridge has no `kernelUpdate`, and neither is drawn.
import { useCallback, useEffect, useRef, useState } from "react";
import type { KernelUpdate, KernelUpdateStop, StudioBridge } from "../api/contract";
import { Button } from "../components/Button/Button";
import "../components/Toast/Toast.css";

const ASK_EVERY_MS = 10_000;
const ASK_WHILE_BUSY_MS = 1_000;
const isBusy = ({ state }: KernelUpdate): boolean => state === "copying" || state === "waiting" || state === "changing";

export interface KernelUpdateView {
  readonly now: KernelUpdate;
  /** It was changed while this window looked. */
  readonly done: boolean;
  readonly start: () => void;
  readonly stop: () => void;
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
  const ask = useCallback((what: "get" | "start" | "stop"): void => void bridge?.[what]().then(take, () => undefined), [bridge, take]);
  const busy = isBusy(now);
  useEffect(() => {
    if (bridge === undefined) return;
    ask("get");
    const timer = setInterval(() => ask("get"), busy ? ASK_WHILE_BUSY_MS : ASK_EVERY_MS);
    return () => clearInterval(timer);
  }, [bridge, ask, busy]);
  return { now, done, start: () => ask("start"), stop: () => ask("stop") };
}

const FAILED: Readonly<Record<KernelUpdateStop, string>> = {
  damaged: "The new kernel's file is damaged, so nothing was changed. Install Studio again, then update.",
  no_claude: "This Studio came without the Claude tool, which the kernel in use has. Nothing was changed. Install your own build of Studio.",
  copy: "The new kernel couldn't be copied, so nothing was changed.",
  no_start: "The new kernel didn't start, so the old one is back.",
  interrupted: "The update was cut off, so the old kernel is back.",
};
const MISFIT = "The kernel and this Studio don't fit together, so the kernel can't run.";

/** One sentence or two for each state, and what its button does. `null`: nothing to say. */
export function updateWords(now: KernelUpdate): { readonly text: string; readonly button?: { readonly label: string; readonly does: "start" | "stop" } } | null {
  switch (now.state) {
    case "none":
      return null;
    case "offered": {
      const said = now.failed === undefined ? undefined : FAILED[now.failed];
      const misfit = now.fits ? undefined : MISFIT;
      const text = said === undefined && misfit === undefined ? "This Studio came with a different kernel from the one in use." : [said, misfit].filter(Boolean).join(" ");
      return { text, button: { label: said === undefined ? "Update the kernel" : "Try again", does: "start" } };
    }
    case "copying":
      return { text: `Copying the new kernel: ${now.percent}%. Work goes on meanwhile.`, button: { label: "Stop", does: "stop" } };
    case "waiting": {
      const what = now.running === null ? "the running work" : now.running === 1 ? "1 session" : `${now.running} sessions`;
      return { text: `The new kernel is ready. Waiting for ${what} to finish. New sessions start after the update.`, button: { label: "Stop waiting", does: "stop" } };
    }
    case "changing":
      return { text: "Changing the kernel. This can take a few minutes." };
    case "misfit":
      return { text: `${MISFIT} Install the newest Studio.` };
    case "stuck":
      return { text: "The old kernel couldn't be put back, so no kernel runs. Your projects are not touched.", button: { label: "Try again", does: "start" } };
  }
}

/** Whether this says why there is no kernel now, so the red "couldn't reach" band would only say it worse. */
const saysWhy = (now: KernelUpdate): boolean => now.state === "changing" || now.state === "misfit" || now.state === "stuck" || (now.state === "offered" && !now.fits);

/** The band above every screen. `otherwise` is the kernel's own band, drawn when this one doesn't say why there is no kernel. */
export function KernelUpdateBand({ api, otherwise }: { readonly api: StudioBridge; readonly otherwise: React.ReactNode }) {
  const view = useKernelUpdate(api);
  const [closed, setClosed] = useState("");
  const { now } = view;
  const words = view.done ? { text: "The new kernel runs." } : updateWords(now);
  // Closed is closed for what it said, not for what comes next.
  const canClose = view.done || (now.state === "offered" && now.fits);
  const hidden = words === null || (canClose && closed === words.text);
  const danger = !view.done && saysWhy(now) && now.state !== "changing";
  return (
    <>
      {hidden ? null : (
        <div className={`band ${danger ? "band-danger" : "nav-notice"} kernel-update`} role="status" data-testid="kernel-update-band">
          <span>{words.text}</span>
          {"button" in words && words.button !== undefined ? (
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

/** The row in Settings, "This PC": there also after "Later". */
export function KernelUpdateRow({ api }: { readonly api: StudioBridge }) {
  const { now, start, stop } = useKernelUpdate(api);
  if (api.kernelUpdate === undefined) return null;
  const words = updateWords(now);
  return (
    <li data-testid="settings-kernel-update">
      <span className="settings-ttext">
        <b>Kernel update</b>
        <span className="settings-cap">{words?.text ?? "There is nothing to update."}</span>
      </span>
      {words?.button === undefined ? null : (
        <Button size="row" variant={words.button.does === "stop" ? "ghost" : "secondary"} onClick={words.button.does === "start" ? start : stop}>
          {words.button.label}
        </Button>
      )}
    </li>
  );
}
