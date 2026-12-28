// D87's lane watchdog ("Stuck lanes"; since D91 its period also covers a stalled run), on the Loomwright overview beside "Runs at once". Like the run limit it is one
// machine setting (`<dataDir>/config/lane-watchdog.json`), not a project's, so it lives with the machine-wide controls
// and not in any project's Settings tab (owner, 2026-12-13, for the run limit). The period and action are the
// owner's (invariant 1): unset shows the default that runs, and "Use the default" removes the file. The write is the
// owner route `PUT /automate/lane-watchdog` (refused to a kernel-started session). Every kernel string renders as
// React text only.
import { useState } from "react";
import type { LaneWatchdogAction, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { SelectField, TextField } from "../../components/Input/Input";
import { readLaneWatchdog, setLaneWatchdog, usePolledRead } from "./cockpit-api";
import { ReadNote, SettingRow } from "./parts";
import { useOwnerDraft, wholeOrEmpty } from "./ProjectSettings";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

/** The watchdog's period bounds (`PUT /automate/lane-watchdog`). */
export const WATCHDOG_MINUTES_MAX = 1440;

/** Each action in the owner's words. */
export const WATCHDOG_ACTION_WORDS: Readonly<Record<LaneWatchdogAction, string>> = Object.freeze({
  wake_or_card: "Wake the run's coordinator; if it can't be woken, or the wake didn't help, ask in Approvals",
  card: "Ask in Approvals only (never wake by itself)",
  off: "Off: do nothing (a stuck lane waits silently)",
});

/** D139: each action as the picker names it; `WATCHDOG_ACTION_WORDS` says it in full, in About. */
export const WATCHDOG_ACTION_SHORT: Readonly<Record<LaneWatchdogAction, string>> = Object.freeze({
  wake_or_card: "Wake, then ask me",
  card: "Ask me only",
  off: "Do nothing",
});

/** D139: the row's status: where the period and action come from (the controls show them). */
export function watchdogStatus(state: "set" | "unset" | "invalid"): string {
  if (state === "set") return "Set by you.";
  if (state === "invalid") return "The setting file can't be read, so the default runs.";
  return "Not set, so the default runs.";
}

const ABOUT = (
  <>
    <p>
      {"When a lane of a parallel run waits for its coordinator (held, stalled, held for load) with no card in Approvals and no wake coming, Studio acts after this many minutes, on this machine, across every project; no project has its own. A held lane's own question goes to Approvals first, where the Manager can answer it."}
    </p>
    <p data-testid="loomwright-lane-watchdog-runs">
      {"The same period covers a whole run that has gone still: not finished, no lane working, nothing starting or running for it, and no card pending. Studio then asks you in Approvals, with the coordinator's last message. Your own Stop is never a stall. Off turns this off too."}
    </p>
    <ul className="loomwright-about-list" data-testid="loomwright-lane-watchdog-actions">
      {(Object.keys(WATCHDOG_ACTION_WORDS) as LaneWatchdogAction[]).map((a) => (
        <li key={a}>
          <strong>{WATCHDOG_ACTION_SHORT[a]}</strong>
          {`: ${WATCHDOG_ACTION_WORDS[a]}.`}
        </li>
      ))}
    </ul>
    <p>{`Minutes: 1 to ${WATCHDOG_MINUTES_MAX}.`}</p>
  </>
);

export function LaneWatchdog({ api, pollMs }: { readonly api: StudioBridge; readonly pollMs: number }) {
  const polled = usePolledRead("machine-lane-watchdog", () => readLaneWatchdog(api), () => false, pollMs);
  const { read, reload } = polled;
  const setting = read.lastOk?.setting;
  const form = useOwnerDraft<{ readonly minutes: string; readonly action: LaneWatchdogAction }>(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  if (setting === undefined) {
    const latest = read.latest;
    return (
      <SettingRow id="lane-watchdog" title="Stuck lanes" testId="loomwright-lane-watchdog" status={<ReadNote testId="loomwright-lane-watchdog-state" latest={latest} reading="Reading the stuck-lane setting…" failed="The stuck-lane setting can't be read" route="GET /automate/lane-watchdog" />} about={ABOUT} />
    );
  }
  const shown = form.draft ?? { minutes: String(setting.effective.after_minutes), action: setting.effective.action };
  const minutes = wholeOrEmpty(shown.minutes, 1, WATCHDOG_MINUTES_MAX);
  const valid = typeof minutes === "number";
  const dirty = !form.settling && (minutes !== setting.effective.after_minutes || shown.action !== setting.effective.action);
  const write = async (value: { readonly after_minutes: number; readonly action: LaneWatchdogAction } | null): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const reply = await setLaneWatchdog(api, value);
    setBusy(false);
    if (reply.kind !== "ok") setProblem(replyFailed(reply, { action: "Save the lane watchdog", request: "PUT /automate/lane-watchdog", undone: "nothing was changed", check: "Look at the setting before you change it again." }));
    else form.saved();
    reload();
  };
  const save = (): void => void (valid ? write({ after_minutes: minutes, action: shown.action }) : undefined);
  return (
    <SettingRow
      id="lane-watchdog"
      title="Stuck lanes"
      testId="loomwright-lane-watchdog"
      state={setting.state}
      status={
        <p className="loomwright-setting-now" data-testid="loomwright-lane-watchdog-now">
          {watchdogStatus(setting.state)}
          {setting.state === "unset" ? null : (
            <>
              {" "}
              <button type="button" className="loomwright-inline-action" disabled={busy} onClick={() => void write(null)} data-testid="loomwright-lane-watchdog-default">
                Use the default
              </button>
            </>
          )}
        </p>
      }
      control={
        <form
          className="loomwright-setting-form loomwright-setting-pair"
          data-testid="loomwright-lane-watchdog-form"
          data-state={setting.state}
          onSubmit={(e) => {
            e.preventDefault();
            if (dirty) save();
          }}
        >
          <span className="loomwright-setting-unit">
            <TextField label="Minutes" inputMode="numeric" value={shown.minutes} error={valid ? undefined : `A whole number from 1 to ${WATCHDOG_MINUTES_MAX}.`} disabled={busy} onChange={(e) => form.edit({ ...shown, minutes: e.target.value })} data-testid="loomwright-lane-watchdog-minutes" />
            <span aria-hidden="true">min</span>
          </span>
          <SelectField label="Then" value={shown.action} disabled={busy} onChange={(e) => form.edit({ ...shown, action: e.target.value as LaneWatchdogAction })} data-testid="loomwright-lane-watchdog-action">
            {(Object.keys(WATCHDOG_ACTION_WORDS) as LaneWatchdogAction[]).map((a) => (
              <option key={a} value={a} title={WATCHDOG_ACTION_WORDS[a]}>
                {WATCHDOG_ACTION_SHORT[a]}
              </option>
            ))}
          </SelectField>
        </form>
      }
      actionShown={(dirty && valid) || busy}
      action={
        <Button variant="primary" loading={busy} disabled={!valid || !dirty} onClick={save} aria-label="Save stuck-lane setting" data-testid="loomwright-lane-watchdog-save">
          Save
        </Button>
      }
      about={ABOUT}
    >
      <FailureText failure={problem} className="loomwright-problem" />
    </SettingRow>
  );
}
