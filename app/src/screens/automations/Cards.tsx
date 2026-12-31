// The page's two cards: what a kind of start does (from its info icon), and what an idea would do before it is
// switched on. Both are dialogs with the shared focus rules: Escape and Close leave them, and focus goes back.
import { useId, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button } from "../../components/Button/Button";
import { useModalFocus } from "../../components/Dialog/useModalFocus";
import "../../components/Dialog/Dialog.css";
import { FailureLine } from "../../components/Failure/Failure";
import { SelectField, TextField } from "../../components/Input/Input";
import { tokenFigure } from "../playbooks/model";
import type { Notice } from "../playbooks/parts";
import { DAY_NAMES, cronOf, isTimed } from "./ideas";
import type { EventIdea, IdeaChoice, IdeaDays, SourceId, TimedIdea } from "./ideas";
import type { KindCard } from "./kinds";
import { cronWords } from "./rows";
import { SOURCES } from "./sources";
import type { SourceState } from "./sources";

function Sheet({ title, testId, onClose, children }: { readonly title: string; readonly testId: string; readonly onClose: () => void; readonly children: ReactNode }) {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  useModalFocus(panel, true, onClose);
  return createPortal(
    <div className="dialog-overlay" data-state="open">
      <div ref={panel} className="dialog-panel auto-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} data-wide="true" data-testid={testId}>
        <h2 className="dialog-title" id={titleId}>
          {title}
        </h2>
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function KindSheet({ kind, onTry, onIntegrations, onClose }: { readonly kind: KindCard; readonly onTry: (example: string) => void; readonly onIntegrations: () => void; readonly onClose: () => void }) {
  return (
    <Sheet title={kind.name} testId="automations-kind-card" onClose={onClose}>
      {kind.notYet === undefined ? null : <p className="auto-notyet">{kind.notYet}</p>}
      <p className="auto-quiet">{kind.what}</p>
      <div className="auto-example">
        <span className="auto-quiet">For example</span>
        <p>{kind.example}</p>
      </div>
      <h3 className="auto-sub">How to set it up</h3>
      <ol className="auto-steps">
        {kind.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <div className="auto-buttons">
        <Button variant="primary" onClick={() => onTry(kind.example)}>
          Try this example
        </Button>
        {kind.integrations ? (
          <Button variant="secondary" onClick={onIntegrations}>
            Open Integrations
          </Button>
        ) : null}
        <Button variant="ghost" kbd="Esc" onClick={onClose}>
          Close
        </Button>
      </div>
    </Sheet>
  );
}

const WHY_NOT: Readonly<Record<SourceState, string>> = {
  ready: "",
  not_connected: "connect it in Integrations first",
  not_allowed: "Wright isn't allowed to read it yet: allow it in Integrations",
  checking: "checking whether it is connected",
};

export interface IdeaSheetProps {
  readonly idea: TimedIdea | EventIdea;
  readonly sources: Readonly<Record<SourceId, SourceState>>;
  /** Whether the kernel has the start an event idea needs. */
  readonly canStart: boolean;
  /** Wright's own model, which the playbook gets; undefined when none is chosen or it isn't known. */
  readonly model: string | undefined;
  readonly offline: boolean;
  readonly busy: boolean;
  readonly notice: Notice | undefined;
  readonly onMake: (idea: TimedIdea, choice: IdeaChoice, cron: string, then: "switch-on" | "test") => void;
  readonly onAsk: (idea: TimedIdea | EventIdea, choice: IdeaChoice | undefined) => void;
  readonly onIntegrations: () => void;
  readonly onClose: () => void;
}

export function IdeaSheet(props: IdeaSheetProps) {
  return isTimed(props.idea) ? <TimedSheet {...props} idea={props.idea} /> : <EventSheet {...props} idea={props.idea} />;
}

function EventSheet({ idea, canStart, offline, onAsk, onClose }: IdeaSheetProps & { readonly idea: EventIdea }) {
  return (
    <Sheet title={idea.name} testId="automations-idea-card" onClose={onClose}>
      {canStart ? null : <p className="auto-notyet">{`${idea.notYet} You can switch this on once it can.`}</p>}
      <p className="auto-quiet">{idea.does}</p>
      {canStart ? <p>Wright needs to know which one you mean, so you set it up together in Chat. It is tested first, and it goes on when you say yes to the card.</p> : null}
      <div className="auto-buttons">
        {canStart ? (
          <Button variant="primary" disabled={offline} title={offline ? "Needs the kernel" : undefined} onClick={() => onAsk(idea, undefined)}>
            Ask Wright
          </Button>
        ) : null}
        <Button variant="ghost" kbd="Esc" onClick={onClose}>
          Close
        </Button>
      </div>
    </Sheet>
  );
}

function TimedSheet({ idea, sources, model, offline, busy, notice, onMake, onAsk, onIntegrations, onClose }: IdeaSheetProps & { readonly idea: TimedIdea }) {
  const [when, setWhen] = useState(idea.when);
  // What the owner changed; the rest follows what turns out to be connected while the card is open.
  const [ticked, setTicked] = useState<Readonly<Partial<Record<SourceId, boolean>>>>({});
  const [answer, setAnswer] = useState("");
  const [also, setAlso] = useState("");
  const [tried, setTried] = useState(false);
  const hintId = useId();

  const reads = idea.reads.filter((id) => sources[id] === "ready" && ticked[id] !== false);
  const cron = cronOf(when);
  const missing = idea.needsOneOf !== undefined && !idea.needsOneOf.some((id) => sources[id] === "ready");
  const choice: IdeaChoice = { when, reads, answer, also };
  const needsTick = idea.needsOneOf ?? idea.reads;
  const noTick = !reads.some((id) => needsTick.includes(id));
  const answerError = idea.asks !== undefined && answer.trim() === "" ? "Fill this in first." : undefined;
  const timeError = cron === undefined ? "Choose a time." : undefined;
  const ready = !missing && !noTick && answerError === undefined && timeError === undefined && model !== undefined && !offline && !busy;
  const why = offline
    ? "Studio can't reach the kernel, so nothing can be switched on now."
    : missing
      ? undefined
      : model === undefined
        ? "Choose Wright's model in Team first: this uses the same one."
        : noTick
          ? "Tick at least one thing it may read."
          : undefined;

  const make = (then: "switch-on" | "test"): void => {
    setTried(true);
    if (ready && cron !== undefined) onMake(idea, choice, cron, then);
  };
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    make("switch-on");
  };
  const words = cron === undefined ? undefined : cronWords(cron);

  return (
    <Sheet title={`Switch on “${idea.name}”?`} testId="automations-idea-card" onClose={onClose}>
      <form className="auto-form" onSubmit={submit}>
        <dl className="auto-facts">
          <dt>Does</dt>
          <dd>{idea.does}</dd>
          <dt>When</dt>
          <dd>
            <div className="auto-when">
              <SelectField label="Days" labelHidden value={when.days} onChange={(event) => setWhen({ ...when, days: event.target.value as IdeaDays })}>
                {Object.entries(DAY_NAMES).map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </SelectField>
              {"everyHours" in when ? (
                <SelectField label="How often" labelHidden value={String(when.everyHours)} onChange={(event) => setWhen({ days: when.days, everyHours: Number(event.target.value) })}>
                  {[1, 2, 5].map((n) => (
                    <option key={n} value={n}>
                      {n === 1 ? "each hour" : `every ${n} hours`}
                    </option>
                  ))}
                </SelectField>
              ) : (
                <TextField label="Time" labelHidden type="time" required value={when.time} error={timeError} onChange={(event) => setWhen({ days: when.days, time: event.target.value })} />
              )}
            </div>
            {"everyHours" in when && words !== undefined ? <span className="auto-quiet">{`${words.charAt(0).toUpperCase()}${words.slice(1)}. Each look uses tokens.`}</span> : null}
          </dd>
          <dt id={`${hintId}-reads`}>Reads</dt>
          <dd>
            <ul className="auto-reads" aria-labelledby={`${hintId}-reads`}>
              {idea.reads.map((id) => {
                const state = sources[id];
                return (
                  <li key={id}>
                    <label>
                      <input
                        type="checkbox"
                        className="dialog-checkbox"
                        checked={reads.includes(id)}
                        disabled={state !== "ready"}
                        aria-describedby={state === "ready" ? undefined : `${hintId}-${id}`}
                        onChange={(event) => setTicked({ ...ticked, [id]: event.target.checked })}
                      />
                      {SOURCES[id].name}
                    </label>
                    {state === "ready" ? null : (
                      <span className="auto-quiet" id={`${hintId}-${id}`}>
                        {WHY_NOT[state]}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </dd>
          <dt>Tokens</dt>
          <dd>{`Up to ${tokenFigure(idea.tokens)} a day, the test included. You can change this any time.`}</dd>
        </dl>
        {idea.asks === undefined ? null : (
          <TextField label={idea.asks.label} placeholder={idea.asks.placeholder} maxLength={500} value={answer} error={tried ? answerError : undefined} onChange={(event) => setAnswer(event.target.value)} />
        )}
        <TextField label="Anything else?" placeholder="For example: keep it to three lines" maxLength={1000} value={also} onChange={(event) => setAlso(event.target.value)} />
        <p className="auto-quiet">Wright tests it once first, which uses tokens. Then you get one card to approve, and it is on.</p>
        {why === undefined ? null : <p className="auto-notyet" role="status">{why}</p>}
        {notice === undefined ? null : (
          <FailureLine report={notice.report}>
            <p className="pb-notice" data-tone={notice.tone} role="alert">
              {notice.text}
            </p>
          </FailureLine>
        )}
        <div className="auto-buttons">
          {missing ? (
            <Button variant="primary" onClick={onIntegrations}>
              Open Integrations
            </Button>
          ) : (
            <>
              <Button variant="primary" type="submit" disabled={why !== undefined || busy}>
                {busy ? "Starting…" : "Switch on"}
              </Button>
              <Button variant="secondary" disabled={why !== undefined || busy} onClick={() => make("test")}>
                Test it first
              </Button>
            </>
          )}
          <Button variant="secondary" disabled={offline || busy} onClick={() => onAsk(idea, choice)}>
            Ask Wright
          </Button>
          <Button variant="ghost" kbd="Esc" onClick={onClose}>
            Close
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
