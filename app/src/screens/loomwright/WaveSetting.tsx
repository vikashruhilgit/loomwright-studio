// D99: the project's wave PR switch in Run settings, Loomwright's per-repo automation-profile key `wave`. On (Loomwright's
// default): a parallel run builds one wave PR per wave. Off: each lane gets its own PR and no wave PR is built. The
// value is Loomwright's, read through its cockpit report and saved through its cockpit action on the owner's Save
// (`GET|PUT /loomwright/workspaces/:id/wave-mode`; the kernel refuses a kernel-started session). Studio shows no
// default of its own: an unset key shows Loomwright's, said as such. An install that doesn't answer the key (18.22.0
// and older, or a pinned cockpit) shows why and no control. Every kernel string renders as React text only.
import { type ReactNode, useState } from "react";
import type { StudioBridge, WaveModeView } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { SelectField } from "../../components/Input/Input";
import { safe } from "../settings/model";
import { readWaveMode, replyProblem, setWaveMode, usePolledRead } from "./cockpit-api";
import { Note, SettingRow } from "./parts";
import { useOwnerDraft } from "./ProjectSettings";

/** Each value in the owner's words: what it does to a parallel run. */
export const WAVE_WORDS: Readonly<Record<"on" | "off", string>> = Object.freeze({
  on: "On: the lanes of each wave are integrated into one wave PR",
  off: "Off: each lane gets its own PR; no wave PR; more CI and review runs",
});

/** D139: each value as the picker names it; `WAVE_WORDS` says what it does, on the status line. */
export const WAVE_SHORT: Readonly<Record<"on" | "off", string>> = Object.freeze({ on: "On", off: "Off" });

/** Which repo Loomwright keeps a per-repo value for, said in About. */
export function repoLine(repo: string | null): ReactNode {
  return repo === null ? null : <p data-testid="loomwright-settings-repo">{`Loomwright keeps this for ${safe(repo)}, so every checkout of it reads the same value.`}</p>;
}

const waveAbout = (repo: string | null) => (
  <>
    <p>
    {"For parallel runs only (more than one lane at once). Loomwright reads it when a run creates its first lane, so a run already going keeps its mode. With it off, merge each lane's PR on its own; the lanes still behind the base pass CI and review again before they can merge. A repo that bumps its version in every PR should keep it on."}
    </p>
    {repoLine(repo)}
  </>
);

/** What a value does, without its "On:"/"Off:" (the picker shows that), as a sentence. */
export function waveEffect(value: "on" | "off"): string {
  const effect = WAVE_WORDS[value].replace(/^(On|Off): /, "");
  return `${effect.charAt(0).toUpperCase()}${effect.slice(1)}.`;
}

/** Where the stored value comes from, for the status line. Loomwright keeps it per repo, which About says. */
export function sourceWords(source: "profile" | "default"): string {
  return source === "default" ? "Loomwright's default." : "Set for this repo.";
}

export function WaveSetting({ api, workspace, pollMs }: { readonly api: StudioBridge; readonly workspace: number; readonly pollMs: number }) {
  const polled = usePolledRead(`settings-wave:${workspace}`, () => readWaveMode(api, workspace), (r) => r.wave.state === "reading", pollMs);
  const { read, reload } = polled;
  const wave: WaveModeView | undefined = read.lastOk?.wave;
  const form = useOwnerDraft<"on" | "off">(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  if (wave === undefined || wave.state === "reading") {
    const latest = read.latest;
    const text = wave !== undefined ? "Reading Loomwright's wave PR setting…" : latest === undefined || latest.kind === "ok" ? "Reading the wave PR setting…" : `The wave PR setting can't be read: ${replyProblem("GET /loomwright/workspaces/:id/wave-mode", latest)}.`;
    return <SettingRow title="Wave PR" testId="loomwright-settings-wave-row" status={<Note testId="loomwright-settings-wave-state">{text}</Note>} about={waveAbout(null)} />;
  }
  if (wave.state === "absent")
    return (
      <SettingRow
        title="Wave PR"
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
    <SettingRow
      title="Wave PR"
      testId="loomwright-settings-wave"
      data={{ "data-value": wave.value, "data-source": wave.source }}
      status={
        <p className="loomwright-setting-now" data-testid="loomwright-settings-wave-now">
          {`${waveEffect(shown)} `}
          {dirty ? (
            <span role="status" data-testid="loomwright-settings-wave-unsaved">
              Not saved yet.
            </span>
          ) : (
            sourceWords(wave.source)
          )}
        </p>
      }
      control={
        <SelectField label="Wave PR" value={shown} disabled={busy} onChange={(e) => { form.edit(e.target.value === "off" ? "off" : "on"); setSaid(null); }} data-testid="loomwright-settings-wave-value">
          <option value="on" title={WAVE_WORDS.on}>{WAVE_SHORT.on}</option>
          <option value="off" title={WAVE_WORDS.off}>{WAVE_SHORT.off}</option>
        </SelectField>
      }
      actionShown={dirty || busy}
      action={
        <Button variant="primary" loading={busy} disabled={!dirty} onClick={() => void save()} aria-label="Save wave PR setting" data-testid="loomwright-settings-wave-save">
          Save
        </Button>
      }
      about={waveAbout(wave.repo)}
    >
      {wave.advisory === null ? null : <Note testId="loomwright-settings-wave-advisory">{`Loomwright: ${safe(wave.advisory)}`}</Note>}
      {said === null ? null : (
        <p className="loomwright-note" role="status" data-testid="loomwright-settings-wave-saved">
          {said}
        </p>
      )}
      {problem === null ? null : (
        <p className="loomwright-problem" role="alert" data-testid="loomwright-settings-wave-problem">
          {problem}
        </p>
      )}
    </SettingRow>
  );
}
