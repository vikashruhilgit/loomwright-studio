// Settings → Kernel, "What Wright may see" (D217): one switch per access the owner can give Wright beyond its tool list.
// Today there is one, live work. Wright asks for it once on a card; this is where the owner takes it back, or gives it
// after a "Not now". Data: `GET /wright/access`, read on mount and when the kernel answers again. The switch is
// `PUT /wright/access`, which answers the new state, so what is shown is always the kernel's own.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiRequest, StudioBridge, WrightAccessResponse, WrightAccessState } from "../../api/contract";
import { type Reply, failureDetail, replyOf } from "../schedules/model";
import { isRecord } from "./model";
import { Skeleton, Switch } from "./parts";

export const WRIGHT_ACCESS_TEST_IDS = { section: "settings-wright-access", loading: "settings-wright-access-loading", toggle: "settings-wright-access-live-work", note: "settings-wright-access-note", error: "settings-wright-access-error" } as const;
const IDS = WRIGHT_ACCESS_TEST_IDS;

const HELP = "What is running in your projects now: the runs, their lanes, the cards waiting on you and the pull requests Studio follows. Wright can only read them.";

/** `live_work` as the kernel answered it, or `undefined` when the answer does not carry it. */
export function liveWorkOf(body: unknown): WrightAccessState | undefined {
  const list: unknown = isRecord(body) ? body.access : undefined;
  const found = Array.isArray(list) ? (list as unknown[]).find((a) => isRecord(a) && a.access === "live_work" && typeof a.given === "boolean") : undefined;
  return found as WrightAccessState | undefined;
}

/** What the row says beside the switch, or nothing. */
export function accessNote(state: WrightAccessState): string | undefined {
  if (state.given) return undefined;
  if (typeof state.waiting_approval === "number") return "Wright has asked for this: the card is in Approvals.";
  if (state.refused) return "Wright won't ask for this again. Turn it on here if you change your mind.";
  return "Wright will ask you once, the first time it needs this.";
}

export function WrightAccessSection({ api, offline }: { readonly api: StudioBridge; readonly offline: boolean }) {
  const [state, setState] = useState<WrightAccessState | undefined>(undefined);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  const send = useCallback(
    async (label: string, request: ApiRequest): Promise<void> => {
      let reply: Reply<WrightAccessResponse>;
      try {
        reply = replyOf(await api.request<WrightAccessResponse>(request));
      } catch {
        reply = replyOf<WrightAccessResponse>(undefined);
      }
      if (!mounted.current) return;
      const next = reply.kind === "ok" ? liveWorkOf(reply.body) : undefined;
      if (next !== undefined) setState(next);
      setProblem(next !== undefined ? undefined : reply.kind === "ok" ? `${label} · invalid_response` : reply.kind === "unreachable" ? "the kernel isn't answering" : failureDetail(label, reply));
    },
    [api],
  );
  useEffect(() => {
    mounted.current = true;
    if (!offline) void send("GET /wright/access", { method: "GET", path: "/wright/access" });
    return () => {
      mounted.current = false;
    };
  }, [send, offline]);
  const toggle = async (given: boolean): Promise<void> => {
    setBusy(true);
    await send("PUT /wright/access", { method: "PUT", path: "/wright/access", body: { access: "live_work", given } });
    if (mounted.current) setBusy(false);
  };
  const note = state === undefined ? undefined : accessNote(state);
  return (
    <section className="settings-blk" aria-labelledby="settings-h-wright-access" data-testid={IDS.section}>
      <div className="settings-sech">
        <h2 className="settings-label" id="settings-h-wright-access">
          What Wright may see
        </h2>
        <span className="settings-cap">Yours to give and take back</span>
      </div>
      {state !== undefined ? (
        <ul className="settings-box" aria-label="What Wright may see">
          <li>
            <span className="settings-ttext">
              <b>Live work</b>
              <span className="settings-cap">{HELP}</span>
              {note === undefined ? null : (
                <span className="settings-cap" data-testid={IDS.note}>
                  {note}
                </span>
              )}
            </span>
            <Switch checked={state.given} label={`Live work is ${state.given ? "on" : "off"}`} busy={busy} disabled={offline || busy} testId={IDS.toggle} onToggle={() => void toggle(!state.given)} />
          </li>
        </ul>
      ) : problem === undefined && !offline ? (
        <Skeleton testId={IDS.loading} what="what Wright may see" rows={1} />
      ) : null}
      {problem === undefined ? null : (
        <p className="settings-cap" data-tone="danger" role={state === undefined ? undefined : "alert"} data-testid={IDS.error}>
          {state === undefined ? `Couldn't read it: ${problem}` : `Nothing was changed: ${problem}`}
        </p>
      )}
    </section>
  );
}
