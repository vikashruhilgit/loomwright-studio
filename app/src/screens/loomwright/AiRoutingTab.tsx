// D147: a project's AI routing tab. Which AI runs each step of this project's runs, and why, as the active Loomwright
// answers it (`GET /loomwright/workspaces/:id/ai-routing`, its cockpit report `routing-status`), with the providers this
// Mac has (`GET /detect`, presence only, never a secret's value). Loomwright owns every seat, provider, default and
// grant (invariant 1): this tab says them in words, grouped by stage, and changes them only through Loomwright's own
// guarded setup actions, on the owner's click:
// - Save (`PUT …/ai-routing`): the steps and the "can't run" setting the owner changed. Nothing changes until Save, and
//   the Save bar says what Loomwright's provider check sends before it is pressed.
// - Allow… (`POST …/ai-routing/grants`, op allow): held on an approval card that says what is sent where; the tab waits
//   for the owner's decision there and reads the routing again once it is decided.
// - Remove (op remove): one click; it narrows what is sent and calls no provider.
// An install whose routing actions aren't declared shows the routing read-only, with why. Every kernel string renders
// as React text only.
import { useEffect, useMemo, useState } from "react";
import type { AiRoutingWriteResponse, DetectResponse, LoomwrightActionRun, RoutingSeat, RoutingStatus, RoutingWrites, StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { countText } from "../../components/format";
import { SelectField } from "../../components/Input/Input";
import type { Reply } from "../schedules/model";
import { safe } from "../settings/model";
import { readActionRun, readAiRouting, readDetect, replyProblem, saveAiRouting, usePolledRead, writeAiRoutingGrant } from "./cockpit-api";
import { Note, ReadNote, SettingList, SettingPanel, SettingRow } from "./parts";
import type { TabProps } from "./ProjectTabs";
import {
  GROK_OVERHEAD_TOKENS,
  SEAT_WORDS,
  changeCount,
  choicesFor,
  draftOf,
  needsOf,
  onUnavailableWords,
  providerLines,
  providerName,
  routingSummary,
  runsOn,
  saveBodyOf,
  saveCheckNote,
  stageCell,
  stageSummary,
  stagesOf,
  whyOf,
} from "./ai-routing-model";
import type { Cell, ProviderLine, RoutingDraft } from "./ai-routing-model";
import { workspaceLink } from "./route";
import { Loading, LoadingLine, SkeletonLines } from "../../components/Loader/Loader";
import { useDraft } from "../../shell/navigation";

/** What the tab is doing with the owner's last click. */
interface Busy {
  readonly saving: boolean;
  /** An Allow held on an approval card: the run that waits, and what it allows, in words. */
  readonly held: { readonly run: LoomwrightActionRun; readonly what: string } | null;
  /** The provider or step a grant click is going on for. */
  readonly granting: string | null;
}

/** The tab's actions, passed down so each row stays a plain view. */
interface Acts {
  readonly writes: RoutingWrites;
  readonly busy: Busy;
  readonly grant: (op: "allow" | "remove", provider: string, seat: string | null) => void;
}

const stepWords = (id: string): string => (Object.hasOwn(SEAT_WORDS, id) ? (SEAT_WORDS[id] as string) : id.replace(/_/g, " "));

/** A run outcome's own words: the script's headline after "it said:", else the outcome as it is. */
const saidOf = (outcome: string | null): string => {
  if (outcome === null) return "";
  const at = outcome.indexOf("it said: ");
  return safe(at === -1 ? outcome : outcome.slice(at + "it said: ".length));
};

function ProviderRow({ line, acts }: { readonly line: ProviderLine; readonly acts: Acts }) {
  const mac = line.installed === null ? "Not checked" : line.version === null ? "Installed" : `Installed · ${safe(line.version)}`;
  const login = line.login === "logged_in" ? "Logged in" : line.login === "not_logged_in" ? "Not logged in" : line.login === "unknown" ? "Login unknown" : null;
  const busy = acts.busy.granting === line.id || acts.busy.held !== null;
  const canGrant = acts.writes.grants && line.id !== "claude";
  return (
    <li className="loomwright-routing-provider" data-testid={`loomwright-routing-provider-${line.id}`} data-allowed={line.allowed} data-installed={String(line.installed)}>
      <span className="loomwright-routing-provider-name">{line.name}</span>
      <span className="loomwright-quiet">
        {login === null ? mac : `${mac} · ${login}`}
        {line.id === "grok" && line.installed === true ? ` · about ${countText(GROK_OVERHEAD_TOKENS)} tokens per step before it reads anything` : null}
      </span>
      <span className="loomwright-routing-provider-grant">
        {line.allowed === "always" ? (
          <Badge tone="neutral">Always allowed</Badge>
        ) : line.allowed === "read" ? (
          <>
            <Badge tone="accent">{line.writes.length > 0 ? "Allowed · may edit code" : "Allowed to read this repo"}</Badge>
            {canGrant ? (
              <Button variant="ghost" size="row" disabled={busy} onClick={() => acts.grant("remove", line.id, null)} aria-label={`Remove ${line.name}`} data-testid={`loomwright-routing-remove-${line.id}`}>
                Remove
              </Button>
            ) : null}
          </>
        ) : (
          <>
            <span className="loomwright-quiet">{line.requested ? "Asked for, not allowed" : "Not allowed"}</span>
            {canGrant && line.installed === true ? (
              <Button variant="secondary" size="row" disabled={busy} onClick={() => acts.grant("allow", line.id, null)} aria-label={`Allow ${line.name}`} data-testid={`loomwright-routing-allow-${line.id}`}>
                Allow…
              </Button>
            ) : null}
          </>
        )}
      </span>
    </li>
  );
}

function Providers({ status, detect, detectProblem, acts }: { readonly status: RoutingStatus; readonly detect: DetectResponse | undefined; readonly detectProblem: string | null; readonly acts: Acts }) {
  const lines = providerLines(status, detect);
  // Only what applies: a provider this Mac doesn't have and this repo doesn't name is one quiet line, not a row.
  const shown = lines.filter((l) => l.installed !== false || l.allowed !== "none" || l.requested);
  const absent = lines.filter((l) => !shown.includes(l));
  return (
    <SettingPanel title="Providers on this Mac" note="What this Mac has, and what this repo may send to" testId="loomwright-routing-providers">
      <ul className="loomwright-routing-providers" aria-label="Providers">
        {shown.map((l) => (
          <ProviderRow key={l.id} line={l} acts={acts} />
        ))}
      </ul>
      {absent.length === 0 ? null : <Note testId="loomwright-routing-providers-absent">{`Not on this Mac: ${absent.map((l) => l.name).join(", ")}.`}</Note>}
      {detectProblem === null ? null : <Note testId="loomwright-routing-detect-problem">{`This Mac's providers can't be read: ${detectProblem}.`}</Note>}
    </SettingPanel>
  );
}

function CellPicker({
  label,
  value,
  mixed = false,
  detect,
  disabled,
  onPick,
  testId,
}: {
  readonly label: string;
  readonly value: Cell;
  readonly mixed?: boolean;
  readonly detect: DetectResponse | undefined;
  readonly disabled: boolean;
  readonly onPick: (cell: Cell) => void;
  readonly testId: string;
}) {
  const choices = choicesFor(value, detect);
  return (
    <SelectField
      label={label}
      labelHidden
      value={mixed ? "mixed" : (value ?? "")}
      disabled={disabled}
      onChange={(e) => {
        if (e.target.value !== "mixed") onPick(e.target.value === "" ? null : e.target.value);
      }}
      className="loomwright-routing-pick"
      data-testid={testId}
    >
      {mixed ? (
        <option value="mixed" disabled>
          Mixed
        </option>
      ) : null}
      {choices.map((c) => (
        <option key={c.value} value={c.value}>
          {c.label}
        </option>
      ))}
    </SelectField>
  );
}

function StepRow({
  seat,
  status,
  cell,
  changed,
  detect,
  acts,
  onPick,
}: {
  readonly seat: RoutingSeat;
  readonly status: RoutingStatus;
  readonly cell: Cell;
  readonly changed: boolean;
  readonly detect: DetectResponse | undefined;
  readonly acts: Acts;
  readonly onPick: (cell: Cell) => void;
}) {
  const why = whyOf(seat);
  const words = stepWords(seat.id);
  const needs = needsOf(seat, cell, status);
  const writeGranted = seat.kind === "write" ? (status.write_grants[seat.id] ?? []).filter((p) => p !== "claude") : [];
  const busy = acts.busy.granting === seat.id || acts.busy.held !== null;
  return (
    <li
      className="loomwright-routing-step"
      data-testid={`loomwright-routing-step-${seat.id}`}
      data-provider={seat.provider ?? "none"}
      data-tone={why.tone}
      data-changed={changed ? "true" : "false"}
      title={`Loomwright step: ${seat.id}`}
    >
      <span className="loomwright-routing-step-what">
        <span>{words}</span>
        {seat.kind === "write" ? <Badge tone="attention">Edits code</Badge> : null}
      </span>
      <span className="loomwright-routing-step-on">
        {acts.writes.save ? (
          <CellPicker label={`AI for: ${words}`} value={cell} detect={detect} disabled={acts.busy.saving} onPick={onPick} testId={`loomwright-routing-pick-${seat.id}`} />
        ) : (
          runsOn(seat)
        )}
      </span>
      <span className="loomwright-routing-step-why">
        {changed ? <span data-testid={`loomwright-routing-step-unsaved-${seat.id}`}>{`Not saved yet. Now: ${runsOn(seat)}`}</span> : why.text}
        {needs === null || (!changed && !(needs.kind === "allow_write" && acts.writes.grants)) ? null : (
          <span className="loomwright-routing-step-needs" data-testid={`loomwright-routing-needs-${seat.id}`}>
            {/* A saved step already says why in its own line; only an unsaved change needs the words. */}
            {!changed ? null : needs.kind === "allow" ? `${providerName(needs.provider)} isn't allowed for this repo yet, so this step uses Claude until you allow it` : `${providerName(needs.provider)} isn't allowed to edit code here yet`}
            {needs.kind === "allow_write" && acts.writes.grants ? (
              <Button
                variant="secondary"
                size="row"
                disabled={busy}
                onClick={() => acts.grant("allow", needs.provider, seat.id)}
                aria-label={`Allow ${providerName(needs.provider)} to edit code for ${words}`}
                data-testid={`loomwright-routing-allow-write-${seat.id}`}
              >
                Allow edits…
              </Button>
            ) : null}
          </span>
        )}
        {acts.writes.grants
          ? writeGranted.map((p) => (
              <Button
                key={p}
                variant="ghost"
                size="row"
                disabled={busy}
                onClick={() => acts.grant("remove", p, seat.id)}
                aria-label={`Stop ${providerName(p)} editing code for ${words}`}
                data-testid={`loomwright-routing-remove-write-${seat.id}-${p}`}
              >
                {`Remove ${providerName(p)}'s edits`}
              </Button>
            ))
          : null}
      </span>
    </li>
  );
}

function Routing({
  status,
  base,
  draft,
  setDraft,
  detect,
  acts,
}: {
  readonly status: RoutingStatus;
  readonly base: RoutingDraft;
  readonly draft: RoutingDraft;
  readonly setDraft: (d: RoutingDraft) => void;
  readonly detect: DetectResponse | undefined;
  readonly acts: Acts;
}) {
  const unavailable = onUnavailableWords(status.on_unavailable);
  const pick = (ids: readonly string[], cell: Cell): void => setDraft({ ...draft, seats: { ...draft.seats, ...Object.fromEntries(ids.map((id) => [id, cell])) } });
  const editing = acts.writes.save;
  return (
    <>
      {stagesOf(status).map(({ stage, seats }) => {
        const together = stageCell(seats, draft);
        return (
          <SettingPanel key={stage.id} title={stage.title} note={`${stage.when} · ${stageSummary(seats)}`} testId={`loomwright-routing-stage-${stage.id}`}>
            {editing && seats.length > 1 ? (
              <div className="loomwright-routing-stage-pick">
                <span className="loomwright-quiet">Every step in this stage</span>
                <CellPicker
                  label={`AI for every step in ${stage.title}`}
                  value={together.cell}
                  mixed={!together.same}
                  detect={detect}
                  disabled={acts.busy.saving}
                  onPick={(cell) =>
                    pick(
                      seats.map((s) => s.id),
                      cell,
                    )
                  }
                  testId={`loomwright-routing-stage-pick-${stage.id}`}
                />
              </div>
            ) : null}
            <ul className="loomwright-routing-steps" aria-label={`${stage.title} steps`}>
              {seats.map((s) => {
                const cell = draft.seats[s.id] ?? null;
                return <StepRow key={s.id} seat={s} status={status} cell={cell} changed={cell !== (base.seats[s.id] ?? null)} detect={detect} acts={acts} onPick={(c) => pick([s.id], c)} />;
              })}
            </ul>
          </SettingPanel>
        );
      })}
      <SettingList title="When the chosen AI can't run" testId="loomwright-routing-unavailable">
        <SettingRow
          title="If a step's AI isn't installed"
          testId="loomwright-routing-unavailable-row"
          data={{ "data-value": status.on_unavailable ?? "default" }}
          status={
            <p className="loomwright-setting-now" data-testid="loomwright-routing-unavailable-now">
              {draft.onUnavailable !== base.onUnavailable
                ? "Not saved yet."
                : unavailable.set
                  ? `${unavailable.text}. Set for this project.`
                  : `${unavailable.text}. Nothing is set, so this is Loomwright's default.`}
            </p>
          }
          control={
            editing ? (
              <fieldset className="loomwright-routing-radios" disabled={acts.busy.saving} data-testid="loomwright-routing-unavailable-pick">
                <legend className="field-label-hidden">If a step's AI isn't installed</legend>
                {(
                  [
                    ["fallback_to_default", "Use Claude instead"],
                    ["strict", "Stop the step and tell me"],
                  ] as const
                ).map(([value, label]) => (
                  <label key={value} className="loomwright-routing-radio">
                    <input type="radio" name="loomwright-routing-unavailable" value={value} checked={draft.onUnavailable === value} onChange={() => setDraft({ ...draft, onUnavailable: value })} />
                    {label}
                  </label>
                ))}
              </fieldset>
            ) : undefined
          }
          about={
            <p>
              {"Use Claude instead: the step runs on Claude, and the run goes on. Stop the step and tell me (Strict): the step stops and the run asks you, so nothing runs on an AI you didn't choose. Either way, a provider this repo hasn't allowed is never sent anything; that step always uses Claude."}
            </p>
          }
        />
      </SettingList>
    </>
  );
}

function SaveBar({
  base,
  draft,
  detect,
  writes,
  saving,
  said,
  problem,
  onSave,
  onUndo,
  refresh,
}: {
  readonly base: RoutingDraft;
  readonly draft: RoutingDraft;
  readonly detect: DetectResponse | undefined;
  readonly writes: RoutingWrites;
  readonly saving: boolean;
  readonly said: string | null;
  readonly problem: string | null;
  readonly onSave: () => void;
  readonly onUndo: () => void;
  readonly refresh: () => void;
}) {
  const n = changeCount(base, draft);
  const note = saveCheckNote(base, draft, detect);
  return (
    <div className="loomwright-routing-foot" data-testid="loomwright-routing-foot" data-changes={String(n)}>
      {writes.save ? (
        <p className="loomwright-routing-foot-text">
          <span data-testid="loomwright-routing-foot-state">
            {n === 0 ? "Nothing here changes until you press Save. Loomwright's own setup saves it, and the next run uses it." : `${n} ${n === 1 ? "change" : "changes"} not saved yet.`}
          </span>
          {note === null || n === 0 ? null : (
            <span className="loomwright-routing-foot-check" data-testid="loomwright-routing-check-note">
              {note}
            </span>
          )}
        </p>
      ) : (
        <p className="loomwright-routing-foot-text loomwright-quiet" data-testid="loomwright-routing-readonly">
          {safe(writes.why ?? "This Loomwright can't change its AI routing from Studio.")}
        </p>
      )}
      <span className="loomwright-routing-foot-actions">
        <button type="button" className="loomwright-inline-action" onClick={refresh} disabled={saving} data-testid="loomwright-routing-refresh">
          Read it again
        </button>
        {writes.save && n > 0 ? (
          <Button variant="ghost" disabled={saving} onClick={onUndo} data-testid="loomwright-routing-undo">
            Undo changes
          </Button>
        ) : null}
        {writes.save ? (
          <Button variant="primary" loading={saving} disabled={n === 0} onClick={onSave} aria-label="Save AI routing" data-testid="loomwright-routing-save">
            Save
          </Button>
        ) : null}
      </span>
      {said === null ? null : (
        <p className="loomwright-note loomwright-routing-foot-said" role="status" data-testid="loomwright-routing-said">
          {said}
        </p>
      )}
      {problem === null ? null : (
        <p className="loomwright-problem loomwright-routing-foot-said" role="alert" data-testid="loomwright-routing-problem">
          {problem}
        </p>
      )}
    </div>
  );
}

/** D147: Run settings' one row for the routing: its answer in a line, and the way to the tab. */
export function AiRoutingSummaryRow({ api, workspace, pollMs }: { readonly api: StudioBridge; readonly workspace: number; readonly pollMs: number }) {
  const { read } = usePolledRead(`ai-routing:${workspace}`, () => readAiRouting(api, workspace), (r) => r.routing.state === "reading", pollMs);
  const routing = read.lastOk?.routing;
  const text =
    routing === undefined ? (read.latest !== undefined && read.latest.kind !== "ok" ? "Can't be read right now" : <LoadingLine text="Reading…" />) : routing.state === "available" ? routingSummary(routing.status) : routing.state === "reading" ? "Asking Loomwright…" : "Not reported by this Loomwright";
  return (
    <SettingRow
      title="AI routing"
      testId="loomwright-settings-routing-row"
      state={routing?.state ?? "loading"}
      status={
        <p className="loomwright-setting-now" data-testid="loomwright-settings-routing-now">
          {text}
        </p>
      }
      control={
        <a className="loomwright-link" href={workspaceLink(workspace, "ai-routing")} data-testid="loomwright-settings-routing-open">
          {routing?.state === "available" && routing.writes.save ? "Change" : "See each step"}
        </a>
      }
    />
  );
}

export function AiRoutingTab({ api, workspace, pollMs }: TabProps) {
  return <AiRoutingView key={workspace} api={api} workspace={workspace} pollMs={pollMs} />;
}

const NO_BUSY: Busy = { saving: false, held: null, granting: null };

/** What a write's reply says in the owner's words, and the problem when it was refused. */
function writeWords(reply: Reply<AiRoutingWriteResponse>, request: string, ok: string): { said: string | null; problem: string | null } {
  if (reply.kind === "ok") return { said: reply.body.ok ? ok : null, problem: null };
  return { said: null, problem: replyProblem(request, reply) };
}

function AiRoutingView({ api, workspace, pollMs }: { readonly api: StudioBridge; readonly workspace: number; readonly pollMs: number }) {
  const polled = usePolledRead(`ai-routing:${workspace}`, () => readAiRouting(api, workspace), (r) => r.routing.state === "reading", pollMs);
  const detected = usePolledRead("detect", () => readDetect(api), () => false, pollMs);
  const { read, reload } = polled;
  const routing = read.lastOk?.routing;
  const detect = detected.read.lastOk;
  const detectLatest = detected.read.latest;
  const detectProblem = detect === undefined && detectLatest !== undefined && detectLatest.kind !== "ok" ? replyProblem("GET /detect", detectLatest) : null;
  const [edits, setEdits] = useDraft<RoutingDraft | null>(`ai-routing:${workspace}:edits`, null);
  const [busy, setBusy] = useState<Busy>(NO_BUSY);
  const [said, setSaid] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const status = routing?.state === "available" ? routing.status : null;
  const base = useMemo(() => (status === null ? null : draftOf(status)), [status]);
  // The owner's draft is the current answer plus their edits; a fresh read under no edits shows Loomwright's answer.
  const draft = edits ?? base;
  const refresh = (): void => void readAiRouting(api, workspace, true).then(() => reload());

  // An Allow waits on its card: read its run until the owner decides, then read the routing again.
  const held = busy.held;
  useEffect(() => {
    if (held === null) return;
    let live = true;
    const tick = async (): Promise<void> => {
      const r = await readActionRun(api, held.run.id);
      if (!live || r.kind !== "ok") return;
      const run = r.body.run;
      if (run.status === "awaiting_approval" || run.status === "running") return;
      setBusy(NO_BUSY);
      if (run.status === "denied") setSaid(`${held.what}: not allowed. You declined it in Approvals, so nothing is sent.`);
      // A refusal exits 0, so the run reads done: Loomwright's one REFUSED line (its declared refusal) says it wasn't.
      else if (run.status === "done" && /\bREFUSED\b/.test(run.outcome ?? "")) setProblem(`${held.what}: not allowed. Loomwright refused it: ${saidOf(run.outcome)}`);
      else if (run.status === "done") setSaid(`${held.what}: Loomwright said ${saidOf(run.outcome)}`);
      else setProblem(`${held.what}: ${saidOf(run.outcome) || run.status}`);
      await readAiRouting(api, workspace, true);
      reload();
    };
    const timer = setInterval(() => void tick(), Math.max(500, pollMs));
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [held, api, workspace, pollMs, reload]);

  // What a finished grant write did, and no more (review of #535): a provider's Remove takes back everything it was
  // sent; a one-step Remove only that step's edits, since the provider may still read this repo. An Allow is held on a
  // card, so it finishes here only if Loomwright ever answers one at once.
  const doneWords = (op: "allow" | "remove", seat: string | null, what: string, name: string): string =>
    op === "allow" ? `${what}: done.` : seat === null ? `${what}: done. Nothing of this repo is sent to ${name} now.` : `${what}: done. ${name} no longer edits code for that step.`;
  const writes: RoutingWrites = routing?.state === "available" ? routing.writes : { save: false, grants: false, why: null };
  const grant = (op: "allow" | "remove", provider: string, seat: string | null): void => {
    const name = providerName(provider);
    const what = seat === null ? (op === "allow" ? `Allow ${name}` : `Remove ${name}`) : op === "allow" ? `Allow ${name} to edit code for ${stepWords(seat)}` : `Stop ${name} editing code for ${stepWords(seat)}`;
    setSaid(null);
    setProblem(null);
    setBusy({ ...NO_BUSY, granting: seat ?? provider });
    void writeAiRoutingGrant(api, workspace, { op, provider, ...(seat === null ? {} : { seat }) }).then((reply) => {
      if (reply.kind === "ok" && !reply.body.ok) {
        setBusy({ ...NO_BUSY, held: { run: reply.body.run, what } });
        return;
      }
      setBusy(NO_BUSY);
      const w = writeWords(reply, "POST /loomwright/workspaces/:id/ai-routing/grants", doneWords(op, seat, what, name));
      setSaid(w.said);
      setProblem(w.problem);
      reload();
    });
  };

  const save = (): void => {
    if (base === null || draft === null) return;
    setSaid(null);
    setProblem(null);
    setBusy({ ...NO_BUSY, saving: true });
    void saveAiRouting(api, workspace, saveBodyOf(base, draft)).then((reply) => {
      setBusy(NO_BUSY);
      const w = writeWords(reply, "PUT /loomwright/workspaces/:id/ai-routing", "Saved by Loomwright. The next run uses it.");
      setSaid(w.said);
      setProblem(w.problem);
      if (reply.kind === "ok") setEdits(null);
      reload();
    });
  };

  const intro = (
    <p className="loomwright-routing-intro" data-testid="loomwright-routing-intro">
      {status !== null && status.repo !== null ? <span className="loomwright-routing-repo">{status.repo}</span> : null}
      {"Which AI runs each step of this project's runs, and why. Claude runs every step unless this project chooses otherwise."}
    </p>
  );
  let body;
  if (routing === undefined) {
    const latest = read.latest;
    body = <ReadNote testId="loomwright-routing-state" latest={latest} reading="Reading this project's AI routing…" failed="The AI routing can't be read" route="GET /loomwright/workspaces/:id/ai-routing" shape="rows" count={6} onRetry={reload} />;
  } else if (routing.state === "reading") {
    body = (
      <Loading text="Asking Loomwright which AI runs each step…" testId="loomwright-routing-state">
        <SkeletonLines count={6} />
      </Loading>
    );
  } else if (routing.state === "absent") {
    body = (
      <p className="loomwright-note" data-testid="loomwright-routing-absent">
        <span data-testid="loomwright-routing-why">{safe(routing.why)}</span>{" "}
        <button type="button" className="loomwright-inline-action" onClick={refresh} data-testid="loomwright-routing-absent-refresh">
          Read it again
        </button>
      </p>
    );
  } else if (base !== null && draft !== null && status !== null) {
    const acts: Acts = { writes, busy, grant };
    body = (
      <>
        {busy.held === null ? null : (
          <p className="loomwright-note loomwright-routing-held" role="status" data-testid="loomwright-routing-held">
            {`${busy.held.what}: waiting for your OK in Approvals. Nothing is sent until you decide it there. `}
            {busy.held.run.approval_id === null ? null : (
              <a className="loomwright-link" href={`#/approvals/${busy.held.run.approval_id}`} data-testid="loomwright-routing-held-open">
                Open it
              </a>
            )}
          </p>
        )}
        <Providers status={status} detect={detect} detectProblem={detectProblem} acts={acts} />
        <Routing status={status} base={base} draft={draft} setDraft={(d) => setEdits(changeCount(base, d) === 0 ? null : d)} detect={detect} acts={acts} />
        <SaveBar
          base={base}
          draft={draft}
          detect={detect}
          writes={writes}
          saving={busy.saving}
          said={said}
          problem={problem}
          onSave={save}
          onUndo={() => {
            setEdits(null);
            setSaid(null);
            setProblem(null);
          }}
          refresh={refresh}
        />
      </>
    );
  }
  return (
    <div className="loomwright-area loomwright-settings loomwright-routing" data-testid="loomwright-ai-routing" data-state={routing?.state ?? "loading"}>
      {intro}
      {body}
    </div>
  );
}
