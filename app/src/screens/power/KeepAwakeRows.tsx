// D222, part 5: keep awake in Settings, This Mac, Power: the kernel's one saved choice, and what it does on battery.
import type { KeepAwakeBody, PowerView } from "../../api/contract";
import { KEEP_AWAKE_CHOICES, ON_BATTERY_CHOICES, hasNoBattery, keepAwakeCaption } from "./model";
import type { KeepAwakeControl } from "./useKeepAwake";
import { WORDS } from "../../platform/words";
import { FailureLine } from "../../components/Failure/Failure";

interface ChipsProps<V extends string> {
  readonly labelledBy: string;
  readonly options: readonly { readonly value: V; readonly label: string }[];
  readonly value: V;
  readonly control: KeepAwakeControl;
  readonly offline: boolean;
  readonly body: (value: V) => KeepAwakeBody;
}

function Chips<V extends string>({ labelledBy, options, value, control, offline, body }: ChipsProps<V>) {
  return (
    <span className="settings-chips" role="group" aria-labelledby={labelledBy} aria-busy={control.busy ? "true" : undefined}>
      {options.map((o) => (
        <button key={o.value} type="button" className="settings-chip" aria-pressed={!offline && value === o.value} disabled={offline} onClick={() => control.change(body(o.value))}>
          {o.label}
        </button>
      ))}
    </span>
  );
}

export function KeepAwakeRows({ control, view, offline }: { readonly control: KeepAwakeControl; readonly view: PowerView | null; readonly offline: boolean }) {
  const { keep, problem } = control;
  if (keep === undefined) return null;
  const refused = keep.state === "on" && !keep.holding;
  return (
    <>
      <li className="power-row" data-testid="settings-keep-awake">
        <span className="settings-ttext">
          <b id="settings-keep-awake-label">Keep this {WORDS.computer} awake</b>
          <span className="settings-cap" role="status" data-tone={refused && !offline ? "attention" : undefined} data-testid="settings-keep-awake-caption">
            {keepAwakeCaption(offline ? null : keep, view?.power ?? null)}
          </span>
          {problem === null ? null : (
            <FailureLine report={problem.report}>
              <span className="settings-cap" data-tone="danger" role="alert">
                {problem.text}
              </span>
            </FailureLine>
          )}
        </span>
        <Chips labelledBy="settings-keep-awake-label" options={KEEP_AWAKE_CHOICES} value={keep.choice} control={control} offline={offline} body={(choice) => ({ choice })} />
      </li>
      {hasNoBattery(view?.power ?? null) ? null : (
        <li className="power-row" data-testid="settings-on-battery">
          <span className="settings-ttext">
            <b id="settings-on-battery-label">On battery</b>
            <span className="settings-cap">What keep awake does when the charger is out.</span>
          </span>
          <Chips labelledBy="settings-on-battery-label" options={ON_BATTERY_CHOICES} value={keep.on_battery} control={control} offline={offline} body={(on_battery) => ({ on_battery })} />
        </li>
      )}
    </>
  );
}
