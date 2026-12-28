// D55's run limit ("Runs at once"), on the Loomwright overview beside "Watch this machine". It is one machine setting
// (`<dataDir>/config/run-limit.json`), not a project's, so it lives with the other machine-wide control and not in any
// project's Settings tab (owner, 2026-12-13: "if its accross all project then why its in a project?"). Each
// project's Queue tab shows the value read-only and links here (`RUN_LIMIT_LINK`). The write is the owner route
// `PUT /automate/run-queue/limit` (refused to a kernel-started session); unset is one run at a time; the range is 1 to
// `RUN_LIMIT_MAX`. Every kernel string renders as React text only.
import { useState } from "react";
import type { RunQueueResponse, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { TextField } from "../../components/Input/Input";
import { readRunQueue, setRunLimit, usePolledRead } from "./cockpit-api";
import { ReadNote, SettingRow } from "./parts";
import { useOwnerDraft, wholeOrEmpty } from "./ProjectSettings";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

/** The run limit's bounds (`PUT /automate/run-queue/limit`). */
export const RUN_LIMIT_MAX = 32;

/** Where the one control lives: the Loomwright overview. */
export const RUN_LIMIT_LINK = "#/loomwright";

/** The limit as a line, for the control and the Queue tab's read-only copy. */
export function runLimitLine(limit: RunQueueResponse["limit"]): string {
  if (limit.state === "invalid") return "The run limit file can't be read, so runs start one at a time, across every project.";
  if (limit.state === "set" && limit.runs_at_once !== null) return `${limit.runs_at_once} ${limit.runs_at_once === 1 ? "run" : "runs"} at once, across every project.`;
  return "Not set: one run at a time, across every project.";
}

/** The control's help: what it is, that it is machine-wide, and what it is not. */
export const RUN_LIMIT_HELP =
  "How many /automate runs Studio runs at the same time on this machine, across all your projects. It applies to every project; no project has its own. A project still runs one at a time, because a checkout runs one run at a time. It is not Loomwright's --limit (how many items one run works through; Loomwright's default is 5) or --parallel (lanes inside one run). A Start sets those per run under Options; left empty, a run works through up to 5 items, one after another.";

/** D139: the row's status: what is in effect, and how many runs are running and waiting now (the box shows the number). */
export function runLimitStatus(view: RunQueueResponse): string {
  const running = view.running.length;
  const waiting = view.queued.length;
  const live = `${running === 0 ? "None" : running} running now${waiting === 0 ? "" : `, ${waiting} waiting to start`}.`;
  if (view.limit.state === "invalid") return `The run limit file can't be read, so runs start one at a time. ${live}`;
  if (view.limit.state === "set" && view.limit.runs_at_once !== null) return live;
  return `Not set, so one at a time. ${live}`;
}

export function RunLimit({ api, pollMs }: { readonly api: StudioBridge; readonly pollMs: number }) {
  const polled = usePolledRead("machine-run-limit", () => readRunQueue(api), () => false, pollMs);
  const { read, reload } = polled;
  const view = read.lastOk;
  const limit = view?.limit;
  // The owner's typing over the stored limit (`useOwnerDraft`): no read overwrites it (#402, #436).
  const box = useOwnerDraft<string>(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  const about = (
    <>
      <p data-testid="loomwright-run-limit-help">{RUN_LIMIT_HELP}</p>
      <p>{`1 to ${RUN_LIMIT_MAX}; empty is one at a time.`}</p>
    </>
  );
  if (view === undefined || limit === undefined) {
    const latest = read.latest;
    return (
      <SettingRow id="run-limit" title="Runs at once" testId="loomwright-run-limit" status={<ReadNote testId="loomwright-run-limit-state" latest={latest} reading="Reading the run limit…" failed="The run limit can't be read" route="GET /automate/run-queue" />} about={about} />
    );
  }
  const stored = limit.runs_at_once === null ? "" : String(limit.runs_at_once);
  const text = box.draft ?? stored;
  const value = wholeOrEmpty(text, 1, RUN_LIMIT_MAX);
  // One test for "a change that can be saved", on the parsed number, so "05" beside a stored 5 is no change (D139:
  // Save shows exactly when it would do something, never shown and disabled).
  const changed = value !== undefined && value !== limit.runs_at_once && !box.settling;
  const save = async (): Promise<void> => {
    if (value === undefined) return;
    setBusy(true);
    setProblem(null);
    const reply = await setRunLimit(api, value);
    setBusy(false);
    if (reply.kind !== "ok") setProblem(replyFailed(reply, { action: "Save the run limit", request: "PUT /automate/run-queue/limit", undone: "nothing was changed", check: "Look at the setting before you change it again." }));
    else box.saved();
    reload();
  };
  return (
    <SettingRow
      id="run-limit"
      title="Runs at once"
      testId="loomwright-run-limit"
      state={limit.state}
      status={
        <p className="loomwright-setting-now" data-testid="loomwright-run-limit-now">
          {runLimitStatus(view)}
        </p>
      }
      control={
        <form className="loomwright-setting-form" onSubmit={(e) => { e.preventDefault(); if (changed) void save(); }}>
          <TextField label="Runs at once" inputMode="numeric" placeholder="One at a time" value={text} error={value === undefined ? `A whole number from 1 to ${RUN_LIMIT_MAX}, or empty.` : undefined} onChange={(e) => box.edit(e.target.value)} data-testid="loomwright-run-limit-input" />
        </form>
      }
      actionShown={changed || busy}
      action={
        <Button variant="primary" loading={busy} disabled={!changed} onClick={() => void save()} aria-label="Save run limit" data-testid="loomwright-run-limit-save">
          Save
        </Button>
      }
      about={about}
    >
      <FailureText failure={problem} className="loomwright-problem" testId="loomwright-run-limit-problem" />
    </SettingRow>
  );
}
