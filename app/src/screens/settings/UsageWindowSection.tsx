// D322: Settings, This Mac: how many days count as recent use of a crew member or a playbook (hk-1). It only changes the
// "In use", "Idle" and "Stale" words. It saves when the field is left or Enter is pressed, as `../health/StuckSection`.
import { useLayoutEffect, useRef, useState } from "react";
import type { StudioBridge, UsageWindowResponse } from "../../api/contract";
import { FailureLine } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { TextField } from "../../components/Input/Input";
import { liveStoreFor } from "../../store/react";
import { send, usePolledRead } from "../loomwright/cockpit-api";
import { replyFailed } from "../schedules/model";
import "../power/power.css";

/** The kernel's own bound (`MAX_USAGE_WINDOW_DAYS`, `kernel/src/console/usage-state.ts`). */
export const USAGE_DAYS_MAX = 3650;
/** Only this field and the `studio` command change it, so it is read seldom. */
const POLL_MS = 60_000;

export function UsageWindowSection({ api, offline, active }: { readonly api: StudioBridge; readonly offline: boolean; readonly active: boolean }) {
  const { read, reload } = usePolledRead(active ? "usage-window" : "", () => send<UsageWindowResponse>(api, { method: "GET", path: "/usage-window" }), () => false, POLL_MS, POLL_MS);
  const [typed, setTyped] = useState<string | null>(null);
  const [saved, setSaved] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  // Locking the field while it saves also blurs it, and that blur would save again (as in `StuckSection`).
  const sending = useRef(false);
  useLayoutEffect(() => {
    if (!busy) sending.current = false;
  });
  const window = read.lastOk?.window;
  const now = saved ?? window?.days;
  if (now === undefined) return null;
  const shown = typed ?? String(now);
  const days = /^\d{1,4}$/.test(shown.trim()) ? Number(shown) : Number.NaN;
  const valid = days >= 1 && days <= USAGE_DAYS_MAX;
  const save = async (): Promise<void> => {
    if (!valid || sending.current) return;
    if (days === now) {
      setTyped(null);
      return;
    }
    sending.current = true;
    setBusy(true);
    setProblem(null);
    try {
      const reply = await send<UsageWindowResponse>(api, { method: "PUT", path: "/usage-window", body: { days } });
      if (reply.kind === "ok") {
        setSaved(reply.body.window.days);
        setTyped(null);
        reload();
        for (const list of ["agents", "playbooks"] as const) void liveStoreFor(api).refetch(list);
      } else setProblem(replyFailed(reply, { action: "Change the days that count as recent", request: "PUT /usage-window", undone: "nothing was changed", check: "Look at the days here before you change them again." }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="settings-blk" aria-labelledby="settings-h-usage" data-testid="settings-usage-window">
      <div className="settings-sech">
        <h2 className="settings-label" id="settings-h-usage">
          Team and playbooks
        </h2>
      </div>
      <ul className="settings-box" aria-label="Team and playbooks">
        <li className="power-alerts">
          <span className="settings-ttext">
            <b>Recent use means the last</b>
            <span className="settings-cap">
              {`Decides who reads as In use, Idle or Stale. It changes only what is shown.${saved === null && window?.set_by === "default" ? " Studio's proposal until you change it." : ""}`}
            </span>
            {problem === null ? null : (
              <FailureLine report={problem.report}>
                <span className="settings-cap" data-tone="danger" role="alert">
                  {problem.text}
                </span>
              </FailureLine>
            )}
          </span>
          <form
            className="power-alerts-controls"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <span className="power-alerts-low">
              <TextField label="Recent use means the last, days" labelHidden inputMode="numeric" value={shown} error={valid ? undefined : `1 to ${USAGE_DAYS_MAX}`} disabled={busy || offline} onChange={(e) => setTyped(e.target.value)} onBlur={() => (typed === null ? undefined : void save())} data-testid="settings-usage-days" />
              <span aria-hidden="true">{shown.trim() === "1" ? "day" : "days"}</span>
            </span>
          </form>
        </li>
      </ul>
    </section>
  );
}
