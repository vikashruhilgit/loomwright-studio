// Settings → Kernel, "Saved keys" (D235): the owner's switch for the fence that keeps sessions away from Studio's saved
// keys. Turning it off asks first; turning it on doesn't. Data: `GET /fence`, read on mount and when the kernel answers
// again, and `PUT /fence`, which answers the new state, so what is shown is always the kernel's own.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiRequest, FenceResponse, StudioBridge } from "../../api/contract";
import { Dialog } from "../../components/Dialog/Dialog";
import { type Reply, failureDetail, replyOf } from "../schedules/model";
import { isRecord } from "./model";
import { Skeleton, Switch } from "./parts";

export const FENCE_TEST_IDS = { section: "settings-fence", loading: "settings-fence-loading", toggle: "settings-fence-toggle", help: "settings-fence-help", error: "settings-fence-error" } as const;
const IDS = FENCE_TEST_IDS;

const HELP = {
  on: "Wright and crew members that run commands can't reach your saved keys. Loomwright runs and other Loomwright commands still can.",
  off: "Sessions that run commands can read your saved keys. Turn this on to stop that.",
} as const;

export function FenceSection({ api, offline }: { readonly api: StudioBridge; readonly offline: boolean }) {
  const [state, setState] = useState<FenceResponse["sessions"] | undefined>(undefined);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const mounted = useRef(true);
  const send = useCallback(
    async (label: string, request: ApiRequest): Promise<void> => {
      let reply: Reply<FenceResponse>;
      try {
        reply = replyOf(await api.request<FenceResponse>(request));
      } catch {
        reply = replyOf<FenceResponse>(undefined);
      }
      if (!mounted.current) return;
      const said: unknown = reply.kind === "ok" && isRecord(reply.body) ? reply.body.sessions : undefined;
      const next = said === "on" || said === "off" ? said : undefined;
      if (next !== undefined) setState(next);
      setProblem(next !== undefined ? undefined : reply.kind === "ok" ? `${label} · invalid_response` : reply.kind === "unreachable" ? "the kernel isn't answering" : failureDetail(label, reply));
    },
    [api],
  );
  useEffect(() => {
    mounted.current = true;
    if (!offline) void send("GET /fence", { method: "GET", path: "/fence" });
    return () => {
      mounted.current = false;
    };
  }, [send, offline]);
  const set = async (sessions: FenceResponse["sessions"]): Promise<void> => {
    setAsking(false);
    setBusy(true);
    await send("PUT /fence", { method: "PUT", path: "/fence", body: { sessions } });
    if (mounted.current) setBusy(false);
  };
  return (
    <section className="settings-blk" aria-labelledby="settings-h-fence" data-testid={IDS.section}>
      <div className="settings-sech">
        <h2 className="settings-label" id="settings-h-fence">
          Saved keys
        </h2>
      </div>
      {state !== undefined ? (
        <ul className="settings-box" aria-label="Saved keys">
          <li>
            <span className="settings-ttext">
              <b>Protect saved keys</b>
              <span className="settings-cap" data-tone={state === "off" ? "attention" : undefined} data-testid={IDS.help}>
                {HELP[state]}
              </span>
            </span>
            <Switch checked={state === "on"} label={`Protect saved keys is ${state}`} busy={busy} disabled={offline || busy} testId={IDS.toggle} onToggle={() => (state === "on" ? setAsking(true) : void set("on"))} />
          </li>
        </ul>
      ) : problem === undefined && !offline ? (
        <Skeleton testId={IDS.loading} what="the protection of your saved keys" rows={1} />
      ) : null}
      {problem === undefined ? null : (
        <p className="settings-cap" data-tone="danger" role={state === undefined ? undefined : "alert"} data-testid={IDS.error}>
          {state === undefined ? `Couldn't read it: ${problem}` : `Not confirmed: ${problem}`}
        </p>
      )}
      {asking ? (
        <Dialog
          kind="confirm"
          title="Turn off the protection?"
          description="New sessions that run commands could then read your saved API key, your other tokens and everything Studio stores. Sessions already running keep the protection."
          action={{ label: "Turn off", onAction: () => void set("off") }}
          onCancel={() => setAsking(false)}
        />
      ) : null}
    </section>
  );
}
