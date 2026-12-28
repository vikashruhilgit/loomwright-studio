// D203 (lq3, D57): the questions this project's Manager answered, in Insights: a record to read, not something to set.
// Newest first, a page at a time; the reason and each quote with its file are folded under the answer. The count is the
// kernel's count of all of them, never the length of what was read. Question, answer and quotes are untrusted text,
// rendered as React text only.
import { useId, useRef, useState } from "react";
import type { ManagerAnswer } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { safe } from "../settings/model";
import { readManagerAnswers, usePolledRead } from "./cockpit-api";
import { dayText, matchesSearch, searchTerms, timeText } from "./model";
import { Note, OldRead, Unread } from "./parts";
import type { TabProps } from "./ProjectTabs";
import type { FailedReply } from "../../components/Failure/ReadFailure";
import { Unreadable } from "./reads";

/** How many answers one read asks for. */
export const ANSWERS_PAGE = 20;
const ROUTE = "GET /loomwright/workspaces/:id/manager/answers";

/** Both lists as one, newest first, each answer once. */
function joined(a: readonly ManagerAnswer[], b: readonly ManagerAnswer[]): ManagerAnswer[] {
  const byId = new Map([...a, ...b].map((x) => [x.id, x]));
  return [...byId.values()].sort((x, y) => y.id - x.id);
}

export function ManagerAnswers({ api, workspace, pollMs, query = "" }: Pick<TabProps, "api" | "workspace" | "pollMs" | "query">) {
  const headId = useId();
  const polled = usePolledRead(`insights-answers:${workspace}`, () => readManagerAnswers(api, workspace, { limit: String(ANSWERS_PAGE) }), () => false, pollMs);
  const body = polled.read.lastOk;
  // What was shown before the newest read, plus the older pages the owner asked for. A newest page that shares nothing
  // with it (more than a page of answers since) would leave a hole between the two, so then the list starts over.
  const held = useRef<readonly ManagerAnswer[]>([]);
  const [, redraw] = useState(0);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<FailedReply | null>(null);
  if (body !== undefined) {
    const meets = body.answers.length < ANSWERS_PAGE || held.current.length === 0 || body.answers.some((a) => held.current.some((h) => h.id === a.id));
    held.current = meets ? joined(held.current, body.answers) : body.answers;
  }
  const all = held.current;
  const oldest = all.at(-1);
  const more = body?.total !== undefined && all.length < body.total;
  const older = async (): Promise<void> => {
    if (oldest === undefined) return;
    setBusy(true);
    setProblem(null);
    const reply = await readManagerAnswers(api, workspace, { limit: String(ANSWERS_PAGE), before: String(oldest.id) });
    setBusy(false);
    if (reply.kind === "ok") {
      held.current = joined(held.current, reply.body.answers);
      redraw((n) => n + 1);
    } else setProblem(reply);
  };
  const terms = searchTerms(query);
  const shown = all.filter((a) => matchesSearch(terms, a.question, a.answer, a.run_id, a.by, a.kind, a.reason));
  return (
    <section className="loomwright-machine" aria-labelledby={headId} data-testid="loomwright-answers">
      <header className="loomwright-machine-head">
        <h2 id={headId} className="loomwright-label">
          Questions the Manager answered
        </h2>
        {body === undefined || all.length === 0 ? null : (
          <span className="loomwright-quiet" data-testid="loomwright-answers-count">
            {body.total === undefined ? "newest first" : `${body.total}${body.first_at == null ? "" : ` since ${dayText(body.first_at)}`}, newest first`}
          </span>
        )}
      </header>
      {body === undefined ? (
        <Unread testId="loomwright-answers-state" polled={polled} reading="Reading the Manager's answers…" failed="Can't read the Manager's answers, so the count is not known." route={ROUTE} shape="rows" count={3} />
      ) : all.length === 0 ? (
        <Note testId="loomwright-answers-none">The Manager has answered no question in this project.</Note>
      ) : (
        <div className="loomwright-machine-list">
          <OldRead testId="loomwright-answers-old" route="GET /loomwright/workspaces/:id/manager/answers" polled={polled} words="Newer answers may be missing." />
          {shown.length === 0 ? <Note testId="loomwright-answers-no-match">{`None of the ${all.length} answers shown match.`}</Note> : null}
          {shown.map((a) => (
            <Answer key={a.id} answer={a} />
          ))}
          {more || problem !== null ? (
            <div className="loomwright-answers-more">
              {problem === null ? null : (
                <Unreadable latest={problem} route={ROUTE}>
                  {(why) => (
                    <p className="loomwright-problem" role="alert">
                      {`The older answers can't be read: ${why}.`}
                    </p>
                  )}
                </Unreadable>
              )}
              {more ? (
                <Button variant="ghost" size="row" loading={busy} onClick={() => void older()}>
                  Show older answers
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

function Answer({ answer }: { readonly answer: ManagerAnswer }) {
  return (
    <article className="loomwright-answered" data-testid="loomwright-answer" data-answer={answer.id}>
      <p className="loomwright-quiet">{`${timeText(answer.at)}, ${safe(answer.by)}, run ${safe(answer.run_id)}${answer.mode === "auto" ? ", auto mode" : ""}`}</p>
      <p>{safe(answer.question)}</p>
      <p>
        <Badge tone="ok">Answered</Badge> {safe(answer.answer)}
      </p>
      {answer.post_merge_validation === undefined ? null : (
        <p data-testid="loomwright-answer-follow-up">{`Check after the merge: ${safe(answer.post_merge_validation)}${answer.follow_up_task === undefined ? "" : ` (task ${answer.follow_up_task})`}`}</p>
      )}
      <details>
        <summary className="loomwright-quiet">Why, and the evidence it quoted</summary>
        {answer.reason === undefined ? null : <p data-testid="loomwright-answer-reason">{safe(answer.reason)}</p>}
        {answer.citations.map((c, i) => (
          <p key={i} className="loomwright-quiet" data-testid="loomwright-answer-citation">
            <span className="loomwright-mono">{safe(c.file)}</span>
            {`: "${safe(c.quote)}"`}
          </p>
        ))}
        {answer.kind === "run_stop_question" ? null : (
          <p className="loomwright-quiet">
            {"Loomwright's name for this kind: "}
            <span className="loomwright-mono">{safe(answer.kind)}</span>
          </p>
        )}
      </details>
    </article>
  );
}
