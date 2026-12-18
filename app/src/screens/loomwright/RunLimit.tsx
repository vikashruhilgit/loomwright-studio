// D55's run limit ("Runs at once"), on the Loomwright overview beside "Watch this machine". It is one machine setting
// (`<dataDir>/config/run-limit.json`), not a project's, so it lives with the other machine-wide control and not in any
// project's Run settings tab (owner, 2026-12-13: "if its accross all project then why its in a project?"). Each
// project's Queue tab shows the value read-only and links here (`RUN_LIMIT_LINK`). The write is the owner route
// `PUT /automate/run-queue/limit` (refused to a kernel-started session); unset is one run at a time; the range is 1 to
// `RUN_LIMIT_MAX`. Every kernel string renders as React text only.
import { useState } from "react";
import type { RunQueueResponse, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { TextField } from "../../components/Input/Input";
import { safe } from "../settings/model";
import { readRunQueue, replyProblem, setRunLimit, usePolledRead } from "./cockpit-api";
import { About, Note } from "./parts";
import { useOwnerDraft, wholeOrEmpty } from "./ProjectSettings";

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

export function RunLimit({ api, pollMs }: { readonly api: StudioBridge; readonly pollMs: number }) {
  const polled = usePolledRead("machine-run-limit", () => readRunQueue(api), () => false, pollMs);
  const { read, reload } = polled;
  const limit = read.lastOk?.limit;
  // The owner's typing over the stored limit (`useOwnerDraft`): no read overwrites it (#402, #436).
  const box = useOwnerDraft<string>(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  let now;
  let control = null;
  if (limit === undefined) {
    const latest = read.latest;
    now = <Note testId="loomwright-run-limit-state">{latest === undefined || latest.kind === "ok" ? "Reading the run limit…" : `The run limit can't be read: ${replyProblem("GET /automate/run-queue", latest)}.`}</Note>;
  } else {
    const text = box.draft ?? (limit.runs_at_once === null ? "" : String(limit.runs_at_once));
    const value = wholeOrEmpty(text, 1, RUN_LIMIT_MAX);
    const save = async (): Promise<void> => {
      if (value === undefined) return;
      setBusy(true);
      setProblem(null);
      const reply = await setRunLimit(api, value);
      setBusy(false);
      if (reply.kind === "refused") setProblem(safe(reply.message ?? reply.error));
      else if (reply.kind !== "ok") setProblem(replyProblem("PUT /automate/run-queue/limit", reply));
      else box.saved();
      reload();
    };
    now = (
      <p className="loomwright-setting-now" data-testid="loomwright-run-limit-now">
        {runLimitLine(limit)}
      </p>
    );
    control = (
      <div className="loomwright-setting-control">
          <TextField label="Runs at once" hint={`1 to ${RUN_LIMIT_MAX}; empty is one at a time.`} inputMode="numeric" value={text} error={value === undefined ? `A whole number from 1 to ${RUN_LIMIT_MAX}, or empty.` : undefined} onChange={(e) => box.edit(e.target.value)} data-testid="loomwright-run-limit-input" />
          <Button size="row" variant="secondary" loading={busy} disabled={value === undefined || value === limit.runs_at_once || box.settling} onClick={() => void save()} aria-label="Save run limit" data-testid="loomwright-run-limit-save">
            Save
          </Button>
      </div>
    );
  }
  return (
    <section id="run-limit" className="loomwright-setting" aria-label="Runs at once" data-testid="loomwright-run-limit" data-state={limit?.state}>
      <div className="loomwright-setting-text">
        <h3 className="loomwright-setting-title">Runs at once</h3>
        {now}
      </div>
      {control}
      {problem === null ? null : (
        <p className="loomwright-problem" role="alert" data-testid="loomwright-run-limit-problem">
          {problem}
        </p>
      )}
      <About>
        <p data-testid="loomwright-run-limit-help">{RUN_LIMIT_HELP}</p>
      </About>
    </section>
  );
}
