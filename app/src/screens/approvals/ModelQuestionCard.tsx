// The question which model reads the pages of a browser task (D230, D319), in Approvals and in the chat alike:
// docs/design/evidence/stop-and-model-cards/. The owner picks one and it starts, or it doesn't start. Nothing here approves
// anything else, and the task is an agent's own words, so it is a React text child.
import { useEffect, useId, useRef, useState } from "react";
import type { Approval, BrowserModelAnswerResponse, BrowserModelQuestion, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { FailureText } from "../../components/Failure/Failure";
import { failed } from "../../components/Failure/failure-log";
import { type Failure, alreadyAnswered } from "../../components/Failure/failure-model";
import { liveStoreFor } from "../../store/react";
import { modelNote, otherSentence } from "./model-question";
import { printable } from "./printable";
import "./model-question.css";

type Pressed = "start" | "keep" | "deny";

export function ModelQuestionForm({ api, approval: a, question: q, onAnswered }: { readonly api: StudioBridge; readonly approval: Approval; readonly question: BrowserModelQuestion; readonly onAnswered: (approval: Approval) => void }) {
  const group = useId();
  const [picked, setPicked] = useState(0);
  const [busy, setBusy] = useState<Pressed | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [closed, setClosed] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const [wish, saved] = q.models;
  const other = q.why === "other" && wish !== undefined && saved !== undefined;
  const chosen = q.models[picked] ?? q.models[0];

  const answer = async (pressed: Pressed, model: BrowserModelQuestion["models"][number] | null): Promise<void> => {
    if (busy !== null) return;
    setBusy(pressed);
    setFailure(null);
    const path = model === null ? "/approvals/:id/deny" : "/browser/model-questions/:id/answer";
    const result = await api.request<BrowserModelAnswerResponse>({ method: "POST", path, params: { id: a.id }, ...(model === null ? {} : { body: { model: model.model } }) }).catch(() => undefined);
    const store = liveStoreFor(api);
    store.refetch("approvals");
    if (!alive.current) return;
    setBusy(null);
    if (result?.ok === true) {
      onAnswered(model === null ? { ...a, status: "denied", decision: "deny", decided_by: "owner" } : { ...a, status: "approved", decision: "once", decided_by: "owner", model_picked: model.name });
      return;
    }
    const body = result !== undefined && !result.ok && "body" in result ? (result.body as { readonly error?: string; readonly message?: string }) : undefined;
    if (body?.error === "not_waiting" || body?.error === "approval_not_pending") {
      setClosed("This card no longer waits for an answer.");
      return;
    }
    setFailure(failed(result, { action: model === null ? "Leave a browser task" : "Start a browser task", request: `POST ${path}`, undone: "nothing was started", check: "Look at the card again before you press a second time.", refused: (code, _status, said) => alreadyAnswered(code, said, true) ?? (typeof said.message === "string" ? said.message : undefined) }));
  };

  return (
    <div className="model-question" data-testid="model-question">
      <p>
        Task: “{printable(q.task)}”
      </p>
      {other ? (
        <p>{otherSentence(q)}</p>
      ) : (
        <>
          <fieldset disabled={busy !== null || closed !== null}>
            <legend>Model for this task</legend>
            {q.models.map((m, i) => {
              const note = modelNote(m, q.agent);
              return (
                <label key={m.model}>
                  <input type="radio" name={group} checked={i === picked} onChange={() => setPicked(i)} aria-labelledby={`${group}-${i}`} {...(note === "" ? {} : { "aria-describedby": `${group}-${i}-note` })} />
                  <b id={`${group}-${i}`}>{printable(m.name)}</b>
                  {note === "" ? null : <span id={`${group}-${i}-note`}>{note}</span>}
                </label>
              );
            })}
          </fieldset>
          <p className="model-question-note">Nothing has started, and waiting costs nothing. Your answer is for this task only.</p>
        </>
      )}
      {closed !== null ? (
        <p role="status">{closed}</p>
      ) : (
        <div className="model-question-actions">
          {other ? (
            <>
              <Button variant="primary" loading={busy === "start"} disabled={busy !== null && busy !== "start"} onClick={() => void answer("start", wish)}>{`Use ${printable(wish.name)} this once`}</Button>
              <Button variant="secondary" loading={busy === "keep"} disabled={busy !== null && busy !== "keep"} onClick={() => void answer("keep", saved)}>{`Keep ${printable(saved.name)}`}</Button>
            </>
          ) : chosen === undefined ? null : (
            <Button variant="primary" loading={busy === "start"} disabled={busy !== null && busy !== "start"} onClick={() => void answer("start", chosen)}>{`Start with ${printable(chosen.name)}`}</Button>
          )}
          <Button variant={other ? "ghost" : "secondary"} loading={busy === "deny"} disabled={busy !== null && busy !== "deny"} onClick={() => void answer("deny", null)}>
            Don't start
          </Button>
        </div>
      )}
      {failure === null ? null : <FailureText failure={failure} className="model-question-failure" />}
    </div>
  );
}
