// Settings → Kernel, "What Wright may do" (D217, D219): one switch per access the owner can give Wright beyond its tool
// list: seeing live work, and opening screens. Wright asks for each once on a card; this is where the owner takes it back,
// or gives it after a "Not now". Data: `GET /wright/access`, read on mount and when the kernel answers again. The switch is
// `PUT /wright/access`, which answers the new state, so what is shown is always the kernel's own.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiRequest, ApiResult, StudioBridge, WrightAccessBody, WrightAccessResponse, WrightAccessState } from "../../api/contract";
import { FailureLine } from "../../components/Failure/Failure";
import { ReadFailure, type Unread } from "../../components/Failure/ReadFailure";
import type { Failure } from "../../components/Failure/failure-model";
import { failed } from "../../components/Failure/failure-log";
import { type Reply, replyOf } from "../schedules/model";
import { isRecord } from "./model";
import { Skeleton, Switch } from "./parts";

export const WRIGHT_ACCESS_TEST_IDS = { section: "settings-wright-access", loading: "settings-wright-access-loading", toggle: "settings-wright-access-live-work", note: "settings-wright-access-note", toggleScreens: "settings-wright-access-open-screens", noteScreens: "settings-wright-access-screens-note", error: "settings-wright-access-error" } as const;
const IDS = WRIGHT_ACCESS_TEST_IDS;

type Access = WrightAccessBody["access"];

/** Each access as a row, in the order they are shown. */
const ROWS: readonly { readonly access: Access; readonly name: string; readonly help: string; readonly toggle: string; readonly note: string }[] = [
  {
    access: "live_work",
    name: "Live work",
    help: "What is running in your projects now: the runs, their lanes, the cards waiting on you and the pull requests Studio follows. Wright can only read them.",
    toggle: IDS.toggle,
    note: IDS.note,
  },
  {
    access: "open_screens",
    name: "Open screens",
    help: "Wright can open a screen in this window when you ask to see something. It can't press anything there.",
    toggle: IDS.toggleScreens,
    note: IDS.noteScreens,
  },
];

type States = Readonly<Partial<Record<Access, WrightAccessState>>>;

/** Each access the kernel answered with, or `undefined` when the answer carries none this window knows. */
export function accessesOf(body: unknown): States | undefined {
  const list: unknown = isRecord(body) ? body.access : undefined;
  if (!Array.isArray(list)) return undefined;
  const found: Partial<Record<Access, WrightAccessState>> = {};
  for (const row of ROWS) {
    const state = (list as unknown[]).find((a) => isRecord(a) && a.access === row.access && typeof a.given === "boolean");
    if (state !== undefined) found[row.access] = state as WrightAccessState;
  }
  return Object.keys(found).length === 0 ? undefined : found;
}

/** What the row says beside the switch, or nothing. */
export function accessNote(state: WrightAccessState): string | undefined {
  if (state.given) return undefined;
  if (typeof state.waiting_approval === "number") return "Wright has asked for this: the card is in Approvals.";
  if (state.refused) return "Wright won't ask for this again. Turn it on here if you change your mind.";
  return "Wright will ask you once, the first time it needs this.";
}

export function WrightAccessSection({ api, offline }: { readonly api: StudioBridge; readonly offline: boolean }) {
  const [state, setState] = useState<States | undefined>(undefined);
  const [problem, setProblem] = useState<Unread | undefined>(undefined);
  /** A switch that didn't go through, or that nobody can tell about. */
  const [unchanged, setUnchanged] = useState<Failure | undefined>(undefined);
  const [busy, setBusy] = useState<Access | undefined>(undefined);
  const mounted = useRef(true);
  const send = useCallback(
    async (label: string, request: ApiRequest): Promise<void> => {
      let result: ApiResult<WrightAccessResponse> | undefined;
      try {
        result = await api.request<WrightAccessResponse>(request);
      } catch {
        // `undefined`: it never left the app.
      }
      const reply: Reply<WrightAccessResponse> = replyOf(result);
      if (!mounted.current) return;
      const next = reply.kind === "ok" ? accessesOf(reply.body) : undefined;
      if (next !== undefined) setState(next);
      if (request.method === "PUT") {
        setUnchanged(next !== undefined ? undefined : failed(result, { action: "Change what Wright may do", request: label, undone: "nothing was changed", check: "Leave this page and come back to see the switch as it is." }));
        if (next !== undefined) setProblem(undefined);
        return;
      }
      setProblem(next !== undefined ? undefined : reply);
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
  const toggle = async (access: Access, given: boolean): Promise<void> => {
    setBusy(access);
    await send("PUT /wright/access", { method: "PUT", path: "/wright/access", body: { access, given } });
    if (mounted.current) setBusy(undefined);
  };
  return (
    <section className="settings-blk" aria-labelledby="settings-h-wright-access" data-testid={IDS.section}>
      <div className="settings-sech">
        <h2 className="settings-label" id="settings-h-wright-access">
          What Wright may do
        </h2>
        <span className="settings-cap">Yours to give and take back</span>
      </div>
      {state !== undefined ? (
        <ul className="settings-box" aria-label="What Wright may do">
          {ROWS.map((row) => {
            const now = state[row.access];
            if (now === undefined) return null;
            const note = accessNote(now);
            return (
              <li key={row.access}>
                <span className="settings-ttext">
                  <b>{row.name}</b>
                  <span className="settings-cap">{row.help}</span>
                  {note === undefined ? null : (
                    <span className="settings-cap" data-testid={row.note}>
                      {note}
                    </span>
                  )}
                </span>
                <Switch
                  checked={now.given}
                  label={`${row.name} is ${now.given ? "on" : "off"}`}
                  busy={busy === row.access}
                  disabled={offline || busy !== undefined}
                  testId={row.toggle}
                  onToggle={() => void toggle(row.access, !now.given)}
                />
              </li>
            );
          })}
        </ul>
      ) : problem === undefined && !offline ? (
        <Skeleton testId={IDS.loading} what="what Wright may do" rows={ROWS.length} />
      ) : null}
      {problem === undefined ? null : (
        <ReadFailure latest={problem} step={{ action: "Read what Wright may do", request: "GET /wright/access" }}>
          {(why) => (
            <p className="settings-cap" data-tone="danger" role={state === undefined ? undefined : "alert"} data-testid={IDS.error}>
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
    </section>
  );
}
