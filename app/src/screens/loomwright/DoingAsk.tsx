// "Ask about these results" (D287): the owner picks a model, can read exactly what will be sent, and presses. Nothing is
// asked by itself. The answer is that model's opinion, drawn as plain text beside the figures it rests on.
//
// "Send to product owner" opens the new-requirement form of Loomwright's own project with the words filled in. It sends
// nothing and starts nothing: the owner reads, edits and presses Start there.
import { useEffect, useId, useRef, useState } from "react";
import type { LoomwrightDoingAsk, LoomwrightDoingAskResponse, LoomwrightDoingFeature, LoomwrightDoingFinding, LoomwrightDoingProject, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { FailureLine } from "../../components/Failure/Failure";
import type { Told } from "../../components/Failure/failure-model";
import { countText } from "../../components/format";
import { readDraft, useDraft, writeDraft } from "../../shell/navigation";
import { replyFailed } from "../schedules/model";
import { safe } from "../settings/model";
import { PickField, modelOptions, useDetectedModels } from "../team/pickers";
import { type PolledRead, startDoingAsk, stopDoingAsk } from "./cockpit-api";
import { featureName } from "./doing-model";
import { timeText } from "./model";
import { Fold, Note } from "./parts";
import { MAX_REQUIREMENT_TEXT } from "./RequirementPreview";
import { Unreadable } from "./reads";
import { findingLink } from "./route";

// ---- Sending to the product owner -------------------------------------------------------------------------------------------

/** Loomwright's own project, where a finding about it becomes a requirement: the one on show, else the first Studio can open. */
export function loomwrightProject(projects: readonly LoomwrightDoingProject[], shown: number | null): number | null {
  const own = projects.filter((p) => p.is_loomwright && p.problem !== "workspace_unavailable");
  return (own.find((p) => p.workspace_id === shown) ?? own[0])?.workspace_id ?? null;
}

/** The draft that holds a finding's words, as `finding` names it in the address. */
export const findingDraft = (workspace: number, finding: string): string => `finding:${workspace}:${finding}`;

const list = (figures: readonly string[]): string => figures.map((f) => `- ${f}`).join("\n");

export function findingText(f: LoomwrightDoingFinding, model: string, at: string): string {
  const rest = f.figures.length === 0 ? "It names no figure, so it is a guess." : `The figures it rests on, from Loomwright's reports:\n${list(f.figures)}`;
  return [f.finding, f.why, `This is ${model}'s opinion, ${timeText(at)}, on how Loomwright is doing.`, rest].filter((t) => t !== "").join("\n\n").slice(0, MAX_REQUIREMENT_TEXT);
}

export function featureText(feature: LoomwrightDoingFeature, figures: readonly string[]): string {
  return `Look at Loomwright's "${featureName(feature)}" and how to make it more useful.\n\nWhat Loomwright's reports say:\n${list(figures)}`.slice(0, MAX_REQUIREMENT_TEXT);
}

/** Opens the form with `text` in it. Coming back to the same finding keeps what the owner wrote there. */
export function SendToProductOwner({ to, finding, text, about }: { readonly to: number | null; readonly finding: string; readonly text: string; readonly about: string }) {
  if (to === null) return null;
  return (
    <a className="loomwright-link" href={findingLink(to, finding)} aria-label={`Send to product owner: ${about}`} onClick={() => writeDraft(findingDraft(to, finding), text)} data-testid="doing-send">
      Send to product owner
    </a>
  );
}

// ---- The box ----------------------------------------------------------------------------------------------------------------

const WHY_ENDED: Readonly<Record<string, string>> = {
  took_too_long: "It took too long, so Studio stopped it.",
  unreadable_answer: "Its answer wasn't in the form Studio asked for, so there is nothing to show.",
  studio_stopped: "Studio stopped while it was answering.",
};
const endedText = (a: LoomwrightDoingAsk): string => (a.status === "stopped" ? "You stopped it." : (WHY_ENDED[a.outcome ?? ""] ?? "It ended without an answer."));

export interface DoingAskProps {
  readonly api: StudioBridge;
  readonly project: number | null;
  readonly projects: readonly LoomwrightDoingProject[];
  readonly ask: PolledRead<LoomwrightDoingAskResponse>;
}

export function DoingAsk({ api, project, projects, ask }: DoingAskProps) {
  const id = useId();
  const models = useDetectedModels(api);
  const [model, setModel] = useDraft("doing:ask:model", "");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Told | undefined>(undefined);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const state = ask.read.lastOk;
  const { latest } = ask.read;
  const nameOf = (value: string): string => {
    const known = models?.find((m) => m.value === value || m.resolved === value)?.display_name;
    return safe(known === undefined || known === "" ? value : known);
  };
  const to = loomwrightProject(projects, project);

  const press = async (what: "start" | "stop"): Promise<void> => {
    if (busy || state === undefined) return;
    if (what === "start" && (state.sends === null || model.trim() === "")) return;
    setBusy(true);
    setFailed(undefined);
    const reply = what === "start" ? await startDoingAsk(api, { workspace: project, model: model.trim(), digest: state.sends?.digest ?? "" }) : await stopDoingAsk(api);
    if (!mounted.current) return;
    setBusy(false);
    if (reply.kind !== "ok")
      setFailed(
        what === "start"
          ? replyFailed(reply, { action: "Ask a model for its view", request: "POST /loomwright/doing/ask", undone: "nothing was sent", check: "Look here for an answer before you press it again." })
          : replyFailed(reply, { action: "Stop the model", request: "POST /loomwright/doing/ask/stop", undone: "it is still answering", check: "Look here again in a moment." }),
      );
    ask.reload();
  };

  const opinion = state?.opinion ?? null;
  const ended = state?.failed ?? null;
  return (
    <section className="doing-card doing-ask" aria-labelledby={id} data-testid="doing-ask">
      <h3 id={id}>Ask about these results</h3>
      {state === undefined ? (
        latest === undefined || latest.kind === "ok" ? null : <Unreadable latest={latest} route="GET /loomwright/doing/ask">{(why) => <Note testId="doing-ask-unreadable">{`This can't be read: ${why}.`}</Note>}</Unreadable>
      ) : (
        <>
          {state.running !== null ? (
            <div className="doing-ask-row" role="status" data-testid="doing-ask-running">
              <span>{state.running.here ? `${nameOf(state.running.model)} is reading the figures…` : `${nameOf(state.running.model)} is answering for another choice of projects.`}</span>
              <Button loading={busy} onClick={() => void press("stop")} data-testid="doing-ask-stop">
                Stop
              </Button>
            </div>
          ) : state.sends === null ? (
            <Note testId="doing-ask-none">There are no figures to ask about yet.</Note>
          ) : (
            <form
              className="doing-ask-row"
              onSubmit={(e) => {
                e.preventDefault();
                void press("start");
              }}
            >
              <PickField label="Model" value={model} onChange={setModel} options={modelOptions(models ?? [])} blank="Pick a model" testId="doing-ask-model" />
              <Button type="submit" variant="primary" loading={busy} disabled={model.trim() === ""} data-testid="doing-ask-start">
                Ask for its view
              </Button>
            </form>
          )}
          <p className="loomwright-quiet">Gets the figures on this page and can't change anything. Uses tokens.</p>
          {state.sends === null ? null : (
            <Fold title="What will be sent" note={`${state.sends.figures.length} ${state.sends.figures.length === 1 ? "figure" : "figures"}`} testId="doing-ask-sends">
              <pre className="doing-ask-text" tabIndex={0} aria-label="What will be sent">
                {state.sends.text.split("\n").map(safe).join("\n")}
              </pre>
            </Fold>
          )}
        </>
      )}
      {failed === undefined ? null : (
        <FailureLine report={failed.report}>
          <p className="loomwright-problem" role="alert" data-testid="doing-ask-problem">
            {failed.text}
          </p>
        </FailureLine>
      )}
      {ended === null ? null : <Note testId="doing-ask-ended">{`${nameOf(ended.model)}, ${timeText(ended.started_at)}: ${endedText(ended)}`}</Note>}
      {opinion === null ? null : <Opinion opinion={opinion} name={nameOf(opinion.model)} to={to} />}
    </section>
  );
}

function Opinion({ opinion, name, to }: { readonly opinion: LoomwrightDoingAsk; readonly name: string; readonly to: number | null }) {
  const id = useId();
  const at = opinion.ended_at ?? opinion.started_at;
  return (
    <div className="doing-opinion" role="group" aria-labelledby={id} data-testid="doing-opinion">
      <p id={id} className="loomwright-quiet">
        {`${name}'s opinion, ${timeText(at)}`}
        {opinion.tokens === null ? null : ` · ${countText(opinion.tokens)} tokens`}
      </p>
      {opinion.figures_changed ? <Note testId="doing-opinion-old">The figures have changed since it answered.</Note> : null}
      {opinion.findings.length === 0 ? (
        <p>It had nothing to point out.</p>
      ) : (
        <ul>
          {opinion.findings.map((f, i) => (
            <li key={i} data-testid="doing-finding">
              <strong>{safe(f.finding)}</strong>
              {f.why === "" ? null : <p>{safe(f.why)}</p>}
              {f.figures.length === 0 ? (
                <p className="loomwright-quiet">A guess: it names no figure.</p>
              ) : (
                <div className="loomwright-quiet">
                  Based on
                  <ul className="doing-based-on">
                    {f.figures.map((figure) => (
                      <li key={figure}>{safe(figure)}</li>
                    ))}
                  </ul>
                </div>
              )}
              <SendToProductOwner to={to} finding={`ask-${opinion.id}-${i + 1}`} text={findingText(f, name, at)} about={safe(f.finding)} />
            </li>
          ))}
        </ul>
      )}
      {to === null && opinion.findings.length > 0 ? <Note testId="doing-no-loomwright">To send a finding to the product owner, save Loomwright's own project in Studio first.</Note> : null}
    </div>
  );
}
