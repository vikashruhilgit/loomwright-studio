// D120: under a question card, the owner's two ways to stop answering a routine kind by hand, each one click to undo.
//
//   Standing answer   "Always answer <kind> with <option>": the kernel answers every later card of that kind in this
//                     project (or only this playbook's runs) with it, as the owner's own answer, before the Manager is
//                     woken (`POST /approvals/:id/standing-answer`; undo `POST /standing-answers/:id/revoke`). The
//                     kernel says per option whether it may be standing; an option it refuses (owner-only, one that
//                     stops, drops or discards work, one that waives or dismisses) is listed with the kernel's reason
//                     and can't be picked, never hidden.
//   The Manager       "Let the Manager answer <kind>": the kind is added to the project's allowed kinds (D57, the same
//                     owner route as Manager and questions, `PUT …/manager/questions`). Only a kind Loomwright lets a policy
//                     answer can be added; in auto mode (D65) the Manager answers every kind already, and the panel says so.
//
// Nothing is made standing or routed unless the owner presses the button. Every value from the card or the kernel is
// untrusted text and goes through `printable`.
import { useCallback, useEffect, useState } from "react";
import type { Approval, CardStandingResponse, ProjectQuestionSettingsResponse, StandingAnswerResponse, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { readQuestionSettings, replyProblem, saveQuestionSettings, send } from "../loomwright/cockpit-api";
import type { Reply } from "../schedules/model";
import { printable } from "./printable";
import type { OwnerQuestion, QuestionDraft } from "./QuestionCard";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

const problemOf = (reply: Exclude<Reply<unknown>, { readonly kind: "ok" }>, request: string): string =>
  reply.kind === "refused" ? printable(reply.message ?? reply.error) : printable(replyProblem(request, reply));

export interface StandingAnswerPanelProps {
  readonly api: StudioBridge;
  readonly approval: Approval;
  readonly questions: readonly OwnerQuestion[];
  /** The owner's picks so far on a pending card: the option offered first. */
  readonly draft: QuestionDraft;
}

export function StandingAnswerPanel({ api, approval: a, questions, draft }: StandingAnswerPanelProps) {
  const [card, setCard] = useState<CardStandingResponse | undefined>(undefined);
  const [settings, setSettings] = useState<ProjectQuestionSettingsResponse | undefined>(undefined);
  const [readProblem, setReadProblem] = useState<string | null>(null);
  const reload = useCallback(async (): Promise<void> => {
    const reply = await send<CardStandingResponse>(api, { method: "GET", path: "/approvals/:id/standing-answer", params: { id: a.id } });
    if (reply.kind !== "ok") {
      setReadProblem(problemOf(reply, "GET /approvals/:id/standing-answer"));
      return;
    }
    setReadProblem(null);
    setCard(reply.body);
    if (reply.body.workspace_id !== null) {
      const s = await readQuestionSettings(api, reply.body.workspace_id);
      if (s.kind === "ok") setSettings(s.body);
    }
  }, [api, a.id]);
  useEffect(() => {
    void reload();
  }, [reload]);
  if (readProblem !== null) return <p className="approvals-well-note" data-testid="standing-read-problem">{`Standing answers can't be read: ${readProblem}`}</p>;
  // A card of no saved project (a chat question, a playbook outside Loomwright) has no project to answer for.
  if (card === undefined || card.workspace_id === null) return null;
  return (
    <section className="approvals-merge" data-testid="standing-panel" aria-label="Answer this kind the same way every time">
      {questions.map((q, i) => {
        const row = card.questions[i];
        if (row === undefined || q.multiSelect || row.kind === "") return null;
        return (
          <StandingRow
            key={q.question}
            api={api}
            approvalId={a.id}
            index={i}
            kind={row.kind}
            row={row}
            playbook={card.playbook}
            preferred={a.status === "pending" ? (draft.picks[q.question]?.[0] ?? undefined) : typeof a.answers?.[q.question] === "string" ? (a.answers[q.question] as string) : undefined}
            settings={settings}
            workspaceId={card.workspace_id as number}
            onChanged={() => void reload()}
          />
        );
      })}
    </section>
  );
}

interface StandingRowProps {
  readonly api: StudioBridge;
  readonly approvalId: number;
  readonly index: number;
  readonly kind: string;
  readonly row: CardStandingResponse["questions"][number];
  readonly playbook: number | null;
  readonly preferred: string | undefined;
  readonly settings: ProjectQuestionSettingsResponse | undefined;
  readonly workspaceId: number;
  readonly onChanged: () => void;
}

function StandingRow({ api, approvalId, index, kind, row, playbook, preferred, settings, workspaceId, onChanged }: StandingRowProps) {
  const allowed = row.options.filter((o) => o.allowed);
  const refused = row.options.filter((o) => !o.allowed);
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<string | undefined>(undefined);
  const [scope, setScope] = useState<"project" | "playbook">("project");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const k = printable(kind);
  const chosen = pick ?? (allowed.some((o) => o.label === preferred) ? preferred : allowed[0]?.label);

  const make = async (): Promise<void> => {
    if (chosen === undefined) return;
    setBusy(true);
    setProblem(null);
    const reply = await send<StandingAnswerResponse>(api, { method: "POST", path: "/approvals/:id/standing-answer", params: { id: approvalId }, body: { answer: chosen, question: index, scope } });
    setBusy(false);
    if (reply.kind !== "ok") return setProblem(replyFailed(reply, { action: "Make a standing answer", request: "POST /approvals/:id/standing-answer", undone: "nothing was changed", check: "Look at the line here before you press it again." }));
    setOpen(false);
    setDone(`Done. Studio now answers ${k} with “${printable(reply.body.standing_answer.answer)}” for you${reply.body.standing_answer.playbook === null ? " in this project" : " in this playbook's runs"}, this card too if it's still waiting.`);
    onChanged();
  };
  const undo = async (id: number): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const reply = await send<StandingAnswerResponse>(api, { method: "POST", path: "/standing-answers/:id/revoke", params: { id } });
    setBusy(false);
    if (reply.kind !== "ok") return setProblem(replyFailed(reply, { action: "Revoke a standing answer", request: "POST /standing-answers/:id/revoke", undone: "nothing was changed", check: "Look at the line here before you press it again." }));
    setDone(`Undone. ${k} comes to you (or the Manager) again; cards it already answered stay answered.`);
    onChanged();
  };

  return (
    <div className="approvals-question" data-testid="standing-row" data-kind={kind}>
      {row.live !== null ? (
        <p className="approvals-merge-text" data-testid="standing-live">
          <strong>Standing answer:</strong> {`Studio answers ${k} with “${printable(row.live.answer)}” for you${row.live.playbook === null ? " in this project" : " in this playbook's runs"}. `}
          <Button size="row" variant="ghost" loading={busy} onClick={() => void undo((row.live as { id: number }).id)} data-testid="standing-undo">
            Undo
          </Button>
        </p>
      ) : allowed.length === 0 ? (
        <p className="approvals-well-note" data-testid="standing-none">{`${k} can't have a standing answer: you choose each of its options on every card.`}</p>
      ) : !open ? (
        <Button size="row" variant="ghost" className="approvals-line-button" onClick={() => setOpen(true)} data-testid="standing-open">
          {`Always answer ${k} this way…`}
        </Button>
      ) : (
        <fieldset className="approvals-question" data-testid="standing-form" disabled={busy}>
          <legend className="approvals-label">{`Always answer ${k} with`}</legend>
          {allowed.map((o) => (
            <label key={o.label} className="approvals-merge-text" style={{ display: "flex", gap: "var(--space-2, 8px)" }}>
              <input type="radio" name={`standing-${approvalId}-${index}`} checked={chosen === o.label} onChange={() => setPick(o.label)} data-testid="standing-option" />
              <span>{printable(o.label)}</span>
            </label>
          ))}
          {refused.map((o) => (
            <p key={o.label} className="approvals-well-note" data-testid="standing-refused">
              {`${printable(o.label)}: never standing. ${"message" in o ? printable(o.message) : ""}`}
            </p>
          ))}
          {playbook === null ? null : (
            <div style={{ display: "flex", gap: "var(--space-3, 12px)" }}>
              <label className="approvals-merge-text">
                <input type="radio" name={`standing-scope-${approvalId}-${index}`} checked={scope === "project"} onChange={() => setScope("project")} /> Every run of this project
              </label>
              <label className="approvals-merge-text">
                <input type="radio" name={`standing-scope-${approvalId}-${index}`} checked={scope === "playbook"} onChange={() => setScope("playbook")} data-testid="standing-scope-playbook" /> Only this playbook's runs
              </label>
            </div>
          )}
          <p className="approvals-well-note">{`From now on Studio answers ${k} with your choice as your own answer, before the Manager is asked. Each card it answers shows "Answered by your standing answer". Undo it here or in the project's Settings.`}</p>
          <span style={{ display: "flex", gap: "var(--space-2, 8px)" }}>
            <Button size="row" variant="primary" loading={busy} disabled={chosen === undefined} onClick={() => void make()} data-testid="standing-make">
              Make standing
            </Button>
            <Button size="row" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </span>
        </fieldset>
      )}
      <ManagerRoute api={api} kind={kind} settings={settings} workspaceId={workspaceId} onChanged={onChanged} />
      <FailureText failure={problem} className="approvals-well-note" testId="standing-problem" />
      {done === null ? null : (
        <p className="approvals-well-note" role="status" data-testid="standing-done">
          {done}
        </p>
      )}
    </div>
  );
}

/** D57 from the card: add the kind to the Manager's allowed kinds, or say why it can't be. */
function ManagerRoute({ api, kind, settings, workspaceId, onChanged }: { readonly api: StudioBridge; readonly kind: string; readonly settings: ProjectQuestionSettingsResponse | undefined; readonly workspaceId: number; readonly onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  if (settings === undefined) return null;
  const k = printable(kind);
  if (settings.auto_mode === true) return <p className="approvals-well-note" data-testid="standing-manager-auto">{`Your Manager answers ${k} already: auto mode is on for this project.`}</p>;
  const allowed = settings.allowed_kinds.map((x) => x.kind);
  const save = async (next: readonly string[]): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const reply = await saveQuestionSettings(api, workspaceId, { allowed_kinds: [...next], ...(settings.auto_mode === undefined ? {} : { auto_mode: false }) });
    setBusy(false);
    if (reply.kind !== "ok") setProblem(replyFailed(reply, { action: "Save which questions the Manager answers", request: "PUT /loomwright/workspaces/:id/manager/questions", undone: "nothing was changed", check: "Look at the line here before you press it again." }));
    else onChanged();
  };
  if (allowed.includes(kind)) {
    return (
      <div className="approvals-well-note" data-testid="standing-manager-allowed">
        {`Your Manager may answer ${k} (allowed kinds). `}
        <Button size="row" variant="ghost" loading={busy} onClick={() => void save(allowed.filter((x) => x !== kind))} data-testid="standing-manager-remove">
          Stop that
        </Button>
        <FailureText failure={problem} />
      </div>
    );
  }
  if (!settings.selectable.includes(kind)) {
    return <p className="approvals-well-note" data-testid="standing-manager-locked">{`Loomwright lets no policy answer ${k}, so only auto mode lets the Manager answer it (Manager and questions, in Settings).`}</p>;
  }
  return (
    <div className="approvals-well-note">
      <Button size="row" variant="ghost" className="approvals-line-button" loading={busy} onClick={() => void save([...allowed, kind])} data-testid="standing-manager-add">
        {`Let the Manager answer ${k}`}
      </Button>
      <FailureText failure={problem} />
    </div>
  );
}
