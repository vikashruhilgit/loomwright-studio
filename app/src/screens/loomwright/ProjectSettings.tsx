// lq5: the project's Run settings tab. What the owner sets for this project's `/automate` runs, each through its own
// owner route (the kernel refuses every one of these writes to a kernel-started session, invariant 3):
//
//   Manager     the project's slot (lq2, D56): any crew member, or none. `PUT …/manager`; the kernel checks the charter
//               and its refusal (for example `manager_scope_too_broad` naming the gaps) shows in words. The status line
//               above the tabs (`ManagerStatus`) keeps Wright's drafting flow; this is the plain picker.
//   Questions   the kinds the Manager may answer and the per-run cap (lq3, D57), `PUT …/manager/questions`. The choices
//               are the active install's gate catalog: policy-answerable codes are selectable, human-only and
//               policy-exempt codes are listed but can't be picked, plus Studio's "a run stops on a question". No
//               default ships: an empty list answers nothing, and the tab says so; an empty cap is no limit (D64).
//               Auto mode (D65), off by default: the Manager answers every run question, human-only ones included, and
//               hands the owner only risky ones or diversions; approval cards stay the owner's. Shown only when the
//               kernel reports it, and sent only then.
//   Run limit   runs at once across every project (lq1, D55), `PUT /automate/run-queue/limit`; unset is one at a time.
//   Stuck lanes the lane watchdog's period and action (D87), `PUT /automate/lane-watchdog`; unset runs its shown default.
//   Merging     not set up in Studio (the owner parked lq4/lq7 on 2026-12-06): a placeholder that says to merge by hand.
//               D80: "When a merge overlaps a live lane": Warn (Loomwright's default), Refuse or Off, and the three
//               limits of a simple conflict, read with Loomwright's `merge-overlap-policy get` for the project's repo and
//               saved on the owner's Save through Loomwright's one writer (`merge-overlap-policy set … --owner-command`,
//               `PUT …/merge-overlap/policy`; the kernel refuses a kernel-started session). Nothing is written unasked:
//               the form shows Loomwright's own values (its defaults 2 files / 3 hunks / 20 lines when nothing is set).
//               An install without MERGE_OVERLAP_JSON v1 shows that it doesn't check, and no form.
//   Answers     every answer the Manager gave, with its question, citations, run and time (lq3), read only.
//
// Catalog, crew and model text renders as React text only. Nothing here decides a default.
import { useCallback, useState } from "react";
import type { ManagerAnswer, MergeOverlapMode, ProjectQuestionSettingsResponse, RosterEntry } from "../../api/contract";
import { MODE_WORDS } from "./MergeOverlap";
import { WRIGHT_ID } from "../../components/Avatar/Avatar";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { SelectField, TextField } from "../../components/Input/Input";
import { safe } from "../settings/model";
import { type Reply } from "../schedules/model";
import { readLaneWatchdog, readManager, readManagerAnswers, readOverlapPolicy, readQuestionSettings, readRunQueue, replyProblem, saveOverlapPolicy, saveQuestionSettings, send, setLaneWatchdog, setManager, setRunLimit, usePolledRead, type PolledRead } from "./cockpit-api";
import type { LaneWatchdogAction } from "../../api/contract";
import { timeText } from "./model";
import { Note } from "./parts";
import type { TabProps } from "./ProjectTabs";

/** Studio's own kind: a run session ended its turn on a question (lq3). */
export const RUN_STOP_QUESTION = "run_stop_question";

/** The run limit's bounds (`PUT /automate/run-queue/limit`). */
export const RUN_LIMIT_MAX = 32;

/** The answer cap's bounds: the kernel's `MAX_ANSWER_CAP` (`setQuestionSettings` takes 1 to 50, or null for no limit, D64). */
export const ANSWER_CAP_MAX = 50;

/** A refusal in words: the kernel's message when it sent one, else its code. */
function refusalText(reply: Exclude<Reply<unknown>, { readonly kind: "ok" }>, request: string): string {
  return reply.kind === "refused" ? safe(reply.message ?? reply.error) : replyProblem(request, reply);
}

/** A whole number from `min` to `max`, null for an empty field, or undefined when the text is neither. */
export function wholeOrEmpty(text: string, min: number, max: number): number | null | undefined {
  const t = text.trim();
  if (t === "") return null;
  if (!/^[0-9]{1,4}$/.test(t)) return undefined;
  const n = Number(t);
  return n >= min && n <= max ? n : undefined;
}

/**
 * The owner's unsaved edit over what the kernel holds. A form shows `draft ?? <the read's values>`, so the first read,
 * and every re-read while nothing is edited, is on screen in the same render, and no read ever overwrites an edit.
 * `saved()` (call it once the owner's save was accepted) drops the edit when the first good answer from a read started
 * after that save lands, so the form then shows what the kernel stored, with no flash of the old values while that read
 * is in flight. A read started before the save (a poll, or the re-read after a refused save) may still answer after
 * `saved()` with the pre-save values: it is told apart by its sequence number (`PolledRead.lastOkSeq`, at most the
 * `readsStarted()` taken at save time) and never clears the draft (review r3-3). A new `edit()` made after `saved()` but
 * before that read lands cancels the pending clear, so the read never discards an edit the owner has not saved yet.
 * `settling` is true from that accepted save until its read lands (or an edit cancels it), so Save stays disabled while
 * the draft is still compared with the pre-save read. "Not armed" is `null`, never a value a read can take, so a
 * `saved()` before any read still arms it.
 *
 * Why no effect copies the read into the form: a passive `useEffect` runs after the read is already on screen. A tick
 * made in that gap was overwritten by the effect, so the save sent nothing ticked (a CI flake on #436, about 1 run in
 * 10 under load), and every idle re-read (15 s) wiped an edit the owner had not saved yet.
 */
function useOwnerDraft<D>(polled: Pick<PolledRead<unknown>, "lastOkSeq" | "readsStarted">): { readonly draft: D | null; readonly edit: (next: D) => void; readonly saved: () => void; readonly settling: boolean } {
  const { lastOkSeq, readsStarted } = polled;
  const [draft, setDraft] = useState<D | null>(null);
  // How many reads had started when the save was accepted; a good answer from a later read means the post-save read landed.
  const [savedAt, setSavedAt] = useState<number | null>(null);
  if (savedAt !== null && lastOkSeq !== undefined && lastOkSeq > savedAt) {
    // Adjusting state during render (React's documented pattern): applied before this render commits, so no gap.
    setSavedAt(null);
    setDraft(null);
  }
  const saved = useCallback(() => setSavedAt(readsStarted()), [readsStarted]);
  // An edit after the accepted save is newer than what the kernel stored: it cancels the pending clear.
  const edit = useCallback((next: D) => {
    setSavedAt(null);
    setDraft(next);
  }, []);
  return { draft, edit, saved, settling: savedAt !== null };
}

// ---- Manager ---------------------------------------------------------------------------------------------------------

function ManagerPicker({ api, workspace, pollMs }: Pick<TabProps, "api" | "workspace" | "pollMs">) {
  const manager = usePolledRead(`settings-manager:${workspace}`, () => readManager(api, workspace), () => false, pollMs);
  const roster = usePolledRead(`settings-roster`, () => send<{ readonly agents: readonly RosterEntry[] }>(api, { method: "GET", path: "/agents" }), () => false, pollMs);
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const current = manager.read.lastOk?.manager ?? null;
  // Wright never fills the slot (the kernel refuses it); every other crew member is offered and the kernel checks it.
  const crew = (roster.read.lastOk?.agents ?? []).filter((a) => a.id !== WRIGHT_ID);
  const nameOf = (id: string): string => safe(crew.find((a) => a.id === id)?.display_name ?? id);
  const write = async (agent: string | null): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const reply = await setManager(api, workspace, agent);
    setBusy(false);
    if (reply.kind !== "ok") setProblem(refusalText(reply, "PUT /loomwright/workspaces/:id/manager"));
    manager.reload();
  };
  if (manager.read.lastOk === undefined) {
    const latest = manager.read.latest;
    return <Note testId="loomwright-settings-manager-state">{latest === undefined || latest.kind === "ok" ? "Reading the Manager…" : `The Manager can't be read: ${replyProblem("GET /loomwright/workspaces/:id/manager", latest)}.`}</Note>;
  }
  const others = crew.filter((a) => a.id !== current);
  const choice = others.some((a) => a.id === picked) ? picked : (others[0]?.id ?? "");
  return (
    <div data-testid="loomwright-settings-manager" data-manager={current ?? ""}>
      <p>{current === null ? "No Manager: Start is off on the Queue tab until you pick one." : `Manager: ${nameOf(current)}. Its page runs start as its own sessions, on its own model and limits.`}</p>
      <div className="loomwright-queue-start-row">
        {others.length === 0 ? null : (
          <>
            <SelectField label={current === null ? "Make Manager" : "Change to"} value={choice} disabled={busy} onChange={(e) => setPicked(e.target.value)} data-testid="loomwright-settings-manager-pick">
              {others.map((a) => (
                <option key={a.id} value={a.id}>
                  {`${safe(a.display_name)}${a.status === "active" ? "" : ` (${safe(a.status)})`}`}
                </option>
              ))}
            </SelectField>
            <Button size="row" variant="secondary" loading={busy} disabled={choice === ""} onClick={() => void write(choice)} data-testid="loomwright-settings-manager-set">
              {current === null ? "Make Manager" : "Change Manager"}
            </Button>
          </>
        )}
        {current === null ? null : (
          <Button size="row" variant="ghost" disabled={busy} onClick={() => void write(null)} data-testid="loomwright-settings-manager-clear">
            Remove Manager
          </Button>
        )}
      </div>
      {others.length === 0 && roster.read.lastOk !== undefined ? <Note testId="loomwright-settings-manager-none">{current === null ? "No crew member to pick yet. Switching automation on asks Wright to draft one." : "No other crew member to switch to."}</Note> : null}
      {problem === null ? null : (
        <p className="loomwright-problem" role="alert" data-testid="loomwright-settings-manager-problem">
          {problem}
        </p>
      )}
    </div>
  );
}

// ---- Questions -------------------------------------------------------------------------------------------------------

/** One row of the kinds list: a catalog code (or Studio's kind), whether it can be picked, and what it offers. */
export interface KindRow {
  readonly kind: string;
  readonly label: string;
  readonly detail: string;
  readonly selectable: boolean;
  /** Why not, in words, when it can't be picked. */
  readonly why: string | null;
}

/** Every kind the owner sees: Studio's own, then each catalog code in catalog order, then any saved kind the catalog no longer has. */
export function kindRows(settings: ProjectQuestionSettingsResponse): KindRow[] {
  const selectable = new Set(settings.selectable);
  const rows: KindRow[] = [{ kind: RUN_STOP_QUESTION, label: "A run stops on a question", detail: "A run session ended its turn asking you something.", selectable: selectable.has(RUN_STOP_QUESTION), why: null }];
  if ("codes" in settings.catalog) {
    for (const c of settings.catalog.codes) {
      const ok = selectable.has(c.code);
      rows.push({
        kind: c.code,
        label: safe(c.code),
        detail: c.labels.length === 0 ? "" : `Options: ${c.labels.map((l) => safe(l)).join(" / ")}`,
        selectable: ok,
        why: ok ? null : c.policy === "allowed" || c.policy === "auto" ? "Only you answer this (Loomwright never lets a policy answer it)." : "Only you answer this (Loomwright marks it human-only).",
      });
    }
  }
  for (const saved of settings.allowed_kinds) {
    if (rows.some((r) => r.kind === saved.kind)) continue;
    rows.push({ kind: saved.kind, label: safe(saved.kind), detail: "", selectable: false, why: saved.state === "catalog_unreadable" ? "Saved; the catalog can't be read to check it." : "Saved, but the active install no longer offers it." });
  }
  return rows;
}

/** One kind with its checkbox: its code (or Studio's words), the options it offers, and why it can't be picked. */
function KindLabel({ row, checked, onToggle }: { readonly row: KindRow; readonly checked: boolean; readonly onToggle: () => void }) {
  return (
    <label className="loomwright-kind" data-testid="loomwright-settings-kind" data-kind={row.kind} data-selectable={row.selectable ? "true" : "false"}>
      <input type="checkbox" checked={row.selectable && checked} disabled={!row.selectable} onChange={onToggle} />
      <span>
        <span className={row.kind === RUN_STOP_QUESTION ? "" : "loomwright-mono"}>{row.label}</span>
        {row.detail === "" ? null : <span className="loomwright-quiet">{` ${row.detail}`}</span>}
        {row.why === null ? null : <span className="loomwright-quiet">{` · ${row.why}`}</span>}
      </span>
    </label>
  );
}

/** The question settings form: ticked kinds, the cap as typed, and auto mode. */
interface QuestionForm {
  readonly kinds: ReadonlySet<string>;
  readonly cap: string;
  readonly auto: boolean;
}

function QuestionSettings({ api, workspace, pollMs }: Pick<TabProps, "api" | "workspace" | "pollMs">) {
  const polled = usePolledRead(`settings-questions:${workspace}`, () => readQuestionSettings(api, workspace), () => false, pollMs);
  const { read, reload } = polled;
  const settings = read.lastOk;
  const form = useOwnerDraft<QuestionForm>(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  if (settings === undefined) {
    const latest = read.latest;
    return <Note testId="loomwright-settings-questions-state">{latest === undefined || latest.kind === "ok" ? "Reading the question settings…" : `The question settings can't be read: ${replyProblem("GET /loomwright/workspaces/:id/manager/questions", latest)}.`}</Note>;
  }
  // What the form shows: the owner's edit, else what the kernel holds.
  const { kinds, cap, auto } = form.draft ?? { kinds: new Set(settings.allowed_kinds.map((k) => k.kind)), cap: settings.answer_cap === null ? "" : String(settings.answer_cap), auto: settings.auto_mode === true };
  const edit = (change: Partial<QuestionForm>): void => {
    form.edit({ kinds, cap, auto, ...change });
    setSaved(false);
  };
  const rows = kindRows(settings);
  const pickable = rows.filter((r) => r.selectable);
  const locked = rows.filter((r) => !r.selectable);
  const capValue = wholeOrEmpty(cap, 1, ANSWER_CAP_MAX);
  // Whether the form differs from what the kernel holds (only pickable kinds are ever sent).
  const savedKinds = new Set(settings.allowed_kinds.filter((k) => pickable.some((r) => r.kind === k.kind)).map((k) => k.kind));
  const tickedKinds = pickable.filter((r) => kinds.has(r.kind)).map((r) => r.kind);
  // D65: a kernel that reports auto mode takes it; an older one never sees the key.
  const autoKnown = settings.auto_mode !== undefined;
  const dirty = !form.settling && (tickedKinds.length !== savedKinds.size || tickedKinds.some((k) => !savedKinds.has(k)) || capValue !== settings.answer_cap || (autoKnown && auto !== settings.auto_mode));
  const toggle = (kind: string): void => {
    const next = new Set(kinds);
    if (next.has(kind)) next.delete(kind);
    else next.add(kind);
    edit({ kinds: next });
  };
  const setAll = (on: boolean): void => edit({ kinds: on ? new Set(pickable.map((r) => r.kind)) : new Set() });
  const save = async (): Promise<void> => {
    if (capValue === undefined) return;
    setBusy(true);
    setProblem(null);
    setSaved(false);
    // Only kinds the owner can pick now are sent; a saved kind the catalog no longer offers is dropped on save.
    const allowed = rows.filter((r) => r.selectable && kinds.has(r.kind)).map((r) => r.kind);
    const reply = await saveQuestionSettings(api, workspace, { allowed_kinds: allowed, answer_cap: capValue, ...(autoKnown ? { auto_mode: auto } : {}) });
    setBusy(false);
    // A refused save keeps the owner's edit on screen; an accepted one gives way to the read that follows.
    if (reply.kind !== "ok") setProblem(refusalText(reply, "PUT /loomwright/workspaces/:id/manager/questions"));
    else {
      setSaved(true);
      form.saved();
    }
    reload();
  };
  return (
    <div data-testid="loomwright-settings-questions" data-answers-nothing={settings.answers_nothing ? "true" : undefined}>
      {autoKnown ? (
        <fieldset className="loomwright-kinds" disabled={busy} data-testid="loomwright-settings-auto">
          <legend className="loomwright-label">Auto mode</legend>
          <label className="loomwright-kind">
            <input
              type="checkbox"
              checked={auto}
              onChange={() => edit({ auto: !auto })}
              data-testid="loomwright-settings-auto-toggle"
            />
            <span>Let the Manager answer every run question for this project</span>
          </label>
          <p className="loomwright-quiet" data-testid="loomwright-settings-auto-words">
            This includes the questions Loomwright marks human-only, which only you answer otherwise (for example LP-CLARIFY, LP-APPROACH, SUP-OVERLAP, AUT-WAIVE and AUT-DISMISS), and the coordinator's own questions. The Manager hands you only the ones it judges risky or a diversion from the plan. Every answer quotes the run, its lanes, Loomwright's state or the PR's facts. Abandoning, deleting, dismissing or waiving needs a stated reason, and a waived step gets a check to run after the merge. Approval cards (push, pull request, merge, settings, charter changes) always stay yours. Off unless you switch it on.
          </p>
        </fieldset>
      ) : null}
      <p data-testid="loomwright-settings-questions-summary" data-auto={settings.auto_mode === true ? "true" : undefined}>
        {settings.auto_mode === true
          ? `Auto mode is on: the Manager answers every run question, human-only ones included, ${settings.answer_cap === null ? "with no limit per run" : `at most ${settings.answer_cap} per run`}, each with a citation. It hands you only risky questions and diversions; approval cards stay yours.`
          : settings.answers_nothing
          ? "The Manager answers nothing here: every question stays yours. Pick kinds to let it answer."
          : `The Manager may answer ${settings.allowed_kinds.length} ${settings.allowed_kinds.length === 1 ? "kind" : "kinds"}, ${settings.answer_cap === null ? "with no limit per run" : `at most ${settings.answer_cap} per run`}, each with a citation.`}
      </p>
      {settings.answers_nothing || (settings.manager_grant_missing ?? []).length === 0 ? null : (
        <Note testId="loomwright-settings-grant-missing">
          The Manager can't answer or hand a question back to you yet: its charter doesn't include the job "Answer run questions", so Studio doesn't wake it for questions. Wright has been asked to draft that change; approve it in Approvals and the Manager starts answering.
        </Note>
      )}
      {"error" in settings.catalog ? <Note testId="loomwright-settings-catalog-error">{`Loomwright's question catalog can't be read (${safe(settings.catalog.error)}), so only "a run stops on a question" can be picked.`}</Note> : <p className="loomwright-quiet">{`From Loomwright ${safe(settings.catalog.version)}'s question catalog.`}</p>}
      <fieldset className="loomwright-kinds" disabled={busy}>
        <legend className="loomwright-label">{`The Manager may answer these (${pickable.length})`}</legend>
        {auto ? <p className="loomwright-quiet" data-testid="loomwright-settings-kinds-auto">Auto mode answers every question, so these ticks apply only when you switch it off.</p> : null}
        <div className="loomwright-bar loomwright-kinds-bar">
          <span className="loomwright-quiet" data-testid="loomwright-settings-kinds-count">{`${pickable.filter((r) => kinds.has(r.kind)).length} of ${pickable.length} ticked`}</span>
          <span>
            <Button size="row" variant="ghost" disabled={pickable.every((r) => kinds.has(r.kind))} onClick={() => setAll(true)} data-testid="loomwright-settings-kinds-all">
              Select all
            </Button>
            <Button size="row" variant="ghost" disabled={!pickable.some((r) => kinds.has(r.kind))} onClick={() => setAll(false)} data-testid="loomwright-settings-kinds-none">
              Clear all
            </Button>
          </span>
        </div>
        {pickable.map((r) => (
          <KindLabel key={r.kind} row={r} checked={kinds.has(r.kind)} onToggle={() => toggle(r.kind)} />
        ))}
      </fieldset>
      {locked.length === 0 ? null : (
        <fieldset className="loomwright-kinds loomwright-kinds-locked" disabled>
          <legend className="loomwright-label">{`Only you answer these (${locked.length})`}</legend>
          <p className="loomwright-quiet">{auto ? "Loomwright never lets a policy answer these, so they can't be ticked. Auto mode answers them anyway." : "Loomwright never lets a policy answer these, so they can't be ticked."}</p>
          {locked.map((r) => (
            <KindLabel key={r.kind} row={r} checked={false} onToggle={() => undefined} />
          ))}
        </fieldset>
      )}
      <div className="loomwright-queue-start-row">
        <TextField
          label="Most answers per run"
          hint="How many questions the Manager may answer in one run. Empty: no limit."
          inputMode="numeric"
          value={cap}
          error={capValue === undefined ? `A whole number from 1 to ${ANSWER_CAP_MAX}, or empty.` : undefined}
          onChange={(e) => edit({ cap: e.target.value })}
          data-testid="loomwright-settings-cap"
        />
        <Button size="row" variant="primary" loading={busy} disabled={capValue === undefined || !dirty} onClick={() => void save()} data-testid="loomwright-settings-questions-save">
          Save question settings
        </Button>
      </div>
      <p className="loomwright-quiet">{`Saves ${autoKnown ? "auto mode, " : ""}the ticked questions and the per-run cap for this project only. Nothing changes until you save.`}</p>
      {saved ? (
        <p className="loomwright-note" role="status">
          Saved.
        </p>
      ) : dirty ? (
        <p className="loomwright-note" role="status" data-testid="loomwright-settings-questions-unsaved">
          You have unsaved changes.
        </p>
      ) : null}
      {problem === null ? null : (
        <p className="loomwright-problem" role="alert" data-testid="loomwright-settings-questions-problem">
          {problem}
        </p>
      )}
    </div>
  );
}

// ---- Run limit -------------------------------------------------------------------------------------------------------

function RunLimit({ api, pollMs }: Pick<TabProps, "api" | "pollMs">) {
  const polled = usePolledRead("settings-run-limit", () => readRunQueue(api), () => false, pollMs);
  const { read, reload } = polled;
  const limit = read.lastOk?.limit;
  // The owner's typing over the stored limit (`useOwnerDraft`): no read overwrites it. A re-read that did was a CI flake
  // on #402; an effect keyed on the stored value still ran after the first read was on screen (#436's mechanism).
  const box = useOwnerDraft<string>(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (limit === undefined) {
    const latest = read.latest;
    return <Note testId="loomwright-settings-limit-state">{latest === undefined || latest.kind === "ok" ? "Reading the run limit…" : `The run limit can't be read: ${replyProblem("GET /automate/run-queue", latest)}.`}</Note>;
  }
  const text = box.draft ?? (limit.runs_at_once === null ? "" : String(limit.runs_at_once));
  const value = wholeOrEmpty(text, 1, RUN_LIMIT_MAX);
  const save = async (): Promise<void> => {
    if (value === undefined) return;
    setBusy(true);
    setProblem(null);
    const reply = await setRunLimit(api, value);
    setBusy(false);
    if (reply.kind !== "ok") setProblem(refusalText(reply, "PUT /automate/run-queue/limit"));
    else box.saved();
    reload();
  };
  return (
    <div data-testid="loomwright-settings-limit" data-state={limit.state}>
      <p data-testid="loomwright-settings-limit-now">
        {limit.state === "set" ? `${limit.runs_at_once} ${limit.runs_at_once === 1 ? "run" : "runs"} at once, across every project.` : limit.state === "invalid" ? "The limit file can't be read, so runs start one at a time." : "Not set: one run at a time, across every project."}
      </p>
      <p className="loomwright-quiet" data-testid="loomwright-settings-limit-explain">
        {"How many /automate runs Studio runs at the same time, across all your projects (one per project at most: a checkout runs one at a time). It is not Loomwright's --limit (how many items one run works through; Loomwright's default is 5) or --parallel (lanes inside one run). A Start sets those per run under Options; left empty, a run works through up to 5 items, one after another."}
      </p>
      <div className="loomwright-queue-start-row">
        <TextField label="Runs at once" hint={`1 to ${RUN_LIMIT_MAX}; empty is not set (one at a time).`} inputMode="numeric" value={text} error={value === undefined ? `A whole number from 1 to ${RUN_LIMIT_MAX}, or empty.` : undefined} onChange={(e) => box.edit(e.target.value)} data-testid="loomwright-settings-limit-input" />
        <Button size="row" variant="secondary" loading={busy} disabled={value === undefined || value === limit.runs_at_once || box.settling} onClick={() => void save()} data-testid="loomwright-settings-limit-save">
          Save run limit
        </Button>
      </div>
      {problem === null ? null : (
        <p className="loomwright-problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

// ---- Stuck lanes (D87) ------------------------------------------------------------------------------------------------

/** The watchdog's period bounds (`PUT /automate/lane-watchdog`). */
export const WATCHDOG_MINUTES_MAX = 1440;

/** Each action in the owner's words. */
export const WATCHDOG_ACTION_WORDS: Readonly<Record<LaneWatchdogAction, string>> = Object.freeze({
  wake_or_card: "Wake the run's coordinator; if it can't be woken, or the wake didn't help, ask in Approvals",
  card: "Ask in Approvals only (never wake by itself)",
  off: "Off: do nothing (a stuck lane waits silently)",
});

function LaneWatchdog({ api, pollMs }: Pick<TabProps, "api" | "pollMs">) {
  const polled = usePolledRead("settings-lane-watchdog", () => readLaneWatchdog(api), () => false, pollMs);
  const { read, reload } = polled;
  const setting = read.lastOk?.setting;
  const form = useOwnerDraft<{ readonly minutes: string; readonly action: LaneWatchdogAction }>(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (setting === undefined) {
    const latest = read.latest;
    return <Note testId="loomwright-settings-watchdog-state">{latest === undefined || latest.kind === "ok" ? "Reading the stuck-lane setting…" : `The stuck-lane setting can't be read: ${replyProblem("GET /automate/lane-watchdog", latest)}.`}</Note>;
  }
  const shown = form.draft ?? { minutes: String(setting.effective.after_minutes), action: setting.effective.action };
  const minutes = wholeOrEmpty(shown.minutes, 1, WATCHDOG_MINUTES_MAX);
  const valid = typeof minutes === "number";
  const dirty = !form.settling && (minutes !== setting.effective.after_minutes || shown.action !== setting.effective.action);
  const write = async (value: { readonly after_minutes: number; readonly action: LaneWatchdogAction } | null): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const reply = await setLaneWatchdog(api, value);
    setBusy(false);
    if (reply.kind !== "ok") setProblem(refusalText(reply, "PUT /automate/lane-watchdog"));
    else form.saved();
    reload();
  };
  const def = setting.default;
  const now =
    setting.state === "set"
      ? `Set: after ${setting.effective.after_minutes} min. ${WATCHDOG_ACTION_WORDS[setting.effective.action]}.`
      : `${setting.state === "invalid" ? "The setting file can't be read, so the default runs" : "Not set, so the default runs"}: after ${def.after_minutes} min. ${WATCHDOG_ACTION_WORDS[def.action]}.`;
  return (
    <div data-testid="loomwright-settings-watchdog" data-state={setting.state}>
      <p data-testid="loomwright-settings-watchdog-now">{now}</p>
      <p className="loomwright-quiet">
        {"When a lane of a parallel run waits for its coordinator (held, stalled, held for load) with no card in Approvals and no wake coming, Studio acts after this many minutes, across every project. A held lane's own question goes to Approvals first, where the Manager can answer it."}
      </p>
      <div className="loomwright-queue-start-row">
        <TextField label="Minutes" hint={`1 to ${WATCHDOG_MINUTES_MAX}.`} inputMode="numeric" value={shown.minutes} error={valid ? undefined : `A whole number from 1 to ${WATCHDOG_MINUTES_MAX}.`} disabled={busy} onChange={(e) => form.edit({ ...shown, minutes: e.target.value })} data-testid="loomwright-settings-watchdog-minutes" />
        <SelectField label="Then" value={shown.action} disabled={busy} onChange={(e) => form.edit({ ...shown, action: e.target.value as LaneWatchdogAction })} data-testid="loomwright-settings-watchdog-action">
          {(Object.keys(WATCHDOG_ACTION_WORDS) as LaneWatchdogAction[]).map((a) => (
            <option key={a} value={a}>
              {WATCHDOG_ACTION_WORDS[a]}
            </option>
          ))}
        </SelectField>
      </div>
      <div className="loomwright-queue-start-row">
        <Button size="row" variant="secondary" loading={busy} disabled={!valid || !dirty} onClick={() => void (valid ? write({ after_minutes: minutes, action: shown.action }) : undefined)} data-testid="loomwright-settings-watchdog-save">
          Save stuck-lane setting
        </Button>
        {setting.state === "unset" ? null : (
          <Button size="row" variant="ghost" disabled={busy} onClick={() => void write(null)} data-testid="loomwright-settings-watchdog-default">
            Use the default
          </Button>
        )}
      </div>
      {problem === null ? null : (
        <p className="loomwright-problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

// ---- Answers ---------------------------------------------------------------------------------------------------------

/** One Manager answer: who answered which question of which run, the answer, and each citation (file and quote). */
export function AnswerItem({ answer, showRun }: { readonly answer: ManagerAnswer; readonly showRun: boolean }) {
  return (
    <li className="loomwright-item loomwright-answer" data-testid="loomwright-answer" data-answer={answer.id}>
      <span className="loomwright-quiet">{`${timeText(answer.at)} · ${safe(answer.by)} answered ${answer.kind === RUN_STOP_QUESTION ? "a run's question" : safe(answer.kind)}${showRun ? ` in ${safe(answer.run_id)}` : ""}${answer.mode === "auto" ? " (auto mode)" : ""}`}</span>
      <span className="loomwright-item-evidence">{`Q: ${safe(answer.question)}`}</span>
      <span className="loomwright-item-evidence">
        <Badge tone="ok">Answer</Badge>
        {` ${safe(answer.answer)}`}
      </span>
      {answer.reason === undefined ? null : <span className="loomwright-item-evidence" data-testid="loomwright-answer-reason">{`Why: ${safe(answer.reason)}`}</span>}
      {answer.post_merge_validation === undefined ? null : (
        <span className="loomwright-item-evidence" data-testid="loomwright-answer-follow-up">{`Check after the merge: ${safe(answer.post_merge_validation)}${answer.follow_up_task === undefined ? "" : ` (task ${answer.follow_up_task})`}`}</span>
      )}
      {answer.citations.map((c, i) => (
        <span key={i} className="loomwright-item-evidence loomwright-quiet" data-testid="loomwright-answer-citation">
          <span className="loomwright-mono">{safe(c.file)}</span>
          {`: "${safe(c.quote)}"`}
        </span>
      ))}
    </li>
  );
}

function Answers({ api, workspace, pollMs }: Pick<TabProps, "api" | "workspace" | "pollMs">) {
  const { read } = usePolledRead(`settings-answers:${workspace}`, () => readManagerAnswers(api, workspace), () => false, pollMs);
  const body = read.lastOk;
  if (body === undefined) {
    const latest = read.latest;
    return <Note testId="loomwright-settings-answers-state">{latest === undefined || latest.kind === "ok" ? "Reading the Manager's answers…" : `The Manager's answers can't be read: ${replyProblem("GET /loomwright/workspaces/:id/manager/answers", latest)}.`}</Note>;
  }
  if (body.answers.length === 0) return <Note testId="loomwright-settings-answers-none">The Manager has answered no question in this project.</Note>;
  return (
    <ul className="loomwright-items" aria-label="The Manager's answers" data-testid="loomwright-settings-answers">
      {body.answers.map((a) => (
        <AnswerItem key={a.id} answer={a} showRun />
      ))}
    </ul>
  );
}

// ---- Merge overlap (D80) ---------------------------------------------------------------------------------------------

/** The largest simple-conflict limit the form takes (the kernel's `SIMPLE_LINE_MAX`). */
export const SIMPLE_LIMIT_MAX = 9999;

/** The mode choices, Loomwright's default first. */
export const OVERLAP_MODES: readonly { readonly mode: MergeOverlapMode; readonly label: string }[] = Object.freeze([
  { mode: "warn", label: "Warn (default)" },
  { mode: "refuse", label: "Refuse" },
  { mode: "off", label: "Off" },
]);

/** The merge-overlap form as typed. */
interface OverlapForm {
  readonly mode: MergeOverlapMode;
  readonly files: string;
  readonly hunks: string;
  readonly lines: string;
}

/** A whole number from 0 to `SIMPLE_LIMIT_MAX`, or undefined. */
function limitOf(text: string): number | undefined {
  const t = text.trim();
  if (!/^[0-9]{1,4}$/.test(t)) return undefined;
  return Number(t);
}

function MergeOverlapSettings({ api, workspace, pollMs }: Pick<TabProps, "api" | "workspace" | "pollMs">) {
  const polled = usePolledRead(`settings-merge-overlap:${workspace}`, () => readOverlapPolicy(api, workspace), () => false, pollMs);
  const { read, reload } = polled;
  const body = read.lastOk;
  const form = useOwnerDraft<OverlapForm>(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  if (body === undefined) {
    const latest = read.latest;
    return <Note testId="loomwright-settings-overlap-state">{latest === undefined || latest.kind === "ok" ? "Reading the merge-overlap setting…" : `The merge-overlap setting can't be read: ${replyProblem("GET /loomwright/workspaces/:id/merge-overlap/policy", latest)}.`}</Note>;
  }
  if (!body.supported) return <Note testId="loomwright-settings-overlap-unsupported">{safe(body.why ?? "This Loomwright doesn't check merges against lanes; update Loomwright.")}</Note>;
  const policy = body.policy;
  if (policy === null) return <Note testId="loomwright-settings-overlap-unread">{safe(body.why ?? "Loomwright's merge-overlap setting can't be read now.")}</Note>;
  const shown: OverlapForm = form.draft ?? { mode: policy.mode, files: String(policy.simple.max_files), hunks: String(policy.simple.max_hunks), lines: String(policy.simple.max_hunk_lines) };
  const edit = (change: Partial<OverlapForm>): void => {
    form.edit({ ...shown, ...change });
    setSaid(null);
  };
  const files = limitOf(shown.files);
  const hunks = limitOf(shown.hunks);
  const lines = limitOf(shown.lines);
  const valid = files !== undefined && hunks !== undefined && lines !== undefined;
  const dirty = !form.settling && (shown.mode !== policy.mode || files !== policy.simple.max_files || hunks !== policy.simple.max_hunks || lines !== policy.simple.max_hunk_lines);
  const save = async (): Promise<void> => {
    if (!valid) return;
    setBusy(true);
    setProblem(null);
    setSaid(null);
    const reply = await saveOverlapPolicy(api, workspace, { mode: shown.mode, simple: { max_files: files, max_hunks: hunks, max_hunk_lines: lines } });
    setBusy(false);
    if (reply.kind !== "ok") setProblem(refusalText(reply, "PUT /loomwright/workspaces/:id/merge-overlap/policy"));
    else {
      setSaid(reply.body.line === "" ? "Saved." : `Saved. Loomwright: ${safe(reply.body.line)}`);
      form.saved();
    }
    reload();
  };
  const err = (v: number | undefined): string | undefined => (v === undefined ? `A whole number from 0 to ${SIMPLE_LIMIT_MAX}.` : undefined);
  return (
    <div data-testid="loomwright-settings-overlap" data-mode={policy.mode} data-source={policy.source}>
      <p data-testid="loomwright-settings-overlap-now">
        {`${body.repo === null ? "" : `${safe(body.repo)}: `}${MODE_WORDS[policy.mode] ?? safe(policy.mode)}${policy.source === "default" ? " Nothing is set, so this is Loomwright's default." : ""}`}
      </p>
      {policy.note === null ? null : <Note testId="loomwright-settings-overlap-note">{`Loomwright: ${safe(policy.note)}`}</Note>}
      <fieldset className="loomwright-kinds" disabled={busy} data-testid="loomwright-settings-overlap-modes">
        <legend className="loomwright-label">When a merge overlaps a live lane</legend>
        {OVERLAP_MODES.map((m) => (
          <label key={m.mode} className="loomwright-kind">
            <input type="radio" name={`merge-overlap-${workspace}`} value={m.mode} checked={shown.mode === m.mode} onChange={() => edit({ mode: m.mode })} data-testid={`loomwright-settings-overlap-mode-${m.mode}`} />
            <span>
              {m.label}
              <span className="loomwright-quiet">{` ${(MODE_WORDS[m.mode] ?? "").replace(/^[^:]+: /, "")}`}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <p className="loomwright-quiet">A conflict is simple when it stays within all three limits; anything larger, or a binary or delete conflict, is complex. Refuse holds only a complex one. One small hunk can still clash in meaning, so every overlap lists its files.</p>
      <div className="loomwright-queue-start-row">
        <TextField label="Most files" hint="Conflicted files in a simple conflict." inputMode="numeric" value={shown.files} error={err(files)} disabled={busy} onChange={(e) => edit({ files: e.target.value })} data-testid="loomwright-settings-overlap-files" />
        <TextField label="Most hunks" hint="Conflict hunks in all." inputMode="numeric" value={shown.hunks} error={err(hunks)} disabled={busy} onChange={(e) => edit({ hunks: e.target.value })} data-testid="loomwright-settings-overlap-hunks" />
        <TextField label="Most lines a hunk" hint="Both sides counted." inputMode="numeric" value={shown.lines} error={err(lines)} disabled={busy} onChange={(e) => edit({ lines: e.target.value })} data-testid="loomwright-settings-overlap-lines" />
      </div>
      <div className="loomwright-queue-start-row">
        <Button size="row" variant="primary" loading={busy} disabled={!valid || !dirty} onClick={() => void save()} data-testid="loomwright-settings-overlap-save">
          Save merge-overlap setting
        </Button>
      </div>
      <p className="loomwright-quiet">{`Saved by Loomwright for this repo, so a merge from any checkout of it reads the same setting. Nothing changes until you save.`}</p>
      {said !== null ? (
        <p className="loomwright-note" role="status" data-testid="loomwright-settings-overlap-saved">
          {said}
        </p>
      ) : dirty ? (
        <p className="loomwright-note" role="status" data-testid="loomwright-settings-overlap-unsaved">
          You have unsaved changes.
        </p>
      ) : null}
      {problem === null ? null : (
        <p className="loomwright-problem" role="alert" data-testid="loomwright-settings-overlap-problem">
          {problem}
        </p>
      )}
    </div>
  );
}

// ---- The tab ---------------------------------------------------------------------------------------------------------

/** The placeholder where the merge setting will go (lq4/lq7 parked by the owner, 2026-12-06). */
export const MERGE_PLACEHOLDER = "Merging: not set up in Studio yet; merge PRs by hand.";

export function ProjectSettingsTab({ api, workspace, pollMs }: TabProps) {
  // Switching the project keeps this tab mounted with a new `workspace` (review r4-4). A project's unsaved form state
  // (the Manager pick, the question settings draft) belongs to that project, so those two are keyed by it and each
  // project gets a fresh instance: an edit made for one is never shown, or saved, against another. The run limit is
  // global, so it stays unkeyed and its unsaved edit survives the switch.
  return (
    <div className="loomwright-area loomwright-settings" data-testid="loomwright-run-settings">
      <section className="loomwright-group" aria-label="Manager">
        <h3 className="loomwright-label">Manager</h3>
        <ManagerPicker key={workspace} api={api} workspace={workspace} pollMs={pollMs} />
      </section>
      <section className="loomwright-group" aria-label="Questions">
        <h3 className="loomwright-label">Questions the Manager answers</h3>
        <QuestionSettings key={workspace} api={api} workspace={workspace} pollMs={pollMs} />
      </section>
      <section className="loomwright-group" aria-label="Run limit">
        <h3 className="loomwright-label">Run limit</h3>
        <RunLimit api={api} pollMs={pollMs} />
      </section>
      <section className="loomwright-group" aria-label="Stuck lanes">
        <h3 className="loomwright-label">Stuck lanes</h3>
        <LaneWatchdog api={api} pollMs={pollMs} />
      </section>
      <section className="loomwright-group" aria-label="Merging">
        <h3 className="loomwright-label">Merging</h3>
        <Note testId="loomwright-settings-merge">{MERGE_PLACEHOLDER}</Note>
        <MergeOverlapSettings key={workspace} api={api} workspace={workspace} pollMs={pollMs} />
      </section>
      <section className="loomwright-group" aria-label="The Manager's answers">
        <h3 className="loomwright-label">The Manager's answers</h3>
        <Answers api={api} workspace={workspace} pollMs={pollMs} />
      </section>
    </div>
  );
}
