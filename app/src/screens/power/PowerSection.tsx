// D222, parts 4 and 5: Settings, This Mac, Power: keep awake (`KeepAwakeRows.tsx`), and when Studio alerts the owner to
// the battery. A choice saves at once, the
// percent when the field is left or Enter is pressed. The strip in the app shows whatever is chosen here.
import { useLayoutEffect, useRef, useState } from "react";
import type { PowerAlertChoice, PowerAlertsSetting, StudioBridge } from "../../api/contract";
import { SelectField, TextField } from "../../components/Input/Input";
import { KeepAwakeRows } from "./KeepAwakeRows";
import { ALERT_CHOICES, LOW_PERCENT_MAX, LOW_PERCENT_MIN, alertsCaption, hasNoBattery } from "./model";
import { useKeepAwake } from "./useKeepAwake";
import { setPowerAlerts, usePower } from "./usePower";
import "./power.css";
import { FailureLine } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

export function PowerSection({ api, offline, active }: { readonly api: StudioBridge; readonly offline: boolean; readonly active: boolean }) {
  const polled = usePower(api, active);
  const { read, reload } = polled;
  const keepAwake = useKeepAwake(api, polled);
  const [typed, setTyped] = useState<string | null>(null);
  const [saved, setSaved] = useState<PowerAlertsSetting | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  // Locking the field while a save is sent also blurs it, and that blur would save the same change twice. The blur can
  // land after the reply, so this clears only once the unlocked field is drawn.
  const sending = useRef(false);
  useLayoutEffect(() => {
    if (!busy) sending.current = false;
  });
  const body = read.lastOk;
  const setting = saved ?? body?.alerts;
  if (body === undefined || setting === undefined) return null;
  const view = body.power;
  const shown = typed ?? String(setting.low_percent);
  const low = /^\d{1,3}$/.test(shown.trim()) ? Number(shown) : Number.NaN;
  const valid = low >= LOW_PERCENT_MIN && low <= LOW_PERCENT_MAX;
  const save = async (low_percent: number, alerts: PowerAlertChoice): Promise<void> => {
    if (sending.current) return;
    if (low_percent === setting.low_percent && alerts === setting.alerts) {
      setTyped(null);
      return;
    }
    sending.current = true;
    setBusy(true);
    setProblem(null);
    try {
      const reply = await setPowerAlerts(api, { low_percent, alerts });
      if (reply.kind === "ok") {
        setSaved(reply.body.alerts);
        setTyped(null);
        reload();
      } else setProblem(replyFailed(reply, { action: "Change the battery alerts", request: "PUT /power/alerts", undone: "nothing was changed", check: "Look at the choice here before you change it again." }));
    } finally {
      setBusy(false);
    }
  };
  const off = busy || offline;
  return (
    <section className="settings-blk" aria-labelledby="settings-h-power" data-testid="settings-power">
      <div className="settings-sech">
        <h2 className="settings-label" id="settings-h-power">
          Power
        </h2>
        {keepAwake.keep === undefined ? null : <span className="settings-cap">The same switch as the cup in the bottom bar</span>}
      </div>
      <ul className="settings-box" aria-label="Power">
        <KeepAwakeRows control={keepAwake} view={view} offline={offline} />
        <li className="power-alerts">
          <span className="settings-ttext">
            <b>Battery alerts</b>
            <span className="settings-cap" data-testid="settings-power-caption">
              {alertsCaption(view, setting.alerts)}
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
              if (valid) void save(low, setting.alerts);
            }}
          >
            {hasNoBattery(view?.power ?? null) ? null : (
              <span className="power-alerts-low">
                <span aria-hidden="true">Low at</span>
                <TextField
                  label="Low at, percent"
                  labelHidden
                  inputMode="numeric"
                  value={shown}
                  error={valid ? undefined : `${LOW_PERCENT_MIN} to ${LOW_PERCENT_MAX}`}
                  disabled={off}
                  onChange={(e) => setTyped(e.target.value)}
                  onBlur={() => (valid && typed !== null ? void save(low, setting.alerts) : undefined)}
                  data-testid="settings-power-low"
                />
                <span aria-hidden="true">%</span>
              </span>
            )}
            <SelectField label="Battery alerts" labelHidden value={setting.alerts} disabled={off} onChange={(e) => void save(valid ? low : setting.low_percent, e.target.value as PowerAlertChoice)} data-testid="settings-power-alerts">
              {ALERT_CHOICES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </SelectField>
          </form>
        </li>
      </ul>
    </section>
  );
}
