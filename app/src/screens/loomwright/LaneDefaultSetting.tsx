// D175: the project's lanes-at-once default in Run settings, Loomwright's owner-only automation-profile key `parallel`
// (18.34.0, loomwright#1274). Loomwright reads it itself for each NEW run started without `--parallel`, and only while
// the repo's `wave` key is `off`; Studio passes no value of its own. The value is Loomwright's, read through its cockpit
// report and saved through its cockpit action on the owner's Save (`GET|PUT /loomwright/workspaces/:id/lane-default`;
// the kernel refuses a kernel-started session, and Loomwright refuses the key inside a run or lane), as D172's lists are.
// Studio proposes no count (invariant 1): unset reads "Not set: one item at a time". Under `wave: on` the picker is off
// and says why. A row shows only when the active install declares the key (`undeclared` renders nothing). Every kernel
// string renders as React text only.
import { useState } from "react";
import type { LaneDefaultView, StudioBridge, WaveModeView } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { SelectField } from "../../components/Input/Input";
import { safe } from "../settings/model";
import { readLaneDefault, replyProblem, setLaneDefault, usePolledRead } from "./cockpit-api";
import { Note, SettingRow } from "./parts";
import { repoLine } from "./WaveSetting";
import { useOwnerDraft } from "./ProjectSettings";

/** Loomwright's bounds for a set default; 0 is "not set". */
export const LANE_DEFAULT_MIN = 2;
export const LANE_DEFAULT_MAX = 10;
/** The picker's values: not set, then 2 to 10 (1 is single-lane mode, a per-run choice, so never offered). */
export const LANE_DEFAULT_CHOICES: readonly number[] = Object.freeze([0, ...Array.from({ length: LANE_DEFAULT_MAX - LANE_DEFAULT_MIN + 1 }, (_, i) => i + LANE_DEFAULT_MIN)]);

const TITLE = "Lanes at once in a new run";
const PATH = "/loomwright/workspaces/:id/lane-default";

/** One value in the owner's words. */
export function laneDefaultWords(n: number): string {
  return n === 0 ? "Not set: one item at a time" : `${n} lanes at once`;
}

/** What the stored value does now, given the wave switch it applies under. */
export function laneDefaultHelp(n: number, wave: WaveModeView | undefined): string {
  if (wave?.state === "available" && wave.value === "on")
    return "Wave PR is on for this project, and Loomwright reads this default only while Wave PR is off, so a new run without Parallel runs one item at a time.";
  if (n === 0) return "A new run started without Parallel runs one item at a time. Set Parallel on a run's Start to run lanes.";
  return `A new run started without Parallel runs up to ${n} items side by side, each lane opening its own PR. Your lanes-at-once limit for all runs still applies.`;
}

/** Where the stored value came from. */
function sourceText(view: Extract<LaneDefaultView, { state: "available" }>): string {
  if (view.value === 0) return view.source === "default" ? "Loomwright's default." : "Not set (cleared for this repo).";
  return "Set for this repo.";
}

const about = (repo: string | null) => (
  <>
    <p>How many items a new /automate run of this project works on side by side when its Start leaves Parallel empty. Each lane is its own checkout and opens its own PR; nothing merges by itself.</p>
    <p>Loomwright reads it only while Wave PR is off. A run already going keeps its own count; change that one on its Lanes tab.</p>
    <p>A Start can still choose per run: type a number in Parallel, or tick one item at a time.</p>
    <p>{"Only you set it, here or with Loomwright's /setup automate. Loomwright refuses it from inside a run or lane, and Wright or a Manager can only suggest one."}</p>
    {repoLine(repo)}
  </>
);

export function LaneDefaultSetting({ api, workspace, pollMs }: { readonly api: StudioBridge; readonly workspace: number; readonly pollMs: number }) {
  const polled = usePolledRead(`settings-lane-default:${workspace}`, () => readLaneDefault(api, workspace), (r) => r.parallel.state === "reading" || r.wave.state === "reading", pollMs);
  const { read, reload } = polled;
  const view: LaneDefaultView | undefined = read.lastOk?.parallel;
  const wave: WaveModeView | undefined = read.lastOk?.wave;
  const form = useOwnerDraft<number>(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  // An install that doesn't declare the key has nothing for the owner to set: no row at all.
  if (view?.state === "undeclared") return null;
  if (view === undefined || view.state === "reading") {
    const latest = read.latest;
    const text = view !== undefined ? "Reading Loomwright's lanes-at-once default…" : latest === undefined || latest.kind === "ok" ? "Reading this setting…" : `This setting can't be read: ${replyProblem(`GET ${PATH}`, latest)}.`;
    return <SettingRow title={TITLE} testId="loomwright-settings-lane-default-row" status={<Note testId="loomwright-settings-lane-default-state">{text}</Note>} about={about(null)} />;
  }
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
    if (reply.kind === "refused") setProblem(safe(reply.message ?? reply.error));
    else if (reply.kind !== "ok") setProblem(replyProblem(`PUT ${PATH}`, reply));
    else if (reply.body.ok !== true) {
      setSaid(reply.body.awaiting_approval ? "Not saved yet: it waits for your approval in Approvals." : "Not saved: Loomwright didn't confirm it.");
    } else {
      setSaid("Saved by Loomwright. The next run started without Parallel reads it; runs already going keep their own count.");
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
              Not saved yet.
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
            if (LANE_DEFAULT_CHOICES.includes(n)) form.edit(n);
            setSaid(null);
          }}
          data-testid="loomwright-settings-lane-default-value"
        >
          {LANE_DEFAULT_CHOICES.map((n) => (
            <option key={n} value={String(n)}>
              {n === 0 ? "Not set" : String(n)}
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
      {waveOn ? (
        <Note testId="loomwright-settings-lane-default-wave">{"Turn Wave PR off above to use this default. While Wave PR is on, Loomwright keeps the value but doesn't read it."}</Note>
      ) : null}
      {view.advisory === null ? null : <Note testId="loomwright-settings-lane-default-advisory">{`Loomwright: ${safe(view.advisory)}`}</Note>}
      {said === null ? null : (
        <p className="loomwright-note" role="status" data-testid="loomwright-settings-lane-default-saved">
          {said}
        </p>
      )}
      {problem === null ? null : (
        <p className="loomwright-problem" role="alert" data-testid="loomwright-settings-lane-default-problem">
          {problem}
        </p>
      )}
    </SettingRow>
  );
}
