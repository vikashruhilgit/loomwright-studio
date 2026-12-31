// D322: the owner marks an item that looks already built as done, with the pull request as the evidence. Loomwright's own
// command writes it and publishes it (`kernel/src/loomwright/mark-done.ts`). It asks first: a run then leaves the item out.
import { useState } from "react";
import type { RequirementFile, StudioBridge } from "../../api/contract";
import { Dialog } from "../../components/Dialog/Dialog";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";
import { safe } from "../settings/model";
import { markRequirementDone } from "./requirements-api";

export function MarkDone({ api, workspace, file, title, prs, pushes, onMarked }: { readonly api: StudioBridge; readonly workspace: number; readonly file: RequirementFile; readonly title: string; readonly prs: readonly number[]; readonly pushes: boolean; readonly onMarked: () => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<number | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [unpicked, setUnpicked] = useState(false);
  if (prs.length === 0) return null;
  // With several, none is chosen beforehand: which one built it is the owner's word.
  const pr = prs.length === 1 ? prs[0] : prs.find((n) => n === picked);
  const mark = async (): Promise<void> => {
    if (pr === undefined) return setUnpicked(true);
    setAsking(false);
    setBusy(true);
    setFailure(null);
    setProblem(null);
    const reply = await markRequirementDone(api, workspace, { path: file.path, pr });
    setBusy(false);
    if (reply.kind === "ok") setProblem(reply.body.problem);
    else setFailure(replyFailed(reply, { action: "Mark an item done", request: "POST /loomwright/workspaces/:id/requirements/mark-done", undone: "nothing was marked", check: "Look at the item before you press it again." }));
    onMarked();
  };
  return (
    <>
      <button type="button" className="loomwright-link" disabled={busy} aria-label={`Mark ${title} done`} onClick={() => {
        setUnpicked(false);
        setAsking(true);
      }} data-testid="lw-req-mark-done">
        {busy ? "Marking it done…" : problem === null ? "Mark done" : "Publish again"}
      </button>
      {problem === null ? null : (
        <span className="loomwright-problem" role="alert" data-testid="lw-req-mark-done-problem">
          {` Marked done here, but not published: ${safe(problem.replace(/^closed here, but not published: /, ""))}`}
        </span>
      )}
      <FailureText failure={failure} className="loomwright-problem" testId="lw-req-mark-done-failure" />
      {asking ? (
        <Dialog
          kind="decision"
          title="Mark this item done?"
          description={`Loomwright notes in "${title}" that ${pr === undefined ? "the PR you pick" : `PR ${pr}`} built it${pushes ? ", and pushes that note to GitHub" : ""}. Runs then leave the item out. Studio doesn't check the code, so look at the PR first.`}
          action={{ label: "Mark done", onAction: () => void mark() }}
          onCancel={() => setAsking(false)}
        >
          {prs.length < 2 ? null : (
            <fieldset className="lw-req-mark-prs">
              <legend>Which PR built it?</legend>
              {prs.map((n) => (
                <label key={n}>
                  <input type="radio" name="lw-req-mark-pr" checked={n === pr} onChange={() => setPicked(n)} /> {`PR ${n}`}
                </label>
              ))}
              {unpicked && pr === undefined ? (
                <p className="loomwright-problem" role="alert">
                  Pick the PR first.
                </p>
              ) : null}
            </fieldset>
          )}
        </Dialog>
      ) : null}
    </>
  );
}
