// D99, D203: "PRs from lanes" in Merging and lanes, Loomwright's per-repo automation-profile key `wave`. On (Loomwright's
// default): a parallel run builds one PR for each wave. Off: each lane gets its own PR and no wave PR is built. The
// value is Loomwright's, read through its cockpit report and saved through its cockpit action on the owner's Save
// (`GET|PUT /loomwright/workspaces/:id/wave-mode`; the kernel refuses a kernel-started session). Studio shows no
// default of its own: an unset key shows Loomwright's, said as such. An install that doesn't answer the key (18.22.0
// and older, or a pinned cockpit) shows why and no control. Every kernel string renders as React text only.
import { type ReactNode, useState } from "react";
import type { StudioBridge, WaveModeResponse, WaveModeView } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { SelectField } from "../../components/Input/Input";
import { safe } from "../settings/model";
import { type PolledRead, readWaveMode, setWaveMode, usePolledRead } from "./cockpit-api";
import { Note, OldRead, ROW_READING, ROW_UNREAD, SettingRow, Unread } from "./parts";
import { useOwnerDraft } from "./ProjectSettings";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

const TITLE = "PRs from lanes";
/** When a change counts, said beside an edit and after a save. */
const WHEN = "It counts for runs that start from now.";

/** What each value does to a run with several lanes. */
const EFFECT: Readonly<Record<"on" | "off", string>> = Object.freeze({
  off: "Every lane opens its own PR. More checks and reviews run.",
  on: "The lanes of a wave join into one PR, and you always merge that one.",
});

/** Which repo Loomwright keeps a per-repo value for, said in About. */
export function repoLine(repo: string | null): ReactNode {
  return repo === null ? null : <p data-testid="loomwright-settings-repo">{`Loomwright keeps this for ${safe(repo)}, so every checkout of it reads the same value.`}</p>;
}

const waveAbout = (repo: string | null) => (
  <>
    <p>This is only for a run that works on several items at once. Loomwright reads it when a run creates its first lane, so a run already going keeps its way.</p>
    <p>With one PR for each lane, a lane that falls behind the main branch passes its checks and review again before it can merge. Whether those PRs merge by themselves is set by who merges a PR, above.</p>
    <p>A repo that changes its version number in every PR should use one PR for the wave.</p>
    {repoLine(repo)}
  </>
);

/** Where the stored value comes from, for the status line. Loomwright keeps it per repo, which About says. */
export function sourceWords(source: "profile" | "default"): string {
  return source === "default" ? "Loomwright's default." : "Set for this repo.";
}

/** D203: read once for the section: this row and what merges by itself both need it. */
export const useWaveRead = (api: StudioBridge, workspace: number, pollMs: number): PolledRead<WaveModeResponse> =>
  usePolledRead(`settings-wave:${workspace}`, () => readWaveMode(api, workspace), (r) => r.wave.state === "reading", pollMs);

export function WaveSetting({ api, workspace, polled }: { readonly api: StudioBridge; readonly workspace: number; readonly polled: PolledRead<WaveModeResponse> }) {
  const { read, reload } = polled;
  const wave: WaveModeView | undefined = read.lastOk?.wave;
  const form = useOwnerDraft<"on" | "off">(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  if (wave === undefined || wave.state === "reading")
    return <SettingRow title={TITLE} testId="loomwright-settings-wave-row" status={<Unread testId="loomwright-settings-wave-state" polled={polled} reading={ROW_READING} failed={ROW_UNREAD} route={"GET /loomwright/workspaces/:id/wave-mode"} />} about={waveAbout(null)} />;
  if (wave.state === "absent")
    return (
      <SettingRow
        title={TITLE}
        testId="loomwright-settings-wave-absent"
        status={
          <p className="loomwright-setting-now" data-testid="loomwright-settings-wave-why">
            {safe(wave.why)}{" "}
            <button type="button" className="loomwright-inline-action" onClick={() => void readWaveMode(api, workspace, true).then(() => reload())} data-testid="loomwright-settings-wave-refresh">
              Read it again
            </button>
          </p>
        }
        about={waveAbout(null)}
      />
    );
  const shown = form.draft ?? wave.value;
  const dirty = !form.settling && shown !== wave.value;
  const save = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    setSaid(null);
    const reply = await setWaveMode(api, workspace, { value: shown });
    setBusy(false);
    if (reply.kind !== "ok") setProblem(replyFailed(reply, { action: "Save how waves run", request: "PUT /loomwright/workspaces/:id/wave-mode", undone: "nothing was changed", check: "Look at the setting before you change it again." }));
    else if (reply.body.ok !== true) {
      // 202: the action's mode put it on an Approvals card; nothing is saved until the owner approves it there.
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
      testId="loomwright-settings-wave"
      data={{ "data-value": wave.value, "data-source": wave.source }}
      status={
        <p className="loomwright-setting-now" data-testid="loomwright-settings-wave-now">
          {`${EFFECT[shown]} `}
          {dirty ? (
            <span role="status" data-testid="loomwright-settings-wave-unsaved">
              {`Not saved yet. ${WHEN}`}
            </span>
          ) : (
            sourceWords(wave.source)
          )}
        </p>
      }
      control={
        <SelectField label={TITLE} value={shown} disabled={busy} onChange={(e) => { const next = e.target.value === "off" ? "off" : "on"; form.edit(next, next === wave.value); setSaid(null); }} data-testid="loomwright-settings-wave-value">
          <option value="off">One PR for each lane</option>
          <option value="on">One PR for the whole wave (default)</option>
        </SelectField>
      }
      actionShown={dirty || busy}
      action={
        <Button variant="primary" loading={busy} disabled={!dirty} onClick={() => void save()} aria-label={`Save ${TITLE}`} data-testid="loomwright-settings-wave-save">
          Save
        </Button>
      }
      about={waveAbout(wave.repo)}
    >
      <OldRead testId="loomwright-settings-wave-old" route="GET /loomwright/workspaces/:id/wave-mode" polled={polled} />
      {wave.advisory === null ? null : <Note testId="loomwright-settings-wave-advisory">{`Loomwright: ${safe(wave.advisory)}`}</Note>}
      {said === null ? null : (
        <p className="loomwright-note" role="status" data-testid="loomwright-settings-wave-saved">
          {said}
        </p>
      )}
      <FailureText failure={problem} className="loomwright-problem" testId="loomwright-settings-wave-problem" />
    </SettingRow>
  );
}
