// lq5, D202: two sections of a project's Settings, Merging and lanes (`ProjectSettingsTab`) and Manager and questions
// (`ManagerQuestionsTab`). What the owner sets for this project's `/automate` runs, each through its own
// owner route (the kernel refuses every one of these writes to a kernel-started session, invariant 3):
//
//   Manager     the project's slot (lq2, D56): any crew member, or none. `PUT …/manager`; the kernel checks the charter
//               and its refusal (for example `manager_scope_too_broad` naming the gaps) shows in words. The status line
//               above the tabs (`ManagerStatus`) keeps Wright's drafting flow; this is the plain picker.
//   Questions   the kinds the Manager may answer (lq3, D57), `PUT …/manager/questions`. The choices
//               are the active install's gate catalog: policy-answerable codes are selectable, human-only and
//               policy-exempt codes are listed but can't be picked, plus Studio's "a run stops on a question". No
//               default ships: an empty list answers nothing, and the tab says so. D100: there is no per-run answer cap (the owner,
//               2026-12-15: "we need to get rid of this cap"), so the tab has no cap field and says "no limit".
//               Auto mode (D65), off by default: the Manager answers every run question, human-only ones included, and
//               hands the owner only risky ones or diversions; approval cards stay the owner's. Shown only when the
//               kernel reports it, and sent only then.
//   (Run limit  D55's runs at once is one machine setting, so it is not here: its one control is the Loomwright
//               overview's, beside "Watch this machine" (`./RunLimit.tsx`; owner, 2026-12-13). The Queue tab shows it.)
//   Parallel runs  D99: the wave PR switch, Loomwright's per-repo automation-profile key `wave` (`./WaveSetting.tsx`):
//               On (Loomwright's default) or Off (each lane gets its own PR, no wave PR), read through the cockpit
//               report `automation-profile.get` and saved through the cockpit action `automation-profile.set` on the
//               owner's Save (`PUT …/wave-mode`; the kernel refuses a kernel-started session). An install that doesn't
//               answer the key shows why, and no control.
//   Merging     D119: the project's one merge setting, Loomwright's automation-profile key `merge` (`./MergeSetting.tsx`):
//               "Merge automatically when everything is green" (auto), "I merge by hand" (never), or Loomwright's default
//               (ask, the PR parked ready), read and saved as the wave switch is. Every run of the project reads it in
//               Loomwright; Studio never merges. Lanes already running keep the value they read at lane-create.
//   Cleanup     D151: the project's close-out cleanup setting, Loomwright's automation-profile key `cleanup`
//               (`./CleanupSetting.tsx`): "Clean up safe leftovers after a merge without asking" (auto) or Loomwright's
//               default (ask), read and saved as the merge setting is. Loomwright reads it at each close-out.
//   Path lists  D172: Loomwright's owner-only `risk_paths` ("Paths that make a PR high-risk") and `append_files` ("Files
//               many items append to") (`./PathListSetting.tsx`), one entry per line, read and saved as the cleanup
//               setting is. Unset says "Not set: Loomwright's built-in check"; Studio fills in no list. A row shows only
//               when the active install declares its key.
//   Lanes       D175: Loomwright's owner-only `parallel` ("Lanes at once in a new run", `./LaneDefaultSetting.tsx`): Not
//               set (0) or 2 to 10, read and saved as the path lists are; Loomwright reads it only while Wave PR is
//               off, so under Wave PR on the picker is off and says why.
//   Item states D193: whether Studio reads this project's Loomwright item list again by itself after a change
//               (`./ItemRefreshSetting.tsx`), off until the owner turns it on. Studio's own setting, kept by the kernel.
//   Overlaps    D80: "When a merge overlaps a live lane": Warn (Loomwright's default), Refuse or Off, and the three
//               limits of a simple conflict, read with Loomwright's `merge-overlap-policy get` for the project's repo and
//               saved on the owner's Save through Loomwright's one writer (`merge-overlap-policy set … --owner-command`,
//               `PUT …/merge-overlap/policy`; the kernel refuses a kernel-started session). Nothing is written unasked:
//               the form shows Loomwright's own values (its defaults 2 files / 3 hunks / 20 lines when nothing is set).
//               An install without MERGE_OVERLAP_JSON v1 shows that it doesn't check, and no form.
//   Standing    D120: the owner's standing answers (`./StandingAnswers.tsx`), each with Undo; made from a card.
//   Answers     every answer the Manager gave, with its question, citations, run and time (lq3), read only.
//
// Catalog, crew and model text renders as React text only. Nothing here decides a default.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ManagerAnswer, MergeOverlapMode, ProjectQuestionSettingsResponse, RosterEntry } from "../../api/contract";
import { MODE_WORDS } from "./MergeOverlap";
import { WRIGHT_ID } from "../../components/Avatar/Avatar";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { SelectField, TextField } from "../../components/Input/Input";
import { safe } from "../settings/model";
import { type Reply } from "../schedules/model";
import { readManager, readManagerAnswers, readOverlapPolicy, readQuestionSettings, replyProblem, saveOverlapPolicy, saveHelpHoldMinutes, saveQuestionSettings, send, setManager, usePolledRead, type PolledRead } from "./cockpit-api";
import { timeText } from "./model";
import { About, Note, ReadNote, SettingList, SettingPanel, SettingRow } from "./parts";
import { ItemRefreshSetting } from "./ItemRefreshSetting";
import type { TabProps } from "./ProjectTabs";
import { MergeSetting } from "./MergeSetting";
import { CleanupSetting } from "./CleanupSetting";
import { PathListSetting } from "./PathListSetting";
import { LaneDefaultSetting } from "./LaneDefaultSetting";
import { StandingAnswers } from "./StandingAnswers";
import { WaveSetting, repoLine, sourceWords } from "./WaveSetting";
import { useDraft } from "../../shell/navigation";

/** Studio's own kind: a run session ended its turn on a question (lq3). */
export const RUN_STOP_QUESTION = "run_stop_question";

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
 * The edit is kept by the read's `key` (D191), so it is there on a fresh visit too; `key` is required, so two settings
 * can't share one. A screen left between the accepted save and its read forgets the edit it saved, never a newer one.
 *
 * Why no effect copies the read into the form: a passive `useEffect` runs after the read is already on screen. A tick
 * made in that gap was overwritten by the effect, so the save sent nothing ticked (a CI flake on #436, about 1 run in
 * 10 under load), and every idle re-read (15 s) wiped an edit the owner had not saved yet.
 */
export function useOwnerDraft<D>(polled: Pick<PolledRead<unknown>, "lastOkSeq" | "readsStarted"> & { readonly key: string }): { readonly draft: D | null; readonly edit: (next: D) => void; readonly saved: () => void; readonly settling: boolean } {
  const { lastOkSeq, readsStarted } = polled;
  const [draft, setDraft] = useDraft<D | null>(`unsaved:${polled.key}`, null);
  // How many reads had started when the save was accepted; a good answer from a later read means the post-save read landed.
  const [savedAt, setSavedAt] = useState<number | null>(null);
  // This render already shows the read; the layout effect forgets the draft before the owner can act on it.
  const landed = savedAt !== null && lastOkSeq !== undefined && lastOkSeq > savedAt;
  useLayoutEffect(() => {
    if (!landed) return;
    setSavedAt(null);
    setDraft(null);
  }, [landed, setDraft]);
  const latest = useRef({ draft, savedAt });
  latest.current = { draft, savedAt };
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
      if (latest.current.savedAt !== null) setDraft(null);
    };
  }, [setDraft]);
  const saved = useCallback(() => {
    if (left.current) setDraft((now) => (now === latest.current.draft ? null : now));
    else setSavedAt(readsStarted());
  }, [readsStarted, setDraft]);
  // An edit after the accepted save is newer than what the kernel stored: it cancels the pending clear.
  const edit = useCallback((next: D) => {
    setSavedAt(null);
    setDraft(next);
  }, [setDraft]);
  return { draft: landed ? null : draft, edit, saved, settling: savedAt !== null && !landed };
}

// ---- Manager ---------------------------------------------------------------------------------------------------------

function ManagerPicker({ api, workspace, pollMs }: Pick<TabProps, "api" | "workspace" | "pollMs">) {
  const manager = usePolledRead(`settings-manager:${workspace}`, () => readManager(api, workspace), () => false, pollMs);
  const roster = usePolledRead(`settings-roster`, () => send<{ readonly agents: readonly RosterEntry[] }>(api, { method: "GET", path: "/agents" }), () => false, pollMs);
  // The owner's pick: a crew member's id, NO_MANAGER, or null for "what is stored".
  const [picked, setPicked] = useDraft<string | null>(`settings-manager:${workspace}:picked`, null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const current = manager.read.lastOk?.manager ?? null;
  // Wright never fills the slot (the kernel refuses it); every other crew member is offered and the kernel checks it.
  const crew = (roster.read.lastOk?.agents ?? []).filter((a) => a.id !== WRIGHT_ID);
  const write = async (agent: string | null): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const reply = await setManager(api, workspace, agent);
    setBusy(false);
    if (reply.kind !== "ok") setProblem(refusalText(reply, "PUT /loomwright/workspaces/:id/manager"));
    else setPicked(null);
    manager.reload();
  };
  if (manager.read.lastOk === undefined) {
    const latest = manager.read.latest;
    return <SettingRow title="Manager" testId="loomwright-settings-manager-row" status={<ReadNote testId="loomwright-settings-manager-state" latest={latest} reading="Reading the Manager…" failed="The Manager can't be read" route="GET /loomwright/workspaces/:id/manager" />} about={MANAGER_ABOUT} />;
  }
  const stored = current ?? NO_MANAGER;
  const choice = picked !== null && (picked === NO_MANAGER || crew.some((a) => a.id === picked)) ? picked : stored;
  const changed = choice !== stored;
  return (
    <SettingRow
      title="Manager"
      testId="loomwright-settings-manager"
      state={current === null ? "none" : "set"}
      data={{ "data-manager": current ?? "" }}
      status={<p className="loomwright-setting-now">{current === null ? "Start is off on the Queue tab until you pick one." : "Its page runs start as its own sessions, on its own model and limits."}</p>}
      control={
        <SelectField label="Manager" value={choice} disabled={busy} onChange={(e) => setPicked(e.target.value === stored ? null : e.target.value)} data-testid="loomwright-settings-manager-pick">
          <option value={NO_MANAGER}>No Manager</option>
          {crew.map((a) => (
            <option key={a.id} value={a.id}>
              {`${safe(a.display_name)}${a.status === "active" ? "" : ` (${safe(a.status)})`}`}
            </option>
          ))}
        </SelectField>
      }
      about={MANAGER_ABOUT}
      actionShown={changed || busy}
      action={
        choice === NO_MANAGER ? (
          <Button variant="primary" loading={busy} disabled={!changed} onClick={() => void write(null)} data-testid="loomwright-settings-manager-clear">
            Remove
          </Button>
        ) : (
          <Button variant="primary" loading={busy} disabled={!changed} onClick={() => void write(choice)} data-testid="loomwright-settings-manager-set">
            {current === null ? "Make Manager" : "Change"}
          </Button>
        )
      }
    >
      {crew.length === 0 && roster.read.lastOk !== undefined ? <Note testId="loomwright-settings-manager-none">{current === null ? "No crew member to pick yet. Switching automation on asks Wright to draft one." : "No other crew member to switch to."}</Note> : null}
      {problem === null ? null : (
        <p className="loomwright-problem" role="alert" data-testid="loomwright-settings-manager-problem">
          {problem}
        </p>
      )}
    </SettingRow>
  );
}

/** D139: the Manager row's About, from what the slot does here (lq2, lq3, D56). Plain text so a test can read it whole. */
export const MANAGER_ABOUT =
  "The Manager is the crew member that runs this project's automation: it answers the kinds of run questions you tick below, and its page runs start as its own sessions, on its own model and limits. Any crew member but Wright can fill the slot. Studio checks the member's charter first and refuses one whose charter grants what a Manager may not, naming what it grants. Without a Manager, Start is off on the Queue tab.";

/** The Manager picker's value for "no Manager". A crew member's id is never empty. */
const NO_MANAGER = "";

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

const HELP_HOLD_CHOICES = [5, 10, 15, 30, 60, 120, 240] as const;

/** D206: how long the Manager waits after "Help me decide" brings its help. Saved as it is picked. */
function HelpHoldSetting({ api, workspace, minutes, reload }: Pick<TabProps, "api" | "workspace"> & { readonly minutes: number; readonly reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const choices = [...new Set([...HELP_HOLD_CHOICES, minutes])].sort((a, b) => a - b);
  const pick = async (next: number): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const reply = await saveHelpHoldMinutes(api, workspace, next);
    setBusy(false);
    if (reply.kind !== "ok") setProblem(refusalText(reply, "PUT /loomwright/workspaces/:id/manager/help-hold"));
    reload();
  };
  return (
    <div data-testid="loomwright-settings-help-hold">
      <label className="loomwright-kind">
        <span>After &quot;Help me decide&quot;, the Manager waits</span>
        <select className="field-control" value={minutes} disabled={busy} onChange={(e) => void pick(Number(e.target.value))} data-testid="loomwright-settings-help-hold-minutes">
          {choices.map((m) => (
            <option key={m} value={m}>{`${m} minutes`}</option>
          ))}
        </select>
      </label>
      <p className="loomwright-quiet">Counted from when the help arrives. Then it may answer that question again, and Studio tells you. Saved as soon as you pick it.</p>
      {problem === null ? null : (
        <p className="loomwright-problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

/** The question settings form: ticked kinds and auto mode (D100: no cap). */
interface QuestionForm {
  readonly kinds: ReadonlySet<string>;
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
    return <ReadNote testId="loomwright-settings-questions-state" latest={latest} reading="Reading the question settings…" failed="The question settings can't be read" route="GET /loomwright/workspaces/:id/manager/questions" shape="text" count={3} />;
  }
  // What the form shows: the owner's edit, else what the kernel holds.
  const { kinds, auto } = form.draft ?? { kinds: new Set(settings.allowed_kinds.map((k) => k.kind)), auto: settings.auto_mode === true };
  const edit = (change: Partial<QuestionForm>): void => {
    form.edit({ kinds, auto, ...change });
    setSaved(false);
  };
  const rows = kindRows(settings);
  const pickable = rows.filter((r) => r.selectable);
  const locked = rows.filter((r) => !r.selectable);
  // Whether the form differs from what the kernel holds (only pickable kinds are ever sent).
  const savedKinds = new Set(settings.allowed_kinds.filter((k) => pickable.some((r) => r.kind === k.kind)).map((k) => k.kind));
  const tickedKinds = pickable.filter((r) => kinds.has(r.kind)).map((r) => r.kind);
  // D65: a kernel that reports auto mode takes it; an older one never sees the key.
  const autoKnown = settings.auto_mode !== undefined;
  const dirty = !form.settling && (tickedKinds.length !== savedKinds.size || tickedKinds.some((k) => !savedKinds.has(k)) || (autoKnown && auto !== settings.auto_mode));
  const toggle = (kind: string): void => {
    const next = new Set(kinds);
    if (next.has(kind)) next.delete(kind);
    else next.add(kind);
    edit({ kinds: next });
  };
  const setAll = (on: boolean): void => edit({ kinds: on ? new Set(pickable.map((r) => r.kind)) : new Set() });
  const save = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    setSaved(false);
    // Only kinds the owner can pick now are sent; a saved kind the catalog no longer offers is dropped on save.
    const allowed = rows.filter((r) => r.selectable && kinds.has(r.kind)).map((r) => r.kind);
    const reply = await saveQuestionSettings(api, workspace, { allowed_kinds: allowed, ...(autoKnown ? { auto_mode: auto } : {}) });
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
            <span>Let the Manager answer every run question for this project, human-only ones included; approval cards stay yours</span>
          </label>
          <About label="What auto mode answers">
          <p data-testid="loomwright-settings-auto-words">
            This includes the questions Loomwright marks human-only, which only you answer otherwise (for example LP-CLARIFY, LP-APPROACH, SUP-OVERLAP, AUT-WAIVE and AUT-DISMISS), and the coordinator's own questions. The Manager hands you only the ones it judges risky or a diversion from the plan. Every answer quotes the run, its lanes, Loomwright's state or the PR's facts. Abandoning, deleting, dismissing or waiving needs a stated reason, and a waived step gets a check to run after the merge. Approval cards (push, pull request, merge, settings, charter changes) always stay yours. Off unless you switch it on.
          </p>
          </About>
        </fieldset>
      ) : null}
      <p data-testid="loomwright-settings-questions-summary" data-auto={settings.auto_mode === true ? "true" : undefined}>
        {settings.auto_mode === true
          ? `Auto mode is on: the Manager answers every run question, human-only ones included, each with a citation, with no limit on how many in a run. It hands you only risky questions and diversions; approval cards stay yours.`
          : settings.answers_nothing
          ? "The Manager answers nothing here: every question stays yours. Pick kinds to let it answer."
          : `The Manager may answer ${settings.allowed_kinds.length} ${settings.allowed_kinds.length === 1 ? "kind" : "kinds"}, each with a citation, with no limit on how many in a run.`}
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
      {settings.help_hold_minutes === undefined ? null : <HelpHoldSetting api={api} workspace={workspace} minutes={settings.help_hold_minutes} reload={reload} />}
      <div className="loomwright-save-bar">
        <span className="loomwright-quiet">{`For this project only${autoKnown ? ": auto mode and the ticked questions" : ""}. Nothing changes until you save.`}</span>
        <span className="loomwright-setting-action" data-shown={dirty || busy ? "true" : "false"}>
          <Button variant="primary" loading={busy} disabled={!dirty} onClick={() => void save()} data-testid="loomwright-settings-questions-save">
            Save question settings
          </Button>
        </span>
      </div>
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
    return <ReadNote testId="loomwright-settings-answers-state" latest={latest} reading="Reading the Manager's answers…" failed="The Manager's answers can't be read" route="GET /loomwright/workspaces/:id/manager/answers" shape="rows" count={3} />;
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

const overlapAbout = (repo: string | null) => (
  <>
    <p>A conflict is simple when it stays within all three limits; anything larger, or a binary or delete conflict, is complex. Refuse holds only a complex one. One small hunk can still clash in meaning, so every overlap lists its files.</p>
    <p>Files: conflicted files in a simple conflict. Hunks: conflict hunks in all. Lines: the most lines a hunk, both sides counted. Each a whole number from 0 to {SIMPLE_LIMIT_MAX}.</p>
    <p>Saved by Loomwright for this repo, so a merge from any checkout of it reads the same setting.</p>
    {repoLine(repo)}
  </>
);

/** A mode's effect, without its "Warn:" (the picker shows that). */
function overlapEffect(mode: MergeOverlapMode): string {
  return (MODE_WORDS[mode] ?? safe(mode)).replace(/^[^:]+: /, "");
}

function MergeOverlapSettings({ api, workspace, pollMs }: Pick<TabProps, "api" | "workspace" | "pollMs">) {
  const polled = usePolledRead(`settings-merge-overlap:${workspace}`, () => readOverlapPolicy(api, workspace), () => false, pollMs);
  const { read, reload } = polled;
  const body = read.lastOk;
  const form = useOwnerDraft<OverlapForm>(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const title = "Merge overlaps a live lane";
  if (body === undefined) {
    const latest = read.latest;
    return <SettingRow title={title} testId="loomwright-settings-overlap-row" status={<ReadNote testId="loomwright-settings-overlap-state" latest={latest} reading="Reading the merge-overlap setting…" failed="The merge-overlap setting can't be read" route="GET /loomwright/workspaces/:id/merge-overlap/policy" />} about={overlapAbout(null)} />;
  }
  if (!body.supported) return <SettingRow title={title} testId="loomwright-settings-overlap-row" status={<Note testId="loomwright-settings-overlap-unsupported">{safe(body.why ?? "This Loomwright doesn't check merges against lanes; update Loomwright.")}</Note>} />;
  const policy = body.policy;
  if (policy === null) return <SettingRow title={title} testId="loomwright-settings-overlap-row" status={<Note testId="loomwright-settings-overlap-unread">{safe(body.why ?? "Loomwright's merge-overlap setting can't be read now.")}</Note>} about={overlapAbout(body.repo)} />;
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
  const limit = (label: string, unit: string, value: string, n: number | undefined, key: "files" | "hunks" | "lines") => (
    <span className="loomwright-setting-unit">
      <TextField label={label} inputMode="numeric" value={value} error={err(n)} disabled={busy} onChange={(e) => edit({ [key]: e.target.value })} data-testid={`loomwright-settings-overlap-${key}`} />
      <span aria-hidden="true">{unit}</span>
    </span>
  );
  return (
    <SettingRow
      title={title}
      testId="loomwright-settings-overlap"
      data={{ "data-mode": policy.mode, "data-source": policy.source }}
      status={
        <p className="loomwright-setting-now" data-testid="loomwright-settings-overlap-now">
          {`${overlapEffect(shown.mode)} `}
          {dirty ? (
            <span role="status" data-testid="loomwright-settings-overlap-unsaved">
              Not saved yet.
            </span>
          ) : (
            sourceWords(policy.source === "default" ? "default" : "profile")
          )}
        </p>
      }
      control={
        <form
          className="loomwright-setting-stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && dirty) void save();
          }}
        >
          <SelectField label="When a merge overlaps a live lane" value={shown.mode} disabled={busy} onChange={(e) => edit({ mode: e.target.value as MergeOverlapMode })} data-testid="loomwright-settings-overlap-mode">
            {OVERLAP_MODES.map((m) => (
              <option key={m.mode} value={m.mode} title={MODE_WORDS[m.mode]}>
                {m.label}
              </option>
            ))}
          </SelectField>
          <span className="loomwright-setting-pair loomwright-setting-limits" role="group" aria-label="Simple conflict limits">
            {limit("Most files", "files", shown.files, files, "files")}
            {limit("Most hunks", "hunks", shown.hunks, hunks, "hunks")}
            {limit("Most lines a hunk", "lines", shown.lines, lines, "lines")}
          </span>
        </form>
      }
      actionShown={(dirty && valid) || busy}
      action={
        <Button variant="primary" loading={busy} disabled={!valid || !dirty} onClick={() => void save()} aria-label="Save merge-overlap setting" data-testid="loomwright-settings-overlap-save">
          Save
        </Button>
      }
      about={overlapAbout(body.repo)}
    >
      {policy.note === null ? null : <Note testId="loomwright-settings-overlap-note">{`Loomwright: ${safe(policy.note)}`}</Note>}
      {said === null ? null : (
        <p className="loomwright-note" role="status" data-testid="loomwright-settings-overlap-saved">
          {said}
        </p>
      )}
      {problem === null ? null : (
        <p className="loomwright-problem" role="alert" data-testid="loomwright-settings-overlap-problem">
          {problem}
        </p>
      )}
    </SettingRow>
  );
}

// ---- The tab ---------------------------------------------------------------------------------------------------------

export function ProjectSettingsTab({ api, workspace, pollMs }: TabProps) {
  // Switching the project keeps a section mounted with a new `workspace` (review r4-4). A project's unsaved form state
  // (the Manager pick, the question settings draft) belongs to that project, so those two are keyed by it and each
  // project gets a fresh instance: an edit made for one is never shown, or saved, against another.
  return (
    <div className="loomwright-area loomwright-settings" data-testid="loomwright-run-settings">
      {/* D139: the project's own settings, one list of rows like "This machine" on the overview. */}
      <SettingList title="This project" note="Applies to this project's runs" testId="loomwright-settings-project">
        <WaveSetting key={`wave:${workspace}`} api={api} workspace={workspace} pollMs={pollMs} />
        <MergeSetting key={`merge:${workspace}`} api={api} workspace={workspace} pollMs={pollMs} />
        <CleanupSetting key={`cleanup:${workspace}`} api={api} workspace={workspace} pollMs={pollMs} />
        <PathListSetting key={`risk_paths:${workspace}`} api={api} workspace={workspace} pollMs={pollMs} listKey="risk_paths" />
        <PathListSetting key={`append_files:${workspace}`} api={api} workspace={workspace} pollMs={pollMs} listKey="append_files" />
        <LaneDefaultSetting key={`lane_default:${workspace}`} api={api} workspace={workspace} pollMs={pollMs} />
        <ItemRefreshSetting key={`item_refresh:${workspace}`} api={api} workspace={workspace} pollMs={pollMs} />
        <MergeOverlapSettings key={`overlap:${workspace}`} api={api} workspace={workspace} pollMs={pollMs} />
      </SettingList>
    </div>
  );
}

export function ManagerQuestionsTab({ api, workspace, pollMs }: TabProps) {
  return (
    <div className="loomwright-area loomwright-settings" data-testid="loomwright-manager-questions">
      <SettingList title="This project" note="Applies to this project's runs" testId="loomwright-settings-manager-list">
        <ManagerPicker key={`manager:${workspace}`} api={api} workspace={workspace} pollMs={pollMs} />
      </SettingList>
      <SettingPanel title="Questions the Manager answers">
        <QuestionSettings key={workspace} api={api} workspace={workspace} pollMs={pollMs} />
      </SettingPanel>
      <SettingPanel title="Standing answers">
        <StandingAnswers key={workspace} api={api} workspace={workspace} pollMs={pollMs} />
      </SettingPanel>
      <SettingPanel title="The Manager's answers">
        <Answers api={api} workspace={workspace} pollMs={pollMs} />
      </SettingPanel>
    </div>
  );
}
