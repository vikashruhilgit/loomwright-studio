// D195: the drafts a conversation was started with, on its page: which published requirement each became, and one press
// that closes the covered ones. The kernel reads which requirement covers a draft from the published file and closes a
// draft with Loomwright's own command, one at a time, so this list says of each whether it closed.
import { useState } from "react";
import type { RequirementThreadDraft, StudioBridge } from "../../api/contract";
import { Badge, type BadgeTone } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { safe } from "../settings/model";
import { draftCount, plainTitle } from "./requirement-groups";
import { closeThreadDrafts } from "./requirements-api";
import { useKept } from "../../shell/navigation";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

type Closable = RequirementThreadDraft & { readonly became: string };

/** The drafts a press closes: the kernel's own rule (`closable`), which it applies again. */
export const closableDrafts = (drafts: readonly RequirementThreadDraft[]): readonly Closable[] => drafts.filter((d): d is Closable => d.became !== null && (d.state === "open" || d.state === "unpublished"));

const shortPath = (path: string): string => safe(path.replace(/^\.supervisor\/requirements\//, ""));

/** How one draft reads: its line and its badge. */
export function draftWords(d: RequirementThreadDraft): { readonly line: string | null; readonly badge: string; readonly tone: BadgeTone } {
  if (d.state === "gone") return { line: "Its file is no longer there", badge: "Gone", tone: "neutral" };
  if (d.state === "unknown") return { line: "Studio can't read this project's published files right now", badge: "Not known", tone: "neutral" };
  const became = d.became === null ? null : `${d.state === "open" ? "Covered by" : "Became"} ${shortPath(d.became)}`;
  if (d.state === "closed") return { line: became ?? "Closed, not by a requirement from this conversation", badge: "Closed", tone: "ok" };
  if (d.state === "unpublished") return { line: became, badge: "Not published", tone: "attention" };
  return { line: became, badge: d.became === null ? "Still a draft" : "To close", tone: d.became === null ? "neutral" : "accent" };
}

export function ThreadDrafts({ api, workspace, thread, drafts, closing, running, onSent }: { readonly api: StudioBridge; readonly workspace: number; readonly thread: number; readonly drafts: readonly RequirementThreadDraft[]; readonly closing: boolean; readonly running: boolean; readonly onSent: () => void }) {
  const can = closableDrafts(drafts);
  const left = drafts.filter((d) => d.state === "open" && d.became === null).length;
  const [open, setOpen] = useKept(`requirement-drafts:${workspace}:${thread}`, false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  if (drafts.length === 0) return null;
  const shown = open || can.length > 0 || closing;
  const press = (): void => {
    setBusy(true);
    setProblem(null);
    void closeThreadDrafts(api, thread, { drafts: can.map(({ path, became }) => ({ path, became })) }).then((r) => {
      setBusy(false);
      if (r.kind !== "ok") setProblem(replyFailed(r, { action: "Close drafts", request: "POST /loomwright/requirement-threads/:id/close-drafts", undone: "nothing was closed", check: "Look at the drafts before you press it again." }));
      onSent();
    });
  };
  // Closed here already and only their publish failed: the same press publishes them.
  const again = can.length > 0 && can.every((d) => d.state === "unpublished");
  const one = can.length === 1;
  const says = again
    ? `${one ? "One draft is" : `${can.length} drafts are`} closed here but not published yet.`
    : `${one ? "A published requirement covers one of these" : `Published requirements cover ${can.length} of these`}. Closing moves ${one ? "it" : "them"} to Done and abandoned, with a note of the requirement.`;
  const closed = drafts.filter((d) => d.state === "closed").length;
  return (
    <section className="lw-req-section lw-req-conv-files" aria-label="Drafts in this conversation" data-testid="lw-req-thread-drafts">
      <div className="lw-req-drafts-head">
        <h4 className="lw-req-heading">
          Drafts in this conversation
          <span className="lw-req-count">{drafts.length}</span>
        </h4>
        {closed === 0 ? null : <span className="loomwright-quiet">{`${closed} closed`}</span>}
        {can.length > 0 || closing ? null : (
          <Button size="row" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide" : "Show"}
          </Button>
        )}
      </div>
      {shown ? (
        <ul className="lw-req-files">
          {drafts.map((d) => {
            const { line, badge, tone } = draftWords(d);
            return (
              <li key={d.path} className="lw-req-file" data-testid="lw-req-thread-draft" data-path={d.path} data-state={d.state}>
                <div className="lw-req-file-row">
                  <div className="lw-req-row-text">
                    <span className="lw-req-file-title" title={safe(d.path)}>
                      {safe(plainTitle(d.title))}
                    </span>
                    {line === null ? null : <span className="lw-req-why">{line}</span>}
                    {d.problem === null || closing ? null : <span className="lw-req-why loomwright-problem">{d.state === "unpublished" ? `Closed here, but not published: ${safe(d.problem.replace(/^closed here, but not published: /, ""))}` : `Not closed: ${safe(d.problem)}`}</span>}
                  </div>
                  <div className="lw-req-file-state">
                    <Badge tone={tone}>{badge}</Badge>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
      {can.length === 0 && !closing ? (
        left === 0 ? null : <p className="lw-req-fine">A draft can be closed here once a published requirement names it. Until then it stays under Drafts to decide.</p>
      ) : (
        <div className="lw-req-drafts-close">
          <p className="loomwright-quiet" role="status">
            {closing ? "Closing the drafts, one at a time…" : `${says}${left === 0 ? "" : ` The other ${left === 1 ? "one stays a draft" : `${left} stay drafts`}.`}`}
          </p>
          <Button variant="primary" loading={busy || closing} disabled={running || can.length === 0} title={running ? "Wait until the product owner has answered" : undefined} onClick={press} data-testid="lw-req-close-drafts">
            {again ? "Publish again" : `Close ${draftCount(can.length)}`}
          </Button>
        </div>
      )}
      <FailureText failure={problem} className="loomwright-problem" testId="lw-req-close-drafts-problem" />
    </section>
  );
}
