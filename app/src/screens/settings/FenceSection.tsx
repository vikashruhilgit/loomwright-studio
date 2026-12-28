// Settings → Kernel, "Saved keys" (D235): the owner's switch for the fence that keeps sessions away from Studio's saved
// keys. Turning it off asks first; turning it on doesn't. Data: `GET /fence`, read on mount and when the kernel answers
// again, and `PUT /fence`, which answers the new state, so what is shown is always the kernel's own.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiRequest, ApiResult, FenceResponse, StudioBridge, StudioPlatform } from "../../api/contract";
import { Dialog } from "../../components/Dialog/Dialog";
import { type Reply, replyOf } from "../schedules/model";
import { isRecord } from "./model";
import { Skeleton, Switch } from "./parts";
import { FailureLine } from "../../components/Failure/Failure";
import { ReadFailure, type Unread } from "../../components/Failure/ReadFailure";
import type { Failure } from "../../components/Failure/failure-model";
import { failed } from "../../components/Failure/failure-log";
import { platform } from "../../platform/platform";

export const FENCE_TEST_IDS = { section: "settings-fence", loading: "settings-fence-loading", toggle: "settings-fence-toggle", help: "settings-fence-help", error: "settings-fence-error" } as const;
const IDS = FENCE_TEST_IDS;

/** On a PC every session runs as another user than the kernel, with or without this switch, which only takes its box away. */
const TEXT: Readonly<Record<StudioPlatform, Readonly<Record<"on" | "off" | "ask", string>>>> = {
  mac: {
    on: "Wright and crew members that run commands can't reach your saved keys. Loomwright runs and other Loomwright commands still can.",
    off: "Sessions that run commands can read your saved keys. Turn this on to stop that.",
    ask: "New sessions that run commands could then read your saved API key, your other tokens and everything Studio stores. Sessions already running keep the protection.",
  },
  windows: {
    on: "Wright and crew members that run commands each work in a closed box. Loomwright runs and other Loomwright commands have none: they can reach other sessions' projects and their shared folders, with a GitHub token and the crew's memory among them. So in one project, a crew member and a run wait for each other.",
    off: "Sessions that run commands can reach each other's projects and shared folders, with a GitHub token and the crew's memory among them. Turn this on to give each a closed box.",
    ask: "New sessions that run commands could then reach other sessions' projects and their shared folders, with a GitHub token and the crew's memory among them. Studio's own folder stays closed to them. Sessions already running keep their box. A conversation from before can't go on until you turn this on again.",
  },
};

export function FenceSection({ api, offline }: { readonly api: StudioBridge; readonly offline: boolean }) {
  const [state, setState] = useState<FenceResponse["sessions"] | undefined>(undefined);
  const [problem, setProblem] = useState<Unread | undefined>(undefined);
  /** A switch that didn't go through, or that nobody can tell about. */
  const [unchanged, setUnchanged] = useState<Failure | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const mounted = useRef(true);
  const send = useCallback(
    async (label: string, request: ApiRequest): Promise<void> => {
      let result: ApiResult<FenceResponse> | undefined;
      try {
        result = await api.request<FenceResponse>(request);
      } catch {
        // `undefined`: it never left the app.
      }
      const reply: Reply<FenceResponse> = replyOf(result);
      if (!mounted.current) return;
      const said: unknown = reply.kind === "ok" && isRecord(reply.body) ? reply.body.sessions : undefined;
      const next = said === "on" || said === "off" ? said : undefined;
      if (next !== undefined) setState(next);
      if (request.method === "PUT") {
        setUnchanged(next !== undefined ? undefined : failed(result, { action: "Change the protection of saved keys", request: label, undone: "nothing was changed", check: "Leave this page and come back to see the switch as it is." }));
        if (next !== undefined) setProblem(undefined);
        return;
      }
      setProblem(next !== undefined ? undefined : reply);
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
                {TEXT[platform()][state]}
              </span>
            </span>
            <Switch checked={state === "on"} label={`Protect saved keys is ${state}`} busy={busy} disabled={offline || busy} testId={IDS.toggle} onToggle={() => (state === "on" ? setAsking(true) : void set("on"))} />
          </li>
        </ul>
      ) : problem === undefined && !offline ? (
        <Skeleton testId={IDS.loading} what="the protection of your saved keys" rows={1} />
      ) : null}
      {problem === undefined ? null : (
        <ReadFailure latest={problem} step={{ action: "Read the protection of saved keys", request: "GET /fence" }}>
          {(why) => (
            <p className="settings-cap" data-tone="danger" data-testid={IDS.error}>
              {`Couldn't read it: ${why}.`}
            </p>
          )}
        </ReadFailure>
      )}
      {unchanged === undefined ? null : (
        <FailureLine report={unchanged.report}>
          <p className="settings-cap" data-tone="danger" role="alert" data-testid={IDS.error}>
            {unchanged.text}
          </p>
        </FailureLine>
      )}
      {asking ? (
        <Dialog
          kind="confirm"
          title="Turn off the protection?"
          description={TEXT[platform()].ask}
          action={{ label: "Turn off", onAction: () => void set("off") }}
          onCancel={() => setAsking(false)}
        />
      ) : null}
    </section>
  );
}
