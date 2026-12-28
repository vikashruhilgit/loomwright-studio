// D151, D203: "Leftovers after a merge" in Merging and lanes, Loomwright's per-repo automation-profile key `cleanup`.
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
import { readCleanupMode, setCleanupMode, usePolledRead } from "./cockpit-api";
import { Note, OldRead, ROW_READING, ROW_UNREAD, SettingRow, Unread } from "./parts";
import { repoLine, sourceWords } from "./WaveSetting";
import { useOwnerDraft } from "./ProjectSettings";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

const TITLE = "Leftovers after a merge";
/** When a change counts: Loomwright reads `cleanup` at each close-out, lanes included. */
const WHEN = "It counts from the next merge, in runs already going too.";

/** What each value does. */
const EFFECT: Readonly<Record<CleanupModeValue, string>> = Object.freeze({
  auto: "Merged branches and finished work folders go without asking. Anything it can't prove safe still comes to you.",
  ask: "You are asked about each leftover. A run with nobody to ask pauses.",
});

const OPTIONS: readonly { readonly value: CleanupModeValue; readonly label: string }[] = [
  { value: "auto", label: "Clear the safe ones" },
  { value: "ask", label: "Ask me first (default)" },
];

const isCleanupValue = (v: string): v is CleanupModeValue => v === "auto" || v === "ask";

const cleanupAbout = (repo: string | null) => (
  <>
    <p>Loomwright does the clearing, never Studio. A lane whose question isn't answered waits.</p>
    <p>Older leftovers are listed in the Cleanup section.</p>
    {repoLine(repo)}
  </>
);

export function CleanupSetting({ api, workspace, pollMs }: { readonly api: StudioBridge; readonly workspace: number; readonly pollMs: number }) {
  const polled = usePolledRead(`settings-cleanup:${workspace}`, () => readCleanupMode(api, workspace), (r) => r.cleanup.state === "reading", pollMs);
  const { read, reload } = polled;
  const cleanup: CleanupModeView | undefined = read.lastOk?.cleanup;
  const form = useOwnerDraft<CleanupModeValue>(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  if (cleanup === undefined || cleanup.state === "reading")
    return <SettingRow title={TITLE} testId="loomwright-settings-cleanup-row" status={<Unread testId="loomwright-settings-cleanup-state" polled={polled} reading={ROW_READING} failed={ROW_UNREAD} route={"GET /loomwright/workspaces/:id/cleanup-mode"} />} about={cleanupAbout(null)} />;
  if (cleanup.state === "absent")
    return (
      <SettingRow
        title={TITLE}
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
    if (reply.kind !== "ok") setProblem(replyFailed(reply, { action: "Save how cleanup works", request: "PUT /loomwright/workspaces/:id/cleanup-mode", undone: "nothing was changed", check: "Look at the setting before you change it again." }));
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
      testId="loomwright-settings-cleanup"
      data={{ "data-value": cleanup.value, "data-source": cleanup.source }}
      status={
        <p className="loomwright-setting-now" data-testid="loomwright-settings-cleanup-now">
          <span data-testid="loomwright-settings-cleanup-help">{EFFECT[shown]}</span>{" "}
          {dirty ? (
            <span role="status" data-testid="loomwright-settings-cleanup-unsaved">
              {`Not saved yet. ${WHEN}`}
            </span>
          ) : (
            sourceWords(cleanup.source)
          )}
        </p>
      }
      control={
        <SelectField
          label={TITLE}
          value={shown}
          disabled={busy}
          onChange={(e) => {
            if (isCleanupValue(e.target.value)) form.edit(e.target.value, e.target.value === cleanup.value);
            setSaid(null);
          }}
          data-testid="loomwright-settings-cleanup-value"
        >
          {OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </SelectField>
      }
      actionShown={dirty || busy}
      action={
        <Button variant="primary" loading={busy} disabled={!dirty} onClick={() => void save()} aria-label={`Save ${TITLE.toLowerCase()}`} data-testid="loomwright-settings-cleanup-save">
          Save
        </Button>
      }
      about={cleanupAbout(cleanup.repo)}
    >
      <OldRead testId="loomwright-settings-cleanup-old" route="GET /loomwright/workspaces/:id/cleanup-mode" polled={polled} />
      {cleanup.advisory === null ? null : <Note testId="loomwright-settings-cleanup-advisory">{`Loomwright: ${safe(cleanup.advisory)}`}</Note>}
      {said === null ? null : (
        <p className="loomwright-note" role="status" data-testid="loomwright-settings-cleanup-saved">
          {said}
        </p>
      )}
      <FailureText failure={problem} className="loomwright-problem" testId="loomwright-settings-cleanup-problem" />
    </SettingRow>
  );
}
