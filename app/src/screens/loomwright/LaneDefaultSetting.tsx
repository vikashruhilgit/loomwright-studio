// D175: the project's lanes-at-once default in Merging and lanes, Loomwright's owner-only automation-profile key `parallel`
// (18.34.0, loomwright#1274). Loomwright reads it itself for each NEW run started without `--parallel`, and only while
// the repo's `wave` key is `off`; Studio passes no value of its own. The value is Loomwright's, read through its cockpit
// report and saved through its cockpit action on the owner's Save (`GET|PUT /loomwright/workspaces/:id/lane-default`;
// the kernel refuses a kernel-started session, and Loomwright refuses the key inside a run or lane), as D172's lists are.
// Studio proposes no count (invariant 1): unset is Loomwright's own one at a time. Under `wave: on` the picker is off
// and says why. A row shows only when the active install declares the key (`undeclared` renders nothing). Every kernel
// string renders as React text only.
import { useState } from "react";
import type { LaneDefaultView, StudioBridge, WaveModeView } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { SelectField } from "../../components/Input/Input";
import { safe } from "../settings/model";
import { readLaneDefault, setLaneDefault, usePolledRead } from "./cockpit-api";
import { Note, OldRead, ROW_READING, ROW_UNREAD, SettingRow, Unread } from "./parts";
import { repoLine } from "./WaveSetting";
import { useOwnerDraft } from "./ProjectSettings";
import { WORDS } from "../../platform/words";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

/** Loomwright's bounds for a set default; 0 is "not set". */
export const LANE_DEFAULT_MIN = 2;
export const LANE_DEFAULT_MAX = 10;
/** The picker's values: not set, then 2 to 10 (1 is single-lane mode, a per-run choice, so never offered). */
export const LANE_DEFAULT_CHOICES: readonly number[] = Object.freeze([0, ...Array.from({ length: LANE_DEFAULT_MAX - LANE_DEFAULT_MIN + 1 }, (_, i) => i + LANE_DEFAULT_MIN)]);

const TITLE = "Lanes at once in a new run";
const PATH = "/loomwright/workspaces/:id/lane-default";

/** When a change counts. */
const WHEN = "It counts from the next run.";

/** What the stored value does now, given how lanes open their PRs. */
export function laneDefaultHelp(n: number, wave: WaveModeView | undefined): string {
  if (wave?.state === "available" && wave.value === "on") return "Off, because lanes share one PR. Choose one PR for each lane to use this.";
  if (n === 0) return "A run works on one item at a time, unless you choose more when you start it.";
  return `A new run works on up to ${n} items side by side. Your limit on lanes for this ${WORDS.computer} still applies.`;
}

/** Where the stored value came from. */
function sourceText(view: Extract<LaneDefaultView, { state: "available" }>): string {
  if (view.value === 0) return view.source === "default" ? "Loomwright's default." : "Not set (cleared for this repo).";
  return "Set for this repo.";
}

const about = (repo: string | null) => (
  <>
    <p>How many items a new run works on side by side when you start it without a number. Each lane is its own checkout and opens its own PR. Whether a lane's PR merges by itself is set by who merges a PR, above.</p>
    <p>Loomwright uses this only while each lane opens its own PR; it keeps the number either way. A run already going is changed on its Lanes tab.</p>
    <p>You can still choose for one run when you start it: type a number, or tick one item at a time.</p>
    <p>Only you set it. Loomwright refuses it from inside a run or lane, and Wright or a Manager can only suggest one.</p>
    {repoLine(repo)}
  </>
);

/** `wave`: the section's own reading of how lanes open their PRs, newer than this read's after the owner changes it. */
export function LaneDefaultSetting({ api, workspace, pollMs, wave: shared }: { readonly api: StudioBridge; readonly workspace: number; readonly pollMs: number; readonly wave?: WaveModeView | undefined }) {
  const polled = usePolledRead(`settings-lane-default:${workspace}`, () => readLaneDefault(api, workspace), (r) => r.parallel.state === "reading" || r.wave.state === "reading", pollMs);
  const { read, reload } = polled;
  const view: LaneDefaultView | undefined = read.lastOk?.parallel;
  const wave: WaveModeView | undefined = shared?.state === "available" ? shared : read.lastOk?.wave;
  const form = useOwnerDraft<number>(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  // An install that doesn't declare the key has nothing for the owner to set: no row at all.
  if (view?.state === "undeclared") return null;
  if (view === undefined || view.state === "reading")
    return <SettingRow title={TITLE} testId="loomwright-settings-lane-default-row" status={<Unread testId="loomwright-settings-lane-default-state" polled={polled} reading={ROW_READING} failed={ROW_UNREAD} route={`GET ${PATH}`} />} about={about(null)} />;
  if (view.state === "absent")
    return (
      <SettingRow
        title={TITLE}
        testId="loomwright-settings-lane-default-absent"
        status={
          <p className="loomwright-setting-now" data-testid="loomwright-settings-lane-default-why">
            {safe(view.why)}{" "}
            <button type="button" className="loomwright-inline-action" onClick={() => void readLaneDefault(api, workspace, true).then(() => reload())} data-testid="loomwright-settings-lane-default-refresh">
              Read it again
            </button>
          </p>
        }
        about={about(null)}
      />
    );
  const waveOn = wave?.state === "available" && wave.value === "on";
  const shown = form.draft ?? view.value;
  const dirty = !form.settling && shown !== view.value;
  const save = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    setSaid(null);
    const reply = await setLaneDefault(api, workspace, { value: shown });
    setBusy(false);
    if (reply.kind !== "ok") setProblem(replyFailed(reply, { action: "Save the default number of lanes", request: "PUT /loomwright/workspaces/:id/lane-default", undone: "nothing was changed", check: "Look at the setting before you change it again." }));
    else if (reply.body.ok !== true) {
      setSaid(reply.body.awaiting_approval ? "Not saved yet: it waits for your approval in Approvals." : "Not saved: Loomwright didn't confirm it.");
    } else {
      setSaid(`Saved. ${WHEN}`);
      form.saved();
    }
    reload();
  };
  return (
    <SettingRow
      title={TITLE}
      testId="loomwright-settings-lane-default"
      data={{ "data-value": String(view.value), "data-source": view.source, "data-wave": waveOn ? "on" : "off" }}
      status={
        <p className="loomwright-setting-now" data-testid="loomwright-settings-lane-default-now">
          <span data-testid="loomwright-settings-lane-default-help">{laneDefaultHelp(shown, wave)}</span>{" "}
          {dirty ? (
            <span role="status" data-testid="loomwright-settings-lane-default-unsaved">
              {`Not saved yet. ${WHEN}`}
            </span>
          ) : (
            <span data-testid="loomwright-settings-lane-default-source">{sourceText(view)}</span>
          )}
        </p>
      }
      control={
        <SelectField
          label={TITLE}
          value={String(shown)}
          disabled={busy || waveOn}
          onChange={(e) => {
            const n = Number(e.target.value);
            if (LANE_DEFAULT_CHOICES.includes(n)) form.edit(n, n === view.value);
            setSaid(null);
          }}
          data-testid="loomwright-settings-lane-default-value"
        >
          {LANE_DEFAULT_CHOICES.map((n) => (
            <option key={n} value={String(n)}>
              {n === 0 ? "One at a time (default)" : `${n} lanes`}
            </option>
          ))}
        </SelectField>
      }
      actionShown={(dirty && !waveOn) || busy}
      action={
        <Button variant="primary" loading={busy} disabled={!dirty || waveOn} onClick={() => void save()} aria-label="Save lanes at once in a new run" data-testid="loomwright-settings-lane-default-save">
          Save
        </Button>
      }
      about={about(view.repo)}
    >
      <OldRead testId="loomwright-settings-lane-default-old" route="GET /loomwright/workspaces/:id/lane-default" polled={polled} />
      {view.advisory === null ? null : <Note testId="loomwright-settings-lane-default-advisory">{`Loomwright: ${safe(view.advisory)}`}</Note>}
      {said === null ? null : (
        <p className="loomwright-note" role="status" data-testid="loomwright-settings-lane-default-saved">
          {said}
        </p>
      )}
      <FailureText failure={problem} className="loomwright-problem" testId="loomwright-settings-lane-default-problem" />
    </SettingRow>
  );
}
