// D151: the project's close-out cleanup setting in Run settings, Loomwright's per-repo automation-profile key `cleanup`.
// Loomwright reads it itself at each close-out step (a page run, a parallel run's lanes, a playbook run): with `auto` it
// cleans each leftover it judges safe after a merge with no question; with `ask` (its default) it asks, or parks an
// unattended run. Studio cleans nothing and passes no flag. The value is Loomwright's, read through its cockpit report
// and saved through its cockpit action on the owner's Save (`GET|PUT /loomwright/workspaces/:id/cleanup-mode`; the
// kernel refuses a kernel-started session), as D119's merge setting is. Studio shows no default of its own: an unset key
// shows Loomwright's, said as such. An install that doesn't answer the key shows why and no control. Every kernel string
// renders as React text only.
import { useState } from "react";
import type { CleanupModeValue, CleanupModeView, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { SelectField } from "../../components/Input/Input";
import { safe } from "../settings/model";
import { readCleanupMode, replyProblem, setCleanupMode, usePolledRead } from "./cockpit-api";
import { Note, SettingRow } from "./parts";
import { repoLine, sourceWords } from "./WaveSetting";
import { useOwnerDraft } from "./ProjectSettings";

/** Each value in the owner's words. */
export const CLEANUP_WORDS: Readonly<Record<CleanupModeValue, string>> = Object.freeze({
  auto: "Clean up safe leftovers after a merge without asking",
  ask: "Ask me before cleaning up (Loomwright's default)",
});

/** What each value means, one line under the picker. */
const CLEANUP_HELP: Readonly<Record<CleanupModeValue, string>> = Object.freeze({
  auto: "After a merge, Loomwright removes the leftovers it judges safe (a merged branch, a finished worktree) without a question. Anything it can't prove safe still comes to you.",
  ask: "Loomwright asks you about each leftover after a merge. A run with nobody to ask pauses until you answer, and a lane waits.",
});

const ORDER: readonly CleanupModeValue[] = ["auto", "ask"];

const isCleanupValue = (v: string): v is CleanupModeValue => v === "auto" || v === "ask";

/** D139: each value as the picker names it; `CLEANUP_WORDS` says it in full, in the option's tooltip and About. */
export const CLEANUP_SHORT: Readonly<Record<CleanupModeValue, string>> = Object.freeze({
  auto: "Clean up safe leftovers",
  ask: "Ask me first",
});

/** When the setting reaches what is already running: Loomwright reads `cleanup` at each close-out, lanes included. */
export const CLEANUP_TIMING = "Loomwright reads it at each close-out, so runs and lanes already going follow a change.";

const cleanupAbout = (repo: string | null) => (
  <>
    <p>{`One setting for this project. ${CLEANUP_TIMING}`}</p>
    <ul className="loomwright-about-list">
      {ORDER.map((v) => (
        <li key={v}>
          <strong>{CLEANUP_SHORT[v]}</strong>
          {`: ${CLEANUP_WORDS[v]}. ${CLEANUP_HELP[v]}`}
        </li>
      ))}
    </ul>
    {repoLine(repo)}
  </>
);

export function CleanupSetting({ api, workspace, pollMs }: { readonly api: StudioBridge; readonly workspace: number; readonly pollMs: number }) {
  const polled = usePolledRead(`settings-cleanup:${workspace}`, () => readCleanupMode(api, workspace), (r) => r.cleanup.state === "reading", pollMs);
  const { read, reload } = polled;
  const cleanup: CleanupModeView | undefined = read.lastOk?.cleanup;
  const form = useOwnerDraft<CleanupModeValue>(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  if (cleanup === undefined || cleanup.state === "reading") {
    const latest = read.latest;
    const text = cleanup !== undefined ? "Reading Loomwright's cleanup setting…" : latest === undefined || latest.kind === "ok" ? "Reading the cleanup setting…" : `The cleanup setting can't be read: ${replyProblem("GET /loomwright/workspaces/:id/cleanup-mode", latest)}.`;
    return <SettingRow title="Cleanup after a merge" testId="loomwright-settings-cleanup-row" status={<Note testId="loomwright-settings-cleanup-state">{text}</Note>} about={cleanupAbout(null)} />;
  }
  if (cleanup.state === "absent")
    return (
      <SettingRow
        title="Cleanup after a merge"
        testId="loomwright-settings-cleanup-absent"
        status={
          <p className="loomwright-setting-now" data-testid="loomwright-settings-cleanup-why">
            {safe(cleanup.why)}{" "}
            <button type="button" className="loomwright-inline-action" onClick={() => void readCleanupMode(api, workspace, true).then(() => reload())} data-testid="loomwright-settings-cleanup-refresh">
              Read it again
            </button>
          </p>
        }
        about={cleanupAbout(null)}
      />
    );
  const shown = form.draft ?? cleanup.value;
  const dirty = !form.settling && shown !== cleanup.value;
  const save = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    setSaid(null);
    const reply = await setCleanupMode(api, workspace, { value: shown });
    setBusy(false);
    if (reply.kind === "refused") setProblem(safe(reply.message ?? reply.error));
    else if (reply.kind !== "ok") setProblem(replyProblem("PUT /loomwright/workspaces/:id/cleanup-mode", reply));
    else if (reply.body.ok !== true) {
      setSaid(reply.body.awaiting_approval ? "Not saved yet: it waits for your approval in Approvals." : "Not saved: Loomwright didn't confirm it.");
    } else {
      setSaid("Saved by Loomwright. The next close-out reads it, in runs and lanes already going too.");
      form.saved();
    }
    reload();
  };
  return (
    <SettingRow
      title="Cleanup after a merge"
      testId="loomwright-settings-cleanup"
      data={{ "data-value": cleanup.value, "data-source": cleanup.source }}
      status={
        <p className="loomwright-setting-now" data-testid="loomwright-settings-cleanup-now">
          <span data-testid="loomwright-settings-cleanup-help">{`${CLEANUP_HELP[shown]} Studio itself cleans nothing.`}</span>{" "}
          {dirty ? (
            <span role="status" data-testid="loomwright-settings-cleanup-unsaved">
              Not saved yet.
            </span>
          ) : (
            sourceWords(cleanup.source)
          )}
        </p>
      }
      control={
        <SelectField
          label="Cleanup after a merge"
          value={shown}
          disabled={busy}
          onChange={(e) => {
            if (isCleanupValue(e.target.value)) form.edit(e.target.value);
            setSaid(null);
          }}
          data-testid="loomwright-settings-cleanup-value"
        >
          {ORDER.map((v) => (
            <option key={v} value={v} title={CLEANUP_WORDS[v]}>
              {CLEANUP_SHORT[v]}
            </option>
          ))}
        </SelectField>
      }
      actionShown={dirty || busy}
      action={
        <Button variant="primary" loading={busy} disabled={!dirty} onClick={() => void save()} aria-label="Save cleanup setting" data-testid="loomwright-settings-cleanup-save">
          Save
        </Button>
      }
      about={cleanupAbout(cleanup.repo)}
    >
      {cleanup.advisory === null ? null : <Note testId="loomwright-settings-cleanup-advisory">{`Loomwright: ${safe(cleanup.advisory)}`}</Note>}
      {said === null ? null : (
        <p className="loomwright-note" role="status" data-testid="loomwright-settings-cleanup-saved">
          {said}
        </p>
      )}
      {problem === null ? null : (
        <p className="loomwright-problem" role="alert" data-testid="loomwright-settings-cleanup-problem">
          {problem}
        </p>
      )}
    </SettingRow>
  );
}
