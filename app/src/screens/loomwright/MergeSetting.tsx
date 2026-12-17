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
import { About, Note } from "./parts";
import { useOwnerDraft } from "./ProjectSettings";

/** Each value in the owner's words: who merges the project's PRs. */
export const MERGE_WORDS: Readonly<Record<MergeModeValue, string>> = Object.freeze({
  auto: "Merge automatically when everything is green",
  never: "I merge by hand",
  ask: "Park each PR ready for me (Loomwright's default)",
});

/** What each value means, one line under the picker. */
const MERGE_HELP: Readonly<Record<MergeModeValue, string>> = Object.freeze({
  auto: "Loomwright's merge gate merges a PR only when every check it runs passes; anything else stays parked for you. In a parallel run a wave PR always stays yours to merge; with wave PRs off, each lane's PR follows this setting once your Loomwright supports it for lanes.",
  never: "Loomwright never merges a PR. You merge each one yourself.",
  ask: "Loomwright parks each PR ready to merge, and you merge it.",
});

const ORDER: readonly MergeModeValue[] = ["auto", "never", "ask"];

const isMergeValue = (v: string): v is MergeModeValue => v === "auto" || v === "ask" || v === "never";

export function MergeSetting({ api, workspace, pollMs }: { readonly api: StudioBridge; readonly workspace: number; readonly pollMs: number }) {
  const polled = usePolledRead(`settings-merge:${workspace}`, () => readMergeMode(api, workspace), (r) => r.merge.state === "reading", pollMs);
  const { read, reload } = polled;
  const merge: MergeModeView | undefined = read.lastOk?.merge;
  const form = useOwnerDraft<MergeModeValue>(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  if (merge === undefined) {
    const latest = read.latest;
    return <Note testId="loomwright-settings-merge-state">{latest === undefined || latest.kind === "ok" ? "Reading the merge setting…" : `The merge setting can't be read: ${replyProblem("GET /loomwright/workspaces/:id/merge-mode", latest)}.`}</Note>;
  }
  if (merge.state === "reading") return <Note testId="loomwright-settings-merge-state">Reading Loomwright's merge setting…</Note>;
  if (merge.state === "absent")
    return (
      <div data-testid="loomwright-settings-merge-absent">
        <Note testId="loomwright-settings-merge-why">{safe(merge.why)}</Note>
        <Button size="row" variant="ghost" onClick={() => void readMergeMode(api, workspace, true).then(() => reload())} data-testid="loomwright-settings-merge-refresh">
          Read it again
        </Button>
      </div>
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
    <div data-testid="loomwright-settings-merge" data-value={merge.value} data-source={merge.source}>
      <p data-testid="loomwright-settings-merge-now">
        {`${merge.repo === null ? "" : `${safe(merge.repo)}: `}${MERGE_WORDS[merge.value]}.${merge.source === "default" ? " Nothing is set, so this is Loomwright's default." : ""}`}
      </p>
      {merge.advisory === null ? null : <Note testId="loomwright-settings-merge-advisory">{`Loomwright: ${safe(merge.advisory)}`}</Note>}
      <div className="loomwright-queue-start-row loomwright-merge-row">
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
            <option key={v} value={v}>
              {MERGE_WORDS[v]}
            </option>
          ))}
        </SelectField>
      </div>
      <p className="loomwright-quiet" data-testid="loomwright-settings-merge-help">
        {`${MERGE_HELP[shown]} Studio itself never merges.`}
      </p>
      <div className="loomwright-queue-start-row">
        <Button size="row" variant="primary" loading={busy} disabled={!dirty} onClick={() => void save()} data-testid="loomwright-settings-merge-save">
          Save merge setting
        </Button>
      </div>
      <About>
        <p>One setting for this project: a run reads it at its next item, and each lane of a parallel run when the lane is created.</p>
      </About>
      {said !== null ? (
        <p className="loomwright-note" role="status" data-testid="loomwright-settings-merge-saved">
          {said}
        </p>
      ) : dirty ? (
        <p className="loomwright-note" role="status" data-testid="loomwright-settings-merge-unsaved">
          You have unsaved changes.
        </p>
      ) : null}
      {problem === null ? null : (
        <p className="loomwright-problem" role="alert" data-testid="loomwright-settings-merge-problem">
          {problem}
        </p>
      )}
    </div>
  );
}
