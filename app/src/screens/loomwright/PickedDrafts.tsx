// D195: the bar under the Drafts list while drafts are ticked: how many, what happens, and one press that starts a
// conversation with Loomwright's `/product-owner` about exactly those (`RequirementThread.tsx`). The kernel checks every
// draft again and writes the list into the conversation; nothing is promoted, dismissed or published by the press.
import { useId, useState } from "react";
import type { StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { MAX_SENT_DRAFTS, draftCount } from "./requirement-groups";
import { startRequirementThread } from "./requirements-api";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

/** The owner's words the press sends, shown as the conversation's first message. */
export const draftsWords = (n: number): string => (n === 1 ? "Turn this draft into a requirement. Check first whether the problem still exists." : `Turn these ${n} drafts into requirements. Check first whether each problem still exists.`);

export function PickedDrafts({ api, workspace, picked, onClear, onStarted }: { readonly api: StudioBridge; readonly workspace: number; readonly picked: readonly string[]; readonly onClear: () => void; readonly onStarted: (thread: number) => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  const whyId = useId();
  const n = picked.length;
  if (n === 0) return null;
  const tooMany = n > MAX_SENT_DRAFTS;
  const press = (): void => {
    setBusy(true);
    setProblem(null);
    void startRequirementThread(api, workspace, { text: draftsWords(n), brainstorm: false, drafts: picked }).then((r) => {
      setBusy(false);
      if (r.kind === "ok") onStarted(r.body.thread);
      else setProblem(replyFailed(r, { action: "Start a requirement chat", request: "POST /loomwright/workspaces/:id/requirements/threads", undone: "nothing was started", check: "Look at the list of chats before you start it again." }));
    });
  };
  return (
    <div className="lw-req-dock" role="group" aria-label="Ticked drafts" data-testid="lw-req-drafts-dock">
      <div className="lw-req-dock-row">
        <div className="lw-req-dock-text">
          <strong data-testid="lw-req-drafts-count">{`${draftCount(n)} ticked`}</strong>
          <p id={whyId} className="loomwright-quiet">
            {tooMany
              ? `One conversation takes at most ${MAX_SENT_DRAFTS}. Untick ${n - MAX_SENT_DRAFTS} and send them after.`
              : n === 1
                ? "The product owner checks it still matters and proposes. Nothing changes until you approve."
                : "The product owner checks each one still matters, merges repeats and proposes. Nothing changes until you approve."}
          </p>
          <FailureText failure={problem} className="loomwright-problem" testId="lw-req-drafts-problem" />
        </div>
        <div className="lw-req-dock-actions">
          <Button variant="ghost" onClick={onClear} disabled={busy}>
            Clear
          </Button>
          <Button variant="primary" loading={busy} disabled={tooMany} aria-describedby={whyId} onClick={press} data-testid="lw-req-drafts-send">
            {n === 1 ? "Turn into a requirement" : "Turn into requirements"}
          </Button>
        </div>
      </div>
    </div>
  );
}
