// D119: the project's one merge setting in Run settings, Loomwright's per-repo automation-profile key `merge`. Every
// Loomwright run of the project reads it itself (a page run, a parallel run, a playbook run): Studio passes no flag and
// never merges. The value is Loomwright's, read through its cockpit report and saved through its cockpit action on the
// owner's Save (`GET|PUT /loomwright/workspaces/:id/merge-mode`; the kernel refuses a kernel-started session), as D99's
// wave switch is. Studio shows no default of its own: an unset key shows Loomwright's, said as such. An install that
// doesn't answer the key shows why and no control. Every kernel string renders as React text only.
import { useState } from "react";
import type { MergeModeValue, MergeModeView, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { SelectField } from "../../components/Input/Input";
import { safe } from "../settings/model";
import { readMergeMode, replyProblem, setMergeMode, usePolledRead } from "./cockpit-api";
import { Note, SettingRow } from "./parts";
import { repoLine, sourceWords } from "./WaveSetting";
import { useOwnerDraft } from "./ProjectSettings";

/** Each value in the owner's words: who merges the project's PRs. */
export const MERGE_WORDS: Readonly<Record<MergeModeValue, string>> = Object.freeze({
  auto: "Merge automatically when everything is green",
  never: "I merge by hand",
  ask: "Park each PR ready for me (Loomwright's default)",
});

/** What each value means, one line under the picker. */
const MERGE_HELP: Readonly<Record<MergeModeValue, string>> = Object.freeze({
  auto: "Loomwright's merge gate merges a PR only when every check it runs passes; anything else stays parked for you. In a parallel run a wave PR always stays yours to merge; with wave PRs off, each lane's PR follows this setting (Loomwright 18.28.0 or later).",
  never: "Loomwright never merges a PR. You merge each one yourself.",
  ask: "Loomwright parks each PR ready to merge, and you merge it.",
});

const ORDER: readonly MergeModeValue[] = ["auto", "never", "ask"];

const isMergeValue = (v: string): v is MergeModeValue => v === "auto" || v === "ask" || v === "never";

/**
 * When the setting reaches what is already running: Loomwright reads `merge` at a run's next item, but a lane reads it
 * once, at lane-create, into its `lane.json` (`auto_merge`), so a lane created before a Save keeps its old value.
 */
export const MERGE_TIMING = "A run reads it at its next item. Lanes already running keep the value they read when they were created; only lanes created after you save follow a change.";

/** D139: each value as the picker names it; `MERGE_WORDS` says it in full, in the option's tooltip and About. */
export const MERGE_SHORT: Readonly<Record<MergeModeValue, string>> = Object.freeze({
  auto: "Merge when green",
  never: "I merge by hand",
  ask: "Park ready for me",
});

const mergeAbout = (repo: string | null) => (
  <>
    <p>{`One setting for this project. ${MERGE_TIMING}`}</p>
    <ul className="loomwright-about-list">
      {ORDER.map((v) => (
        <li key={v}>
          <strong>{MERGE_SHORT[v]}</strong>
          {`: ${MERGE_WORDS[v]}. ${MERGE_HELP[v]}`}
        </li>
      ))}
    </ul>
    {repoLine(repo)}
  </>
);

export function MergeSetting({ api, workspace, pollMs }: { readonly api: StudioBridge; readonly workspace: number; readonly pollMs: number }) {
  const polled = usePolledRead(`settings-merge:${workspace}`, () => readMergeMode(api, workspace), (r) => r.merge.state === "reading", pollMs);
  const { read, reload } = polled;
  const merge: MergeModeView | undefined = read.lastOk?.merge;
  const form = useOwnerDraft<MergeModeValue>(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  if (merge === undefined || merge.state === "reading") {
    const latest = read.latest;
    const text = merge !== undefined ? "Reading Loomwright's merge setting…" : latest === undefined || latest.kind === "ok" ? "Reading the merge setting…" : `The merge setting can't be read: ${replyProblem("GET /loomwright/workspaces/:id/merge-mode", latest)}.`;
    return <SettingRow title="Merging" testId="loomwright-settings-merge-row" status={<Note testId="loomwright-settings-merge-state">{text}</Note>} about={mergeAbout(null)} />;
  }
  if (merge.state === "absent")
    return (
      <SettingRow
        title="Merging"
        testId="loomwright-settings-merge-absent"
        status={
          <p className="loomwright-setting-now" data-testid="loomwright-settings-merge-why">
            {safe(merge.why)}{" "}
            <button type="button" className="loomwright-inline-action" onClick={() => void readMergeMode(api, workspace, true).then(() => reload())} data-testid="loomwright-settings-merge-refresh">
              Read it again
            </button>
          </p>
        }
        about={mergeAbout(null)}
      />
    );
  const shown = form.draft ?? merge.value;
  const dirty = !form.settling && shown !== merge.value;
  const save = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    setSaid(null);
    const reply = await setMergeMode(api, workspace, { value: shown });
    setBusy(false);
    if (reply.kind === "refused") setProblem(safe(reply.message ?? reply.error));
    else if (reply.kind !== "ok") setProblem(replyProblem("PUT /loomwright/workspaces/:id/merge-mode", reply));
    else if (reply.body.ok !== true) {
      setSaid(reply.body.awaiting_approval ? "Not saved yet: it waits for your approval in Approvals." : "Not saved: Loomwright didn't confirm it.");
    } else {
      setSaid("Saved by Loomwright. A run reads it at its next item; a parallel run's lanes started before now keep the value they started with.");
      form.saved();
    }
    reload();
  };
  return (
    <SettingRow
      title="Merging"
      testId="loomwright-settings-merge"
      data={{ "data-value": merge.value, "data-source": merge.source }}
      status={
        <p className="loomwright-setting-now" data-testid="loomwright-settings-merge-now">
          <span data-testid="loomwright-settings-merge-help">{`${MERGE_HELP[shown]} ${MERGE_TIMING} Studio itself never merges.`}</span>{" "}
          {dirty ? (
            <span role="status" data-testid="loomwright-settings-merge-unsaved">
              Not saved yet.
            </span>
          ) : (
            sourceWords(merge.source)
          )}
        </p>
      }
      control={
        <SelectField
          label="Merging"
          value={shown}
          disabled={busy}
          onChange={(e) => {
            if (isMergeValue(e.target.value)) form.edit(e.target.value);
            setSaid(null);
          }}
          data-testid="loomwright-settings-merge-value"
        >
          {ORDER.map((v) => (
            <option key={v} value={v} title={MERGE_WORDS[v]}>
              {MERGE_SHORT[v]}
            </option>
          ))}
        </SelectField>
      }
      actionShown={dirty || busy}
      action={
        <Button variant="primary" loading={busy} disabled={!dirty} onClick={() => void save()} aria-label="Save merge setting" data-testid="loomwright-settings-merge-save">
          Save
        </Button>
      }
      about={mergeAbout(merge.repo)}
    >
      {merge.advisory === null ? null : <Note testId="loomwright-settings-merge-advisory">{`Loomwright: ${safe(merge.advisory)}`}</Note>}
      {said === null ? null : (
        <p className="loomwright-note" role="status" data-testid="loomwright-settings-merge-saved">
          {said}
        </p>
      )}
      {problem === null ? null : (
        <p className="loomwright-problem" role="alert" data-testid="loomwright-settings-merge-problem">
          {problem}
        </p>
      )}
    </SettingRow>
  );
}
