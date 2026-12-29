// A lane question answered where the lane is shown (2026-12-12, wave 3 of automate-2026-12-09-005520): the Lanes tab's
// Running now rows and the Queue tab's run card said "A question waits" with no way to answer it there. This puts the
// kernel-held lane question card (S5, payload `source: "lane-question"`) in place, as the Approvals screen draws it.
//
// - One source of truth: the card is the kernel's approval, read from the live store's shared `approvals` resource,
//   the same read the Approvals screen and Chat use. Answer sends the Approvals screen's own request
//   (`POST /approvals/:id/approve`, `decision: "once"`, `answers`, `notes`), and the kernel sends the answer to the lane
//   (`lane-card.ts`). Once a card is decided here, on Approvals, in Chat or by Loomwright's `lane-answer`, the feed's
//   `approval_*` event refetches the resource, and the card leaves every surface.
// - The form is the Approvals screen's `QuestionCard` (options, multi-select, the note); nothing here draws options.
// - Decline sends the Approvals screen's deny (`POST /approvals/:id/deny`): the lane keeps waiting, as the card's own
//   gate line says. The link opens that exact card on the Approvals screen.
// - Every value from the card is untrusted (a lane wrote it) and renders as React text through `QuestionCard`.
import { useRef, useState } from "react";
import type { Approval, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { liveStoreFor, useResource } from "../../store/react";
import { send } from "../loomwright/cockpit-api";
import { EMPTY_DRAFT, incompleteText, QuestionCard, laneQuestionOf, ownerQuestionsOf, questionBody, questionComplete } from "./QuestionCard";
import type { QuestionDraft } from "./QuestionCard";
import { CardAdvicePanel } from "./CardAdvice";
import { HelpHoldLine, useCardHelp } from "./HelpMeDecide";
import { useQuestionDraft } from "./question-drafts";
import { FailureText } from "../../components/Failure/Failure";
import { type Told, alreadyAnswered } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

/** The pending lane question cards of run `run` (and of lane `lane`, when given), oldest first. */
export function pendingLaneCards(approvals: readonly Approval[] | undefined, run: string, lane?: string): readonly Approval[] {
  return (approvals ?? [])
    .filter((a) => {
      if (a.status !== "pending" || ownerQuestionsOf(a) === undefined) return false;
      const q = laneQuestionOf(a);
      return q !== undefined && q.run === run && (lane === undefined || q.lane === lane);
    })
    .sort((x, y) => x.id - y.id);
}

/** The Approvals screen's link to one card (`#/approvals/<id>` selects it). */
export const approvalCardLink = (id: number): string => `#/approvals/${id}`;

/** One lane question card: the Approvals screen's `QuestionCard`, then Answer, Decline and a link to the card itself. */
export function LaneQuestionAnswer({ api, approval, onAnswered }: { readonly api: StudioBridge; readonly approval: Approval; readonly onAnswered?: () => void }) {
  const questions = ownerQuestionsOf(approval);
  const [draft, setDraft] = useQuestionDraft(approval.id);
  const [busy, setBusy] = useState<"answer" | "decline" | null>(null);
  const [problem, setProblem] = useState<Told | null>(null);
  // A second press while the first is on its way sends nothing (the Approvals screen's own guard).
  const inFlight = useRef(false);
  const help = useCardHelp(api, approval);
  if (questions === undefined) return null;
  const complete = questionComplete(questions, draft);
  // D169: `answer` is a draft sent in place of the form's (a click on the card's advice), `recommended` when it is the
  // card's one-click recommendation (the kernel checks it again).
  const decide = async (decision: "answer" | "decline", answer?: { readonly draft: QuestionDraft; readonly recommended: boolean }): Promise<void> => {
    if (inFlight.current) return;
    const sent = answer?.draft ?? draft;
    if (decision === "answer" && !questionComplete(questions, sent)) {
      setProblem({ text: incompleteText(questions, sent) });
      return;
    }
    inFlight.current = true;
    setBusy(decision);
    setProblem(null);
    const params = { id: approval.id };
    const reply =
      decision === "answer"
        ? await send<unknown>(api, { method: "POST", path: "/approvals/:id/approve", params, body: { decision: "once", ...questionBody(questions, sent), ...(answer?.recommended === true ? { recommended: true } : {}) } })
        : await send<unknown>(api, { method: "POST", path: "/approvals/:id/deny", params });
    inFlight.current = false;
    setBusy(null);
    if (reply.kind === "ok") {
      setDraft(EMPTY_DRAFT);
      liveStoreFor(api).refetch("approvals");
      onAnswered?.();
      return;
    }
    setProblem(replyFailed(reply, { action: decision === "answer" ? "Answer a question card" : "Decline a question card", request: decision === "answer" ? "POST /approvals/:id/approve" : "POST /approvals/:id/deny", undone: "nothing was sent", check: "Look at the card before you answer it again.", refused: (code, _status, body) => alreadyAnswered(code, body, true) }));
    // A card decided elsewhere meanwhile leaves on the next read.
    if (reply.kind === "refused" && reply.error === "approval_not_pending") liveStoreFor(api).refetch("approvals");
  };
  return (
    <div className="lane-question-answer" data-testid="lane-question-answer" data-approval={approval.id}>
      <CardAdvicePanel approval={approval} questions={questions} onSend={(d, recommended) => void decide("answer", { draft: d, recommended })} draft={draft} onDraft={setDraft} busy={busy === "answer"} disabled={busy !== null} help={help}>
        <QuestionCard approval={approval} questions={questions} draft={draft} onChange={setDraft} disabled={busy !== null} />
      </CardAdvicePanel>
      <div className="lane-question-answer-actions">
        <Button variant="primary" size="row" loading={busy === "answer"} disabled={!complete || busy === "decline"} onClick={() => void decide("answer")} data-testid="lane-question-answer-send">
          Answer
        </Button>
        <Button variant="danger" size="row" loading={busy === "decline"} disabled={busy === "answer"} onClick={() => void decide("decline")} data-testid="lane-question-answer-decline">
          Decline
        </Button>
        <a className="loomwright-link" href={approvalCardLink(approval.id)} data-testid="lane-question-answer-card">{`Open card #${approval.id} in Approvals`}</a>
        <FailureText failure={problem} className="loomwright-problem" testId="lane-question-answer-problem" />
      </div>
      <HelpHoldLine state={help} disabled={busy !== null} />
    </div>
  );
}

/**
 * Every pending lane question card of run `run` (of lane `lane`, when given), each answerable in place. Nothing while
 * none is pending or the approvals can't be read: the surface keeps its own words and link for that.
 */
export function LaneQuestionAnswers({ api, run, lane, onAnswered }: { readonly api: StudioBridge; readonly run: string; readonly lane?: string; readonly onAnswered?: () => void }) {
  const approvals = useResource("approvals", api);
  const cards = pendingLaneCards(approvals?.data?.approvals, run, lane);
  if (cards.length === 0) return null;
  return (
    <div className="lane-question-answers" data-testid="lane-question-answers">
      {cards.map((a) => (
        <LaneQuestionAnswer key={a.id} api={api} approval={a} {...(onAnswered === undefined ? {} : { onAnswered })} />
      ))}
    </div>
  );
}
