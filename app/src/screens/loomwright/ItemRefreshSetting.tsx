// D193: "Keep item states fresh" in Run settings: whether Studio reads this project's Loomwright item list again by
// itself. Off until the owner turns it on (invariant 1). Kept by the kernel (`GET|PUT …/item-refresh`; the kernel refuses
// a kernel-started session). It runs one report and starts no run.
import { useState } from "react";
import type { StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { SelectField } from "../../components/Input/Input";
import { readItemRefresh, replyProblem, setItemRefresh, usePolledRead } from "./cockpit-api";
import { Note, SettingRow } from "./parts";
import { useOwnerDraft } from "./ProjectSettings";

type Choice = "on" | "off";
const TITLE = "Keep item states fresh";
const ABOUT = (
  <>
    <p>Finished items leave To do straight away either way: Studio also reads the run files and each item's own file. The item list adds what only Loomwright can tell, such as a PR that merged outside a run.</p>
    <p>It reads the item list and nothing else, after a run file or requirement file changed, at most once an hour. It waits while Loomwright says the Mac is busy, and stops under the kill switch.</p>
  </>
);

export function ItemRefreshSetting({ api, workspace, pollMs }: { readonly api: StudioBridge; readonly workspace: number; readonly pollMs: number }) {
  const polled = usePolledRead(`settings-item-refresh:${workspace}`, () => readItemRefresh(api, workspace), () => false, pollMs);
  const { read, reload } = polled;
  const form = useOwnerDraft<Choice>(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const on = read.lastOk?.on;
  if (on === undefined) {
    const { latest } = read;
    return <SettingRow title={TITLE} testId="loomwright-settings-item-refresh-row" status={<Note testId="loomwright-settings-item-refresh-state">{latest === undefined || latest.kind === "ok" ? "Reading the setting…" : `The setting can't be read: ${replyProblem("GET /loomwright/workspaces/:id/item-refresh", latest)}.`}</Note>} about={ABOUT} />;
  }
  const stored: Choice = on ? "on" : "off";
  const shown = form.draft ?? stored;
  const dirty = !form.settling && shown !== stored;
  const save = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const reply = await setItemRefresh(api, workspace, shown === "on");
    setBusy(false);
    if (reply.kind === "ok") form.saved();
    else setProblem(replyProblem("PUT /loomwright/workspaces/:id/item-refresh", reply));
    reload();
  };
  return (
    <SettingRow
      title={TITLE}
      testId="loomwright-settings-item-refresh"
      data={{ "data-value": stored }}
      status={
        <p className="loomwright-setting-now" data-testid="loomwright-settings-item-refresh-now">
          {shown === "on" ? "Studio reads the item list again after a change, at most once an hour and only when the Mac isn't busy." : "The item list is read only when you ask."}
          {dirty ? <span role="status">{" Not saved yet."}</span> : null}
        </p>
      }
      control={
        <SelectField label="Item list" value={shown} disabled={busy} onChange={(e) => form.edit(e.target.value === "on" ? "on" : "off")} data-testid="loomwright-settings-item-refresh-pick">
          <option value="off">Read when I ask</option>
          <option value="on">Read after a change</option>
        </SelectField>
      }
      actionShown={dirty || busy}
      action={
        <Button variant="primary" loading={busy} disabled={!dirty} onClick={() => void save()} data-testid="loomwright-settings-item-refresh-save">
          Save
        </Button>
      }
      about={ABOUT}
    >
      {problem === null ? null : (
        <p className="loomwright-problem" role="alert">
          {`Not saved: ${problem}.`}
        </p>
      )}
    </SettingRow>
  );
}
