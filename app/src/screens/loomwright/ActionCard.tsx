// One cockpit action as a card (lc-3, AC4–AC6): its name and plain description from the contract (a guarded action
// with none shows its `refuses` line), an effect badge ("Reads only" / "Changes this checkout" / "Pushes or opens PRs";
// `outward` when nothing says), what it will change for the current args (the kernel's `changes` sentence, the same
// one its Ask approval card shows, plus the args; no dry run), its Manual / Ask / Auto control, its last run, and
// why it is unavailable when it is (its forced-Manual reason in words, or single drain naming the live run).
//
// Writes: a mode change is `PUT /loomwright/workspaces/:id/modes {action, mode}` and nothing else; a change to Auto on
// an `outward` (or undeclared) action asks once first, and Cancel writes nothing. Run is
// `POST …/actions/:action/start`: the owner's Run starts it (in Manual too: the press is the consent); a forced-Manual answer shows the kernel's step, with one field per non-secret
// input; in Ask the card links to its approval card; in Auto the run starts at once. In Ask and Auto the run is read
// again (`GET /loomwright/action-runs/:id`) while it is `running` or `awaiting_approval`, and its progress and outcome
// show on the card. The mode is the kernel's: Studio never decides it, and every card comes from the workspace read's
// `actions` alone, so an action only the contract names is a card too (Manual until the owner says otherwise).
//
// Every contract and kernel string (description, refuses, changes, step, outcome, message) renders as a React text
// child; no link is built from one. The only links are Studio routes built from numeric ids.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { LoomwrightActionMode, LoomwrightActionRun, LoomwrightActionStartBody, LoomwrightCatalogueEntry, LoomwrightForcedManual, StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { Dialog } from "../../components/Dialog/Dialog";
import { SelectField, TextField } from "../../components/Input/Input";
import { approvalHash } from "../menubar/links";
import { isRecord, safe } from "../settings/model";
import { readActionRun, setMode, startAction } from "./cockpit-api";
import { workspaceLink } from "./route";
import {
  type ChangeRow,
  MODES,
  MODE_WORDS,
  SECRET_INPUT_WORDS,
  changeText,
  effectOf,
  effectWords,
  effectiveMode,
  forcedManualWords,
  handledByWords,
  moduleSeed,
  moduleStartWords,
  reportTab,
  timeText,
  unavailableWords,
  wordsOf,
} from "./model";
import { navigation, useKept } from "../../shell/navigation";
import { FailureLine, FailureText } from "../../components/Failure/Failure";
import { type FailedStep, type Failure, safeWords } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

/** What a start answered, as a card shows it. */
export type StartOutcome =
  | { readonly kind: "manual"; readonly step: string; readonly inputs: readonly string[]; readonly forced: LoomwrightForcedManual | null }
  | { readonly kind: "run"; readonly mode: "ask" | "auto"; readonly run: LoomwrightActionRun }
  | { readonly kind: "refused" | "failed"; readonly failure: Failure };

const START: FailedStep = { action: "Start an action", request: "POST /loomwright/workspaces/:id/actions/:action/start", undone: "nothing was started", check: "Look at its last run before you start it again." };

/** A run that a later read will change. */
const LIVE_STATUSES: ReadonlySet<string> = new Set(["running", "awaiting_approval"]);

export const RUN_STATUS_WORDS: Readonly<Record<string, string>> = Object.freeze({
  awaiting_approval: "Waiting for your approval",
  running: "Running",
  done: "Done",
  failed: "Failed",
  denied: "Denied",
  refused: "Refused before anything ran",
  inert: "Not run: the contract no longer lists it",
});

const statusWords = (status: string): string => RUN_STATUS_WORDS[status] ?? safe(status);

/**
 * D136: a page start's outcome, once the kernel settled it from its session, in words: `started: run session N …` reads
 * "The run started (session N)", and `start_failed: <code>: <why>` reads "It did not start: <why>" (the code stays in
 * the kernel's record). D170: `added: <words>` (the start joined the live run) and `already: <words>` (its items were all in it already) read as their words. Any other outcome is
 * shown as the kernel wrote it. Pure.
 */
export function runOutcomeWords(outcome: string): string {
  const started = /^started: run session (\d+)\b/.exec(outcome);
  if (started !== null) return `The run started (session ${started[1] as string}).`;
  const failed = /^start_failed: [a-z_]+: (.+)$/s.exec(outcome);
  if (failed !== null) return `It did not start: ${safe(failed[1] as string)} The notification says what to do next.`;
  // D170: a start that joined the checkout's live run says what it added, in the kernel's plain words.
  if (outcome.startsWith("added: ")) return safe(outcome.slice("added: ".length));
  if (outcome.startsWith("already: ")) return safe(outcome.slice("already: ".length));
  return safe(outcome);
}

/** D293: the kernel's sentence on what a plan start left out and where it is, or undefined when it took every item. Pure. */
export function leftOutOf(run: { readonly args?: string | null }): string | undefined {
  try {
    const envelope = JSON.parse(run.args ?? "null") as { readonly left_out?: unknown } | null;
    return typeof envelope?.left_out === "string" && envelope.left_out !== "" ? safe(envelope.left_out) : undefined;
  } catch {
    return undefined;
  }
}

/** `words` with what the start left out after it (D293). Pure. */
export function withLeftOut(run: Pick<LoomwrightActionRun, "args">, words: string): string {
  const left = leftOutOf(run);
  return left === undefined ? words : `${words.replace(/([^.…])$/, "$1.")} ${left}`;
}

/**
 * Start an action and follow its run: `start(body)` sends one `POST …/start`, and while the run is `running` or
 * `awaiting_approval` it is read again every `pollMs`. `onEnded` is called once the run settles, so the page can
 * read the workspace again (its last run, single drain).
 */
export function useActionStart(api: StudioBridge, workspace: number, action: string, pollMs: number, onEnded: () => void) {
  const [outcome, setOutcome] = useState<StartOutcome | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  // Each read of a live run bumps this, so the next read is scheduled even when the status did not change.
  const [polls, setPolls] = useState(0);
  const inflight = useRef(false);
  const mounted = useRef(true);
  const ended = useRef(onEnded);
  ended.current = onEnded;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const start = useCallback(
    async (body: LoomwrightActionStartBody): Promise<void> => {
      // One start per press: a second press while one is in flight sends nothing.
      if (inflight.current) return;
      inflight.current = true;
      setBusy(true);
      try {
        const reply = await startAction(api, workspace, action, body);
        if (!mounted.current) return;
        if (reply.kind === "ok") {
          const answer = reply.body;
          if (answer.mode === "manual") setOutcome({ kind: "manual", step: safe(answer.step), inputs: answer.inputs.map(safe), forced: answer.forced_manual });
          else {
            setOutcome({ kind: "run", mode: answer.mode, run: answer.run });
            if (!LIVE_STATUSES.has(answer.run.status)) ended.current();
          }
          return;
        }
        if (reply.kind === "refused") {
          const refusedRun = isRecord(reply.body) && isRecord(reply.body.refused) ? reply.body.refused : undefined;
          const words = refusedRun !== undefined && typeof refusedRun.outcome === "string" ? `Refused: ${safe(reply.message ?? reply.error)} (${safeWords(refusedRun.outcome)})` : undefined;
          setOutcome({ kind: "refused", failure: replyFailed(reply, { ...START, refused: () => words }) });
          ended.current();
          return;
        }
        setOutcome({ kind: "failed", failure: replyFailed(reply, START) });
      } finally {
        inflight.current = false;
        if (mounted.current) setBusy(false);
      }
    },
    [api, workspace, action],
  );

  const runId = outcome?.kind === "run" ? outcome.run.id : null;
  const runStatus = outcome?.kind === "run" ? outcome.run.status : null;
  useEffect(() => {
    if (runId === null || runStatus === null || !LIVE_STATUSES.has(runStatus)) return;
    let live = true;
    const timer = setTimeout(() => {
      void (async () => {
        const reply = await readActionRun(api, runId);
        if (!live || !mounted.current) return;
        if (reply.kind === "ok") {
          setOutcome((prev) => (prev?.kind === "run" && prev.run.id === runId ? { ...prev, run: reply.body.run } : prev));
          if (!LIVE_STATUSES.has(reply.body.run.status)) ended.current();
        }
        setPolls((n) => n + 1);
      })();
    }, pollMs);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, runId, runStatus, pollMs, polls]);

  return { outcome, busy, start };
}

/** A run's id, status, outcome and the links it has: its approval card in Ask, the Sessions screen when it has a session. */
function RunLine({ run, mode }: { readonly run: LoomwrightActionRun; readonly mode: "ask" | "auto" | null }) {
  return (
    <span className="loomwright-run-line">
      <span data-testid="loomwright-run-status">{`Run ${run.id}: ${statusWords(run.status)}`}</span>
      {run.outcome === null ? null : <span className="loomwright-quiet">{` · ${withLeftOut(run, runOutcomeWords(run.outcome))}`}</span>}
      {mode === "ask" && run.approval_id !== null ? (
        <>
          {" · "}
          <a href={approvalHash(run.approval_id)} data-testid="loomwright-approval-link">
            {`Open approval card ${run.approval_id}`}
          </a>
        </>
      ) : null}
      {run.session_id === null ? null : (
        <>
          {" · "}
          <a href="#/sessions" data-testid="loomwright-session-link">{`Session ${run.session_id} (Sessions)`}</a>
        </>
      )}
    </span>
  );
}

/** What a start answered, on the card (and on a Cleanup row). */
export function RunOutcome({ outcome }: { readonly outcome: StartOutcome | undefined }) {
  if (outcome === undefined) return null;
  switch (outcome.kind) {
    case "manual":
      return (
        <div className="loomwright-outcome" data-testid="loomwright-outcome" data-kind="manual">
          <p className="loomwright-step" data-testid="loomwright-step">
            {outcome.step}
          </p>
          {outcome.forced === "secret_input" ? (
            <p className="loomwright-quiet" data-testid="loomwright-secret">
              {SECRET_INPUT_WORDS}
            </p>
          ) : null}
        </div>
      );
    case "run":
      return (
        <div className="loomwright-outcome" data-testid="loomwright-outcome" data-kind={outcome.mode} role="status">
          <RunLine run={outcome.run} mode={outcome.mode} />
        </div>
      );
    case "refused":
    case "failed":
      return (
        <FailureLine report={outcome.failure.report}>
          <p className="loomwright-outcome loomwright-problem" data-testid="loomwright-outcome" data-kind={outcome.kind} role="status">
            {outcome.failure.text}
          </p>
        </FailureLine>
      );
  }
}

/** A card's starting values, from a deep link (`actionLink`): words for a command, inputs by name for a guarded action. */
export interface CardStart {
  readonly words: readonly string[];
  readonly input: Readonly<Record<string, string>>;
}

export interface ActionCardProps {
  readonly api: StudioBridge;
  readonly workspace: number;
  readonly entry: LoomwrightCatalogueEntry;
  /** Starting args and inputs (a deep link's). */
  readonly initial?: CardStart;
  /** The deep link named this card: it is marked and takes focus once. */
  readonly selected?: boolean;
  /** A janitor row this card acts on: its change text names the row. */
  readonly row?: ChangeRow;
  readonly pollMs: number;
  /** The kernel's state for it changed (a mode set, a run ended): read the workspace again. */
  readonly onChanged: () => void;
}

export function ActionCard({ api, workspace, entry, initial, selected = false, row, pollMs, onChanged }: ActionCardProps) {
  const id = useId();
  const [mode, setLocalMode] = useState<LoomwrightActionMode>(entry.mode);
  const [pending, setPending] = useState<LoomwrightActionMode | null>(null);
  const [modeBusy, setModeBusy] = useState(false);
  const modeInflight = useRef(false);
  const [notice, setNotice] = useState<Failure | undefined>(undefined);
  // A module-taking command (setup) starts with a picked module word, then any value words (`base-branch main`): a
  // free-text box let a value stand where the module goes ("main" alone read as the whole dashboard).
  const modules = entry.kind === "command" ? (entry.modules ?? []) : [];
  // These stay with the step, not as drafts (D191): words left over from another visit must not ride along unseen with a fresh Start.
  const [moduleName, setModuleName] = useKept(`action:${workspace}:${entry.name}:module`, () => moduleSeed(initial?.words ?? [], modules).module);
  const [argsText, setArgsText] = useKept(`action:${workspace}:${entry.name}:args`, () => moduleSeed(initial?.words ?? [], modules).rest.join(" "));
  const [input, setInput] = useKept<Readonly<Record<string, string>>>(`action:${workspace}:${entry.name}:input`, () => initial?.input ?? {});
  const card = useRef<HTMLElement>(null);
  const { outcome, busy, start } = useActionStart(api, workspace, entry.name, pollMs, onChanged);

  useEffect(() => setLocalMode(entry.mode), [entry.mode]);
  // A deep link is followed each time its value changes, not only on mount: the card stays mounted (ActionsArea keys
  // it by name, so its run and mode state survive), and a later link to it with other args re-seeds the args and
  // inputs from that link and takes focus again, so Run never sends a row or args from an earlier link. Keyed on the
  // link's value (not the `initial` object, rebuilt every render), so a workspace re-read never wipes what the owner
  // typed; a link that names another card leaves this one as it is.
  const seed = selected ? JSON.stringify(initial ?? null) : null;
  useEffect(() => {
    // D191: a return keeps what the owner had typed on the card, not the link that first opened it.
    if (seed === null || navigation.arrival === "return") return;
    const from = JSON.parse(seed) as CardStart | null;
    const seeded = moduleSeed(from?.words ?? [], modules);
    setModuleName(seeded.module);
    setArgsText(seeded.rest.join(" "));
    setInput(from?.input ?? {});
    card.current?.focus();
    // `modules` is read only to split the link's words; a re-read of the same catalogue must not re-seed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed]);

  const shown = { ...entry, mode };
  const effective = effectiveMode(shown);
  const forced = entry.forced_manual;
  const unavailable = unavailableWords(entry);
  // A command Studio cannot run whose work a guarded action does from the kernel: say so, and open that report's tab
  // instead of offering a Run that could not start.
  const handled = forced === "policy_blocked" ? handledByWords(entry) : null;
  const handledTab = handled !== null ? reportTab(entry.name) : null;
  const secret = forced === "secret_input" || entry.secret_input;
  const name = safe(entry.name);
  // The named inputs a start takes: a guarded action's rows (`ids`, when it acts on a report) and each named input;
  // a Manual answer's `inputs` too. Never a secret one: a secret is only ever entered by the owner, outside Studio.
  const manualInputs = outcome?.kind === "manual" ? outcome.inputs : [];
  const fields = secret ? [] : [...new Set([...(entry.kind === "action" && entry.report !== null ? ["ids"] : []), ...entry.needs_input, ...manualInputs])];
  const words = entry.kind !== "command" ? [] : modules.length > 0 ? moduleStartWords(moduleName, argsText) : wordsOf(argsText);
  // The picked module's own effect and change sentence (`base-branch` only changes this checkout); none picked: the command's.
  const picked = modules.find((m) => m.name === moduleName);
  const effect = picked?.effect ?? entry.effect;
  const changes = picked?.changes ?? entry.changes;

  const writeMode = async (next: LoomwrightActionMode): Promise<void> => {
    setPending(null);
    // One write at a time, checked on a ref so two changes before a re-render still send one PUT.
    if (modeInflight.current) return;
    modeInflight.current = true;
    setModeBusy(true);
    const reply = await setMode(api, workspace, entry.name, next);
    modeInflight.current = false;
    setModeBusy(false);
    if (reply.kind !== "ok") {
      setNotice(replyFailed(reply, { action: "Change how an action starts", request: "PUT /loomwright/workspaces/:id/modes", undone: "nothing was changed", check: "Look at the action before you change it again." }));
      return;
    }
    const answered = reply.body.modes.find((m) => m.action === entry.name);
    setLocalMode(answered?.mode ?? next);
    setNotice(undefined);
    onChanged();
  };

  const choose = (next: LoomwrightActionMode): void => {
    // While a PUT is in flight the radios are aria-disabled, not natively disabled (a disabled radio drops the
    // keyboard focus to the page), so a change made then is ignored here.
    if (next === mode || forced !== null || modeInflight.current) return;
    // Auto on an action that can push or open PRs (`outward`, or no effect declared) is confirmed once first.
    if (next === "auto" && effectOf(entry.effect) === "outward") setPending(next);
    else void writeMode(next);
  };

  const run = (): void => {
    const body: LoomwrightActionStartBody =
      entry.kind === "command" ? { args: words } : { input: Object.fromEntries(Object.entries(input).filter(([k, v]) => v.trim() !== "" && fields.includes(k))) };
    void start(body);
  };

  const description = entry.description !== null ? safe(entry.description) : entry.refuses !== null ? `Loomwright says it ${safe(entry.refuses)}.` : null;
  const runDisabled = unavailable !== null && effective !== "manual";

  const hasFields = (entry.kind === "command" && !secret) || fields.length > 0;

  return (
    <article
      ref={card}
      tabIndex={-1}
      className="loomwright-card"
      data-testid="loomwright-card"
      data-action={entry.name}
      data-selected={selected ? "true" : undefined}
      data-fields={hasFields ? "true" : undefined}
      aria-labelledby={`${id}-name`}
    >
      <header className="loomwright-card-head">
        <h3 className="loomwright-card-name" id={`${id}-name`}>
          {name}
        </h3>
        <span data-testid="loomwright-effect" data-effect={effectOf(effect)}>
          <Badge tone={effectOf(effect) === "outward" ? "attention" : "neutral"}>{effectWords(effect)}</Badge>
        </span>
      </header>
      <div className="loomwright-action-copy">
        {description === null ? null : (
          <p className="loomwright-card-text" data-testid="loomwright-description">
            {description}
          </p>
        )}
        <p className="loomwright-card-text loomwright-quiet" data-testid="loomwright-changes">
          {changeText({ changes }, words, row)}
        </p>
        {forced === null ? null : (
          <p className="loomwright-quiet" data-testid="loomwright-forced">
            {handled ?? forcedManualWords(forced, entry.name)}
          </p>
        )}
        {unavailable === null ? null : (
          <p className="loomwright-problem" data-testid="loomwright-unavailable">
            {unavailable}
          </p>
        )}
        {secret ? (
          <p className="loomwright-quiet" data-testid="loomwright-secret-note">
            {SECRET_INPUT_WORDS}
          </p>
        ) : null}
      </div>
      {/* Natively disabled only when forced Manual (it never changes); while a mode write is in flight the radios are
          aria-disabled and stay focusable, as a loading Button does, so focus is never lost mid-change. */}
      <fieldset className="loomwright-modes" disabled={forced !== null} aria-busy={modeBusy || undefined}>
        <legend className="loomwright-sr">{`Mode for ${name}`}</legend>
        <span className="loomwright-mode-seg">
          {MODES.map((m) => (
            <label key={m} className="loomwright-mode">
              <input
                type="radio"
                name={`${id}-mode`}
                value={m}
                checked={effective === m}
                disabled={forced !== null}
                aria-disabled={modeBusy ? "true" : undefined}
                data-role="mode"
                onChange={() => choose(m)}
              />
              {MODE_WORDS[m]}
            </label>
          ))}
        </span>
      </fieldset>
      {hasFields ? (
        <div className="loomwright-action-fields">
          {entry.kind === "command" && !secret && modules.length > 0 ? (
            <SelectField label="Module" value={moduleName} onChange={(e) => setModuleName(e.currentTarget.value)} data-testid="loomwright-module">
              <option value="">All modules (status dashboard)</option>
              {modules.map((m) => (
                <option key={m.name} value={m.name}>
                  {`${safe(m.name)} · ${effectWords(m.effect)}`}
                </option>
              ))}
            </SelectField>
          ) : null}
          {entry.kind === "command" && !secret ? (
            <TextField
              label={modules.length > 0 ? "Value" : "Args"}
              hint={modules.length > 0 ? "Optional: what the module sets, for example a branch name for base-branch." : undefined}
              value={argsText}
              onChange={(e) => setArgsText(e.currentTarget.value)}
              spellCheck={false}
              data-testid="loomwright-args"
            />
          ) : null}
          {fields.map((field) => (
            <TextField
              key={field}
              label={field === "ids" ? "Row ids" : safe(field)}
              value={input[field] ?? ""}
              onChange={(e) => {
                const value = e.currentTarget.value;
                setInput((prev) => ({ ...prev, [field]: value }));
              }}
              spellCheck={false}
              data-testid="loomwright-input"
              data-field={field}
            />
          ))}
        </div>
      ) : null}
      <div className="loomwright-card-actions">
        {handledTab !== null ? (
          <Button size="row" variant="secondary" onClick={() => (window.location.hash = workspaceLink(workspace, handledTab))} data-testid="loomwright-open-tab">
            {handledTab === "cleanup" ? "Open Cleanup" : "Open Requirements"}
          </Button>
        ) : (
          <Button size="row" variant="secondary" loading={busy} disabled={runDisabled} onClick={run} data-role="run" data-testid="loomwright-run">
            {`Run ${name}`}
          </Button>
        )}
      </div>
      <div className="loomwright-action-after">
        <RunOutcome outcome={outcome} />
        <div className="loomwright-action-status">
          <p className="loomwright-quiet" data-testid="loomwright-last-run">
          {entry.last_run === null ? "Never run here." : null}
          {entry.last_run === null ? null : (
            <>
              {`Last run ${timeText(entry.last_run.started_at)}: `}
              <RunLine run={entry.last_run} mode={null} />
            </>
          )}
          </p>
        </div>
        <FailureText failure={notice} className="loomwright-problem" testId="loomwright-card-notice" />
      </div>
      {pending === null ? null : (
        <Dialog
          kind="decision"
          title={`Let ${name} run on its own?`}
          description={`In Auto, ${name} starts as soon as you or a signal asks, with no approval card first. ${safe(entry.changes)}`}
          action={{ label: "Set to Auto", onAction: () => void writeMode("auto") }}
          onCancel={() => setPending(null)}
        />
      )}
    </article>
  );
}
