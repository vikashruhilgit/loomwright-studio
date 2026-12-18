// D87's lane watchdog ("Stuck lanes"; since D91 its period also covers a stalled run), on the Loomwright overview beside "Runs at once". Like the run limit it is one
// machine setting (`<dataDir>/config/lane-watchdog.json`), not a project's, so it lives with the machine-wide controls
// and not in any project's Run settings tab (owner, 2026-12-13, for the run limit). The period and action are the
// owner's (invariant 1): unset shows the default that runs, and "Use the default" removes the file. The write is the
// owner route `PUT /automate/lane-watchdog` (refused to a kernel-started session). Every kernel string renders as
// React text only.
import { useState, type ReactNode } from "react";
import type { LaneWatchdogAction, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { SelectField, TextField } from "../../components/Input/Input";
import { safe } from "../settings/model";
import { readLaneWatchdog, replyProblem, setLaneWatchdog, usePolledRead } from "./cockpit-api";
import { About, Note } from "./parts";
import { useOwnerDraft, wholeOrEmpty } from "./ProjectSettings";

/** The section around the control: a machine group, as "Runs at once" is. */
function wrap(now: ReactNode, body?: ReactNode): ReactNode {
  return (
    <section id="lane-watchdog" className="loomwright-setting" aria-label="Stuck lanes" data-testid="loomwright-lane-watchdog">
      <div className="loomwright-setting-text">
        <h3 className="loomwright-setting-title">Stuck lanes</h3>
        {now}
      </div>
      {body}
    </section>
  );
}


/** The watchdog's period bounds (`PUT /automate/lane-watchdog`). */
export const WATCHDOG_MINUTES_MAX = 1440;

/** Each action in the owner's words. */
export const WATCHDOG_ACTION_WORDS: Readonly<Record<LaneWatchdogAction, string>> = Object.freeze({
  wake_or_card: "Wake the run's coordinator; if it can't be woken, or the wake didn't help, ask in Approvals",
  card: "Ask in Approvals only (never wake by itself)",
  off: "Off: do nothing (a stuck lane waits silently)",
});

export function LaneWatchdog({ api, pollMs }: { readonly api: StudioBridge; readonly pollMs: number }) {
  const polled = usePolledRead("machine-lane-watchdog", () => readLaneWatchdog(api), () => false, pollMs);
  const { read, reload } = polled;
  const setting = read.lastOk?.setting;
  const form = useOwnerDraft<{ readonly minutes: string; readonly action: LaneWatchdogAction }>(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (setting === undefined) {
    const latest = read.latest;
    return wrap(<Note testId="loomwright-lane-watchdog-state">{latest === undefined || latest.kind === "ok" ? "Reading the stuck-lane setting…" : `The stuck-lane setting can't be read: ${replyProblem("GET /automate/lane-watchdog", latest)}.`}</Note>);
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
    if (reply.kind === "refused") setProblem(safe(reply.message ?? reply.error));
    else if (reply.kind !== "ok") setProblem(replyProblem("PUT /automate/lane-watchdog", reply));
    else form.saved();
    reload();
  };
  const def = setting.default;
  const now =
    setting.state === "set"
      ? `Set: after ${setting.effective.after_minutes} min. ${WATCHDOG_ACTION_WORDS[setting.effective.action]}.`
      : `${setting.state === "invalid" ? "The setting file can't be read, so the default runs" : "Not set, so the default runs"}: after ${def.after_minutes} min. ${WATCHDOG_ACTION_WORDS[def.action]}.`;
  return wrap(
    <p className="loomwright-setting-now" data-testid="loomwright-lane-watchdog-now">
      {now}
    </p>,
    <div className="loomwright-setting-body" data-testid="loomwright-lane-watchdog-form" data-state={setting.state}>
      <div className="loomwright-setting-fields">
        <TextField label="Minutes" hint={`1 to ${WATCHDOG_MINUTES_MAX}.`} inputMode="numeric" value={shown.minutes} error={valid ? undefined : `A whole number from 1 to ${WATCHDOG_MINUTES_MAX}.`} disabled={busy} onChange={(e) => form.edit({ ...shown, minutes: e.target.value })} data-testid="loomwright-lane-watchdog-minutes" />
        <SelectField label="Then" value={shown.action} disabled={busy} onChange={(e) => form.edit({ ...shown, action: e.target.value as LaneWatchdogAction })} data-testid="loomwright-lane-watchdog-action">
          {(Object.keys(WATCHDOG_ACTION_WORDS) as LaneWatchdogAction[]).map((a) => (
            <option key={a} value={a}>
              {WATCHDOG_ACTION_WORDS[a]}
            </option>
          ))}
        </SelectField>
        <Button size="row" variant="secondary" loading={busy} disabled={!valid || !dirty} onClick={() => void (valid ? write({ after_minutes: minutes, action: shown.action }) : undefined)} aria-label="Save stuck-lane setting" data-testid="loomwright-lane-watchdog-save">
          Save
        </Button>
        {setting.state === "unset" ? null : (
          <Button size="row" variant="ghost" disabled={busy} onClick={() => void write(null)} data-testid="loomwright-lane-watchdog-default">
            Use the default
          </Button>
        )}
      </div>
      {problem === null ? null : (
        <p className="loomwright-problem" role="alert">
          {problem}
        </p>
      )}
      <About>
        <p>
          {"When a lane of a parallel run waits for its coordinator (held, stalled, held for load) with no card in Approvals and no wake coming, Studio acts after this many minutes, on this machine, across every project; no project has its own. A held lane's own question goes to Approvals first, where the Manager can answer it."}
        </p>
        <p data-testid="loomwright-lane-watchdog-runs">
          {"The same period covers a whole run that has gone still: not finished, no lane working, nothing starting or running for it, and no card pending. Studio then asks you in Approvals, with the coordinator's last message. Your own Stop is never a stall. Off turns this off too."}
        </p>
      </About>
    </div>,
  );
}
