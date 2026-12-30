// D303: Settings, This Mac: after how many minutes a process looks stuck in System health, as the approved page places
// it. It saves when the field is left or Enter is pressed. An older kernel has no such route: nothing shows.
import { useLayoutEffect, useRef, useState } from "react";
import type { HealthStuckResponse, StudioBridge } from "../../api/contract";
import { FailureLine } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { TextField } from "../../components/Input/Input";
import { send, usePolledRead } from "../loomwright/cockpit-api";
import { replyFailed } from "../schedules/model";
import { STUCK_AFTER_MAX, STUCK_AFTER_MIN } from "./stuck-model";
import "../power/power.css";

/** Only this field changes it, so it is read seldom. */
const POLL_MS = 60_000;

export function StuckSection({ api, offline, active }: { readonly api: StudioBridge; readonly offline: boolean; readonly active: boolean }) {
  const { read } = usePolledRead(active ? "health-stuck" : "", () => send<HealthStuckResponse>(api, { method: "GET", path: "/health/stuck" }), () => false, POLL_MS, POLL_MS);
  const [typed, setTyped] = useState<string | null>(null);
  const [saved, setSaved] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  // Locking the field while it saves also blurs it, and that blur would save again (as in `PowerSection`).
  const sending = useRef(false);
  useLayoutEffect(() => {
    if (!busy) sending.current = false;
  });
  const now = saved ?? read.lastOk?.stuck?.after_min;
  if (now === undefined) return null;
  const shown = typed ?? String(now);
  const minutes = /^\d{1,3}$/.test(shown.trim()) ? Number(shown) : Number.NaN;
  const valid = minutes >= STUCK_AFTER_MIN && minutes <= STUCK_AFTER_MAX;
  const save = async (): Promise<void> => {
    if (!valid || sending.current) return;
    if (minutes === now) {
      setTyped(null);
      return;
    }
    sending.current = true;
    setBusy(true);
    setProblem(null);
    try {
      const reply = await send<HealthStuckResponse>(api, { method: "PUT", path: "/health/stuck", body: { after_min: minutes } });
      if (reply.kind === "ok") {
        setSaved(reply.body.stuck.after_min);
        setTyped(null);
      } else setProblem(replyFailed(reply, { action: "Change the stuck minutes", request: "PUT /health/stuck", undone: "nothing was changed", check: "Look at the minutes here before you change them again." }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="settings-blk" aria-labelledby="settings-h-stuck" data-testid="settings-stuck">
      <div className="settings-sech">
        <h2 className="settings-label" id="settings-h-stuck">
          System health
        </h2>
      </div>
      <ul className="settings-box" aria-label="System health">
        <li className="power-alerts">
          <span className="settings-ttext">
            <b>A process looks stuck after</b>
            <span className="settings-cap">When what started it has ended and it kept half a core busy all that time. Studio only shows it.</span>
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
              <TextField label="A process looks stuck after, minutes" labelHidden inputMode="numeric" value={shown} error={valid ? undefined : `${STUCK_AFTER_MIN} to ${STUCK_AFTER_MAX}`} disabled={busy || offline} onChange={(e) => setTyped(e.target.value)} onBlur={() => (typed === null ? undefined : void save())} data-testid="settings-stuck-minutes" />
              <span aria-hidden="true">minutes</span>
            </span>
          </form>
        </li>
      </ul>
    </section>
  );
}
