// D99: the project's wave PR switch in Run settings, Loomwright's per-repo automation-profile key `wave`. On (Loomwright's
// default): a parallel run builds one wave PR per wave. Off: each lane gets its own PR and no wave PR is built. The
// value is Loomwright's, read through its cockpit report and saved through its cockpit action on the owner's Save
// (`GET|PUT /loomwright/workspaces/:id/wave-mode`; the kernel refuses a kernel-started session). Studio shows no
// default of its own: an unset key shows Loomwright's, said as such. An install that doesn't answer the key (18.22.0
// and older, or a pinned cockpit) shows why and no control. Every kernel string renders as React text only.
import { useState } from "react";
import type { StudioBridge, WaveModeView } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { SelectField } from "../../components/Input/Input";
import { safe } from "../settings/model";
import { readWaveMode, replyProblem, setWaveMode, usePolledRead } from "./cockpit-api";
import { About, Note } from "./parts";
import { useOwnerDraft } from "./ProjectSettings";

/** Each value in the owner's words: what it does to a parallel run. */
export const WAVE_WORDS: Readonly<Record<"on" | "off", string>> = Object.freeze({
  on: "On: the lanes of each wave are integrated into one wave PR",
  off: "Off: each lane gets its own PR; no wave PR; more CI and review runs",
});

export function WaveSetting({ api, workspace, pollMs }: { readonly api: StudioBridge; readonly workspace: number; readonly pollMs: number }) {
  const polled = usePolledRead(`settings-wave:${workspace}`, () => readWaveMode(api, workspace), (r) => r.wave.state === "reading", pollMs);
  const { read, reload } = polled;
  const wave: WaveModeView | undefined = read.lastOk?.wave;
  const form = useOwnerDraft<"on" | "off">(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  if (wave === undefined) {
    const latest = read.latest;
    return <Note testId="loomwright-settings-wave-state">{latest === undefined || latest.kind === "ok" ? "Reading the wave PR setting…" : `The wave PR setting can't be read: ${replyProblem("GET /loomwright/workspaces/:id/wave-mode", latest)}.`}</Note>;
  }
  if (wave.state === "reading") return <Note testId="loomwright-settings-wave-state">Reading Loomwright's wave PR setting…</Note>;
  if (wave.state === "absent")
    return (
      <div data-testid="loomwright-settings-wave-absent">
        <Note testId="loomwright-settings-wave-why">{safe(wave.why)}</Note>
        <Button size="row" variant="ghost" onClick={() => void readWaveMode(api, workspace, true).then(() => reload())} data-testid="loomwright-settings-wave-refresh">
          Read it again
        </Button>
      </div>
    );
  const shown = form.draft ?? wave.value;
  const dirty = !form.settling && shown !== wave.value;
  const save = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    setSaid(null);
    const reply = await setWaveMode(api, workspace, { value: shown });
    setBusy(false);
    if (reply.kind === "refused") setProblem(safe(reply.message ?? reply.error));
    else if (reply.kind !== "ok") setProblem(replyProblem("PUT /loomwright/workspaces/:id/wave-mode", reply));
    else if (reply.body.ok !== true) {
      // 202: the action's mode put it on an Approvals card; nothing is saved until the owner approves it there.
      setSaid(reply.body.awaiting_approval ? "Not saved yet: it waits for your approval in Approvals." : "Not saved: Loomwright didn't confirm it.");
    } else {
      setSaid("Saved by Loomwright. Runs that start from now use it.");
      form.saved();
    }
    reload();
  };
  return (
    <div data-testid="loomwright-settings-wave" data-value={wave.value} data-source={wave.source}>
      <p data-testid="loomwright-settings-wave-now">
        {`${wave.repo === null ? "" : `${safe(wave.repo)}: `}${WAVE_WORDS[wave.value]}.${wave.source === "default" ? " Nothing is set, so this is Loomwright's default." : ""}`}
      </p>
      {wave.advisory === null ? null : <Note testId="loomwright-settings-wave-advisory">{`Loomwright: ${safe(wave.advisory)}`}</Note>}
      <div className="loomwright-queue-start-row">
        <SelectField label="Wave PR" value={shown} disabled={busy} onChange={(e) => { form.edit(e.target.value === "off" ? "off" : "on"); setSaid(null); }} data-testid="loomwright-settings-wave-value">
          <option value="on">{WAVE_WORDS.on}</option>
          <option value="off">{WAVE_WORDS.off}</option>
        </SelectField>
      </div>
      <div className="loomwright-queue-start-row">
        <Button size="row" variant="primary" loading={busy} disabled={!dirty} onClick={() => void save()} data-testid="loomwright-settings-wave-save">
          Save wave PR setting
        </Button>
      </div>
      <About>
        <p>
          {"For parallel runs only (more than one lane at once). Loomwright reads it when a run creates its first lane, so a run already going keeps its mode. With it off, merge each lane's PR on its own; the lanes still behind the base pass CI and review again before they can merge. A repo that bumps its version in every PR should keep it on."}
        </p>
      </About>
      {said !== null ? (
        <p className="loomwright-note" role="status" data-testid="loomwright-settings-wave-saved">
          {said}
        </p>
      ) : dirty ? (
        <p className="loomwright-note" role="status" data-testid="loomwright-settings-wave-unsaved">
          You have unsaved changes.
        </p>
      ) : null}
      {problem === null ? null : (
        <p className="loomwright-problem" role="alert" data-testid="loomwright-settings-wave-problem">
          {problem}
        </p>
      )}
    </div>
  );
}
