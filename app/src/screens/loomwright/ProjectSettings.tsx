// lq5, D202: two sections of a project's Settings, Merging and lanes (`ProjectSettingsTab`) and Manager and questions
// (`ManagerQuestionsTab`). What the owner sets for this project's `/automate` runs, each through its own
// owner route (the kernel refuses every one of these writes to a kernel-started session, invariant 3):
//
//   Manager     the project's slot (lq2, D56): any crew member, or none. `PUT …/manager`; the kernel checks the charter
//               and its refusal (for example `manager_scope_too_broad` naming the gaps) shows in words. The status line
//               above the tabs (`ManagerStatus`) keeps Wright's drafting flow; this is the plain picker.
//   Questions   who answers (D203): the Manager all of them (auto mode), or only the kinds the owner ticks (lq3, D57),
//               `PUT …/manager/questions`. The kinds are the active install's gate catalog, in Loomwright's own words:
//               policy-answerable codes have a box, the others are in one fold, plus Studio's "a run stops on a question". No
//               default ships: an empty list answers nothing, and the tab says so. D100: there is no per-run answer cap (the owner,
//               2026-12-15: "we need to get rid of this cap"), so the tab has no cap field and says "no limit".
//               Auto mode (D65), off by default: the Manager answers every run question, human-only ones included, and
//               hands the owner only risky ones or diversions; approval cards stay the owner's. Shown only when the
//               kernel reports it, and sent only then.
//   (Run limit  D55's runs at once is one machine setting, so it is not here: its one control is the Loomwright
//               overview's, beside "Watch this machine" (`./RunLimit.tsx`; owner, 2026-12-13). The Queue tab shows it.)
//   PRs from lanes  D99: one PR for the wave or one for each lane, Loomwright's per-repo automation-profile key `wave` (`./WaveSetting.tsx`):
//               On (Loomwright's default) or Off (each lane gets its own PR, no wave PR), read through the cockpit
//               report `automation-profile.get` and saved through the cockpit action `automation-profile.set` on the
//               owner's Save (`PUT …/wave-mode`; the kernel refuses a kernel-started session). An install that doesn't
//               answer the key shows why, and no control.
//   Merging     D119, D203: who merges a PR, Loomwright's automation-profile key `merge` (`./MergeSetting.tsx`): Loomwright
//               when everything is green (auto), the owner by hand (never), or Loomwright's default (ask, the PR made
//               ready for the owner), read and saved as the wave setting is. Every run of the project reads it in
//               Loomwright; Studio never merges. Lanes already running keep the value they read at lane-create.
//   Cleanup     D151: the project's close-out cleanup setting, Loomwright's automation-profile key `cleanup`
//               (`./CleanupSetting.tsx`): "Leftovers after a merge", cleared where safe (auto) or Loomwright's
//               default (ask), read and saved as the merge setting is. Loomwright reads it at each close-out.
//   Path lists  D172: Loomwright's owner-only `risk_paths` ("Paths you always merge yourself") and `append_files` ("Files
//               many items may add to at once") (`./PathListSetting.tsx`), one entry per line, read and saved as the cleanup
//               setting is. Unset says "Not set: Loomwright's built-in check"; Studio fills in no list. A row shows only
//               when the active install declares its key.
//   Lanes       D175: Loomwright's owner-only `parallel` ("Lanes at once in a new run", `./LaneDefaultSetting.tsx`): one
//               at a time (0) or 2 to 10, read and saved as the path lists are; Loomwright reads it only while each
//               lane opens its own PR, so with one PR for the wave the picker is off and says why.
//   Item states D193: whether Studio reads this project's Loomwright item list again by itself after a change
//               (`./ItemRefreshSetting.tsx`), off until the owner turns it on. Studio's own setting, kept by the kernel.
//   Overlaps    D80: "If a merge clashes with a running lane": tell (Loomwright's default), hold or don't check, and the three
//               limits of a simple conflict, read with Loomwright's `merge-overlap-policy get` for the project's repo and
//               saved on the owner's Save through Loomwright's one writer (`merge-overlap-policy set … --owner-command`,
//               `PUT …/merge-overlap/policy`; the kernel refuses a kernel-started session). Nothing is written unasked:
//               the form shows Loomwright's own values (its defaults 2 files / 3 hunks / 20 lines when nothing is set).
//               An install without MERGE_OVERLAP_JSON v1 shows that it doesn't check, and no form.
//   Standing    D120: the owner's standing answers (`./StandingAnswers.tsx`), each with Undo; made from a card.
//   (Answers    every answer the Manager gave is in Insights (`./ManagerAnswers.tsx`, D203); here only their count.)
//
// Catalog, crew and model text renders as React text only. Nothing here decides a default.
import { type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ManagerAnswer, MergeOverlapMode, ProjectQuestionSettingsResponse, RosterEntry, StudioBridge } from "../../api/contract";
import { WRIGHT_ID } from "../../components/Avatar/Avatar";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { SelectField, TextField } from "../../components/Input/Input";
import { safe } from "../settings/model";
import { replyFailed } from "../schedules/model";
import { readManager, readManagerAnswers, readOverlapPolicy, readQuestionSettings, saveOverlapPolicy, saveHelpHoldMinutes, saveQuestionSettings, send, setManager, usePolledRead, type PolledRead } from "./cockpit-api";
import { dayText, timeText } from "./model";
import { workspaceLink } from "./route";
import { AboutToggle, type Choice, ChoiceList, Note, OldRead, ROW_READING, ROW_UNREAD, SettingList, SettingPanel, SettingRow, Unread } from "./parts";
import { ItemRefreshSetting } from "./ItemRefreshSetting";
import type { TabProps } from "./ProjectTabs";
import { MergeSetting, mergeFacts, useMergeRead } from "./MergeSetting";
import { CleanupSetting } from "./CleanupSetting";
import { PathListSetting, usePathListRead } from "./PathListSetting";
import { LaneDefaultSetting } from "./LaneDefaultSetting";
import { StandingAnswers } from "./StandingAnswers";
import { WaveSetting, repoLine, sourceWords, useWaveRead } from "./WaveSetting";
import { useDraft, useKept } from "../../shell/navigation";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";

/** Studio's own kind: a run session ended its turn on a question (lq3). */
export const RUN_STOP_QUESTION = "run_stop_question";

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
export function useOwnerDraft<D>(polled: Pick<PolledRead<unknown>, "lastOkSeq" | "readsStarted"> & { readonly key: string }): { readonly draft: D | null; readonly edit: (next: D, unchanged?: boolean) => void; readonly undo: () => void; readonly saved: () => void; readonly settling: boolean } {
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
  // An edit after the accepted save is newer than what the kernel stored: it cancels the pending clear. D203: an edit
  // back to the stored value (`unchanged`) is no edit, so nothing is left marked unsaved; not while a save settles, when
  // the value on show is still the one before it.
  const edit = useCallback((next: D, unchanged = false) => {
    if (unchanged && latest.current.savedAt === null) {
      setDraft(null);
      return;
    }
    setSavedAt(null);
    setDraft(next);
  }, [setDraft]);
  const undo = useCallback(() => {
    setSavedAt(null);
    setDraft(null);
  }, [setDraft]);
  return { draft: landed ? null : draft, edit, undo, saved, settling: savedAt !== null && !landed };
}

// ---- Manager ---------------------------------------------------------------------------------------------------------

function ManagerPicker({ api, workspace, pollMs }: Pick<TabProps, "api" | "workspace" | "pollMs">) {
  const manager = usePolledRead(`settings-manager:${workspace}`, () => readManager(api, workspace), () => false, pollMs);
  const roster = usePolledRead(`settings-roster`, () => send<{ readonly agents: readonly RosterEntry[] }>(api, { method: "GET", path: "/agents" }), () => false, pollMs);
  // The owner's pick: a crew member's id, NO_MANAGER, or null for "what is stored".
  const [picked, setPicked] = useDraft<string | null>(`settings-manager:${workspace}:picked`, null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  const current = manager.read.lastOk?.manager ?? null;
  // Wright never fills the slot (the kernel refuses it); every other crew member is offered and the kernel checks it.
  const crew = (roster.read.lastOk?.agents ?? []).filter((a) => a.id !== WRIGHT_ID);
  const write = async (agent: string | null): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const reply = await setManager(api, workspace, agent);
    setBusy(false);
    if (reply.kind !== "ok") setProblem(replyFailed(reply, { action: "Set the project's Manager", request: "PUT /loomwright/workspaces/:id/manager", undone: "nothing was changed", check: "Look at the setting before you change it again." }));
    else setPicked(null);
    manager.reload();
  };
  if (manager.read.lastOk === undefined)
    return <SettingRow title="Manager" testId="loomwright-settings-manager-row" status={<Unread testId="loomwright-settings-manager-state" polled={manager} reading="Reading the Manager…" failed="Can't read who the Manager is. This does not mean there is none." route="GET /loomwright/workspaces/:id/manager" />} about={MANAGER_ABOUT} />;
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
      <OldRead testId="loomwright-settings-manager-old" route="GET /loomwright/workspaces/:id/manager" polled={manager} />
      {crew.length === 0 && roster.read.lastOk !== undefined ? <Note testId="loomwright-settings-manager-none">{current === null ? "No crew member to pick yet. Switching automation on asks Wright to draft one." : "No other crew member to switch to."}</Note> : null}
      <FailureText failure={problem} className="loomwright-problem" testId="loomwright-settings-manager-problem" />
    </SettingRow>
  );
}

/** D139: the Manager row's About, from what the slot does here (lq2, lq3, D56). Plain text so a test can read it whole. */
export const MANAGER_ABOUT =
  "The Manager is the crew member that runs this project's automation: it answers a run's questions as you choose below, and its page runs start as its own sessions, on its own model and limits. Any crew member but Wright can fill the slot. Studio checks the member's charter first and refuses one whose charter grants what a Manager may not, naming what it grants. Without a Manager, Start is off on the Queue tab.";

/** The Manager picker's value for "no Manager". A crew member's id is never empty. */
const NO_MANAGER = "";

// ---- Questions -------------------------------------------------------------------------------------------------------

/**
 * Why a kind can't be ticked: Loomwright marks it the owner's, or never lets a policy answer it, or it is a saved tick
 * that can't be used now (this Loomwright no longer has it, or its list can't be read).
 */
export type KindLock = "yours" | "never" | "lost";

/** One row of the kinds list: a catalog code (or Studio's kind) in words, whether it can be ticked, and what it offers. */
export interface KindRow {
  readonly kind: string;
  /** Loomwright's own words for it, or its code when it gives none. */
  readonly label: string;
  /** The code, where the label is words. */
  readonly code: string | null;
  readonly detail: string;
  readonly selectable: boolean;
  readonly lock: KindLock | null;
}

/** Every kind the owner sees: Studio's own, then each catalog code in catalog order, then any saved kind the catalog no longer has. */
export function kindRows(settings: ProjectQuestionSettingsResponse): KindRow[] {
  const selectable = new Set(settings.selectable);
  const own = selectable.has(RUN_STOP_QUESTION);
  const rows: KindRow[] = [{ kind: RUN_STOP_QUESTION, label: "A run stops on a question", code: null, detail: "A run session ended its turn asking you something.", selectable: own, lock: own ? null : "never" }];
  if ("codes" in settings.catalog) {
    for (const c of settings.catalog.codes) {
      const ok = selectable.has(c.code);
      const words = c.purpose === undefined || c.purpose === "" ? null : safe(c.purpose);
      rows.push({
        kind: c.code,
        label: words ?? safe(c.code),
        code: words === null ? null : safe(c.code),
        detail: c.labels.length === 0 ? "" : `Options: ${c.labels.map((l) => safe(l)).join(" / ")}`,
        selectable: ok,
        lock: ok ? null : c.policy === "allowed" || c.policy === "auto" ? "never" : "yours",
      });
    }
  }
  for (const saved of settings.allowed_kinds) {
    if (rows.some((r) => r.kind === saved.kind)) continue;
    rows.push({ kind: saved.kind, label: safe(saved.kind), code: null, detail: "", selectable: false, lock: "lost" });
  }
  return rows;
}

function KindWords({ row }: { readonly row: KindRow }) {
  return (
    <span className="loomwright-kind-words">
      <span>
        <span className={row.code === null && row.kind !== RUN_STOP_QUESTION ? "loomwright-mono" : undefined}>{row.label}</span>
        {row.code === null ? null : (
          <>
            {" "}
            <span className="loomwright-mono loomwright-kind-code">{row.code}</span>
          </>
        )}
      </span>
      {row.detail === "" ? null : <span className="loomwright-quiet">{row.detail}</span>}
    </span>
  );
}

/** The kinds no tick can hand over, in one fold: the ones Loomwright marks the owner's, then the ones no policy answers. */
function LockedKinds({ rows }: { readonly rows: readonly KindRow[] }) {
  const groups = [
    { lock: "yours", title: "Loomwright marks these for you alone" },
    { lock: "never", title: "Loomwright never lets a setting answer these" },
  ] as const;
  return (
    <details className="loomwright-kinds-locked" data-testid="loomwright-settings-kinds-locked">
      <summary>
        <span className="loomwright-strong">{`${rows.length} other ${rows.length === 1 ? "kind always comes" : "kinds always come"} to you`}</span>{" "}
        <span className="loomwright-quiet">{`Loomwright doesn't let ${rows.length === 1 ? "it" : "them"} be ticked`}</span>
      </summary>
      {groups.map(({ lock, title }) => {
        const some = rows.filter((r) => r.lock === lock);
        return some.length === 0 ? null : (
          <div key={lock}>
            <h4>{title}</h4>
            <ul>
              {some.map((r) => (
                <li key={r.kind}>
                  <KindWords row={r} />
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </details>
  );
}

const HELP_HOLD_CHOICES = [5, 10, 15, 30, 60, 120, 240] as const;

/** D206: how long the Manager waits after "Help me decide" brings its help. Saved as it is picked. */
function HelpHoldSetting({ api, workspace, minutes, reload }: Pick<TabProps, "api" | "workspace"> & { readonly minutes: number; readonly reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  const choices = [...new Set([...HELP_HOLD_CHOICES, minutes])].sort((a, b) => a - b);
  const pick = async (next: number): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const reply = await saveHelpHoldMinutes(api, workspace, next);
    setBusy(false);
    if (reply.kind !== "ok") setProblem(replyFailed(reply, { action: "Save how long a question waits", request: "PUT /loomwright/workspaces/:id/manager/help-hold", undone: "nothing was changed", check: "Look at the setting before you change it again." }));
    reload();
  };
  const title = "After “Help me decide”, the Manager waits";
  return (
    <SettingRow
      title={title}
      testId="loomwright-settings-help-hold"
      status={<p className="loomwright-setting-now">Counted from when the help arrives. Then it may answer that question again, and Studio tells you. Saved as soon as you pick it.</p>}
      control={
        <SelectField label={title} value={String(minutes)} disabled={busy} onChange={(e) => void pick(Number(e.target.value))} data-testid="loomwright-settings-help-hold-minutes">
          {choices.map((m) => (
            <option key={m} value={m}>{`${m} minutes`}</option>
          ))}
        </SelectField>
      }
    >
      <FailureText failure={problem} className="loomwright-problem" />
    </SettingRow>
  );
}

/** The question settings form: ticked kinds and auto mode (D100: no cap). */
interface QuestionForm {
  readonly kinds: ReadonlySet<string>;
  readonly auto: boolean;
}

type Answerer = "all" | "ticked";
const ANSWERERS: readonly Choice<Answerer>[] = Object.freeze([
  { value: "all", title: "The Manager answers them all", detail: "Auto mode. It hands you only what is risky or leaves the plan." },
  { value: "ticked", title: "The Manager answers only the kinds I tick", detail: "Everything else waits for you." },
]);

const useQuestionsRead = (api: StudioBridge, workspace: number, pollMs: number): PolledRead<ProjectQuestionSettingsResponse> => usePolledRead(`settings-questions:${workspace}`, () => readQuestionSettings(api, workspace), () => false, pollMs);

/** Loomwright's own words for each kind of question, by code. */
const wordsOf = (settings: ProjectQuestionSettingsResponse | undefined): Readonly<Record<string, string>> =>
  settings === undefined || !("codes" in settings.catalog) ? {} : Object.fromEntries(settings.catalog.codes.map((c) => [c.code, c.purpose ?? ""]));

/** What auto mode did so far. Read only while auto mode is on show; one answer is read, for the counts beside it. */
function SoFar({ api, workspace, pollMs, ticked }: Pick<TabProps, "api" | "workspace" | "pollMs"> & { readonly ticked: number }) {
  const polled = usePolledRead(`settings-answers-count:${workspace}`, () => readManagerAnswers(api, workspace, { limit: "1" }), () => false, pollMs);
  const body = polled.read.lastOk;
  return (
    <div data-testid="loomwright-settings-so-far">
      <h4>So far in this project</h4>
      {body === undefined ? (
        <Unread testId="loomwright-settings-so-far-state" polled={polled} reading="Reading the Manager's answers…" failed="Can't read the Manager's answers, so the count is not known." route="GET /loomwright/workspaces/:id/manager/answers" />
      ) : (
        <>
          {body.total === undefined ? null : <p>{soFarWords(body.total, body.first_at ?? null, body.handed ?? 0)}</p>}
          <OldRead testId="loomwright-settings-so-far-old" route="GET /loomwright/workspaces/:id/manager/answers" polled={polled} words="Newer answers may be missing." />
        </>
      )}
      <p>
        <a className="loomwright-link" href={workspaceLink(workspace, "insights")}>
          See the answers in Insights
        </a>
      </p>
      {ticked === 0 ? null : <p className="loomwright-quiet" data-testid="loomwright-settings-kinds-kept">{`Your ${ticked} ticked ${ticked === 1 ? "kind is" : "kinds are"} kept for when you switch this off.`}</p>}
    </div>
  );
}

function soFarWords(total: number, firstAt: string | null, handed: number): string {
  if (total === 0) return handed === 0 ? "The Manager has answered no question here yet." : `The Manager has answered no question here yet, and handed ${handed} to you.`;
  return `The Manager answered ${total} ${total === 1 ? "question" : "questions"}${firstAt === null ? "" : ` since ${dayText(firstAt)}`}, and handed ${handed} to you.`;
}

function QuestionSettings({ api, workspace, pollMs, polled }: Pick<TabProps, "api" | "workspace" | "pollMs"> & { readonly polled: PolledRead<ProjectQuestionSettingsResponse> }) {
  const { read, reload } = polled;
  const settings = read.lastOk;
  const form = useOwnerDraft<QuestionForm>(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [saved, setSaved] = useState(false);
  const [open, setOpen] = useKept(`about:settings-questions:${workspace}`, false);
  const headId = useId();
  const aboutId = useId();
  const frame = (body: ReactNode, data: Readonly<Record<`data-${string}`, string | undefined>> = {}) => (
    <section className="loomwright-machine-list" aria-labelledby={headId} data-testid="loomwright-settings-questions" {...data}>
      <div className="loomwright-choice-card">
        <div className="loomwright-setting-head">
          <h3 id={headId} className="loomwright-setting-title">
            {"Who answers a run's questions"}
          </h3>
          <AboutToggle open={open} controls={aboutId} onToggle={() => setOpen((o) => !o)} testId="loomwright-settings-questions-about" />
        </div>
        <div id={aboutId} className="loomwright-about-body loomwright-setting-about" hidden={!open}>
          <p>{"The Manager must quote its evidence for every answer: the run, its lanes, Loomwright's own record or the PR's facts. There is no limit on how many it answers in a run. To abandon, delete, dismiss or waive something it must also give a reason, and a waived step gets a check to run after the merge."}</p>
          <p>{"In auto mode it also answers the questions Loomwright marks for you alone, and the questions of the session that runs the lanes. Approvals always stay yours. It is off unless you switch it on."}</p>
        </div>
        {body}
      </div>
    </section>
  );
  if (settings === undefined)
    return frame(<Unread testId="loomwright-settings-questions-state" polled={polled} reading="Reading who answers…" failed="Can't read who answers, so auto mode may be on or off." route="GET /loomwright/workspaces/:id/manager/questions" shape="text" count={3} />);
  // What the form shows: the owner's edit, else what the kernel holds.
  const { kinds, auto } = form.draft ?? { kinds: new Set(settings.allowed_kinds.map((k) => k.kind)), auto: settings.auto_mode === true };
  const rows = kindRows(settings);
  const pickable = rows.filter((r) => r.selectable);
  const locked = rows.filter((r) => r.lock === "yours" || r.lock === "never");
  const lost = rows.filter((r) => r.lock === "lost");
  const savedKinds = new Set(settings.allowed_kinds.filter((k) => pickable.some((r) => r.kind === k.kind)).map((k) => k.kind));
  // D65: a kernel that reports auto mode takes it; an older one never sees the key.
  const autoKnown = settings.auto_mode !== undefined;
  // Whether a form differs from what the kernel holds (only pickable kinds are ever sent).
  const differs = (f: QuestionForm): boolean => {
    const ticks = pickable.filter((r) => f.kinds.has(r.kind));
    return ticks.length !== savedKinds.size || ticks.some((r) => !savedKinds.has(r.kind)) || (autoKnown && f.auto !== settings.auto_mode);
  };
  const edit = (change: Partial<QuestionForm>): void => {
    const next = { kinds, auto, ...change };
    form.edit(next, !differs(next));
    setSaved(false);
  };
  const ticked = pickable.filter((r) => kinds.has(r.kind)).length;
  const dirty = !form.settling && differs({ kinds, auto });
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
    // Only kinds the owner can pick now are sent; a saved kind that can't be used now is dropped on save, as the note says.
    const allowed = pickable.filter((r) => kinds.has(r.kind)).map((r) => r.kind);
    const reply = await saveQuestionSettings(api, workspace, { allowed_kinds: allowed, ...(autoKnown ? { auto_mode: auto } : {}) });
    setBusy(false);
    // A refused save keeps the owner's edit on screen; an accepted one gives way to the read that follows.
    if (reply.kind !== "ok") setProblem(replyFailed(reply, { action: "Save which questions the Manager answers", request: "PUT /loomwright/workspaces/:id/manager/questions", undone: "nothing was changed", check: "Look at the setting before you change it again." }));
    else {
      setSaved(true);
      form.saved();
    }
    reload();
  };
  return frame(
    <>
      {autoKnown ? <ChoiceList labelledBy={headId} choices={ANSWERERS} value={auto ? "all" : "ticked"} disabled={busy} onPick={(next) => edit({ auto: next === "all" })} testId="loomwright-settings-auto" /> : null}
      <OldRead testId="loomwright-settings-questions-old" route="GET /loomwright/workspaces/:id/manager/questions" polled={polled} />
      {settings.answers_nothing || (settings.manager_grant_missing ?? []).length === 0 ? null : (
        <Note testId="loomwright-settings-grant-missing">
          The Manager can't answer or hand a question back to you yet: its charter doesn't include the job "Answer run questions", so Studio doesn't wake it for questions. Wright has been asked to draft that change; approve it in Approvals and the Manager starts answering.
        </Note>
      )}
      {"error" in settings.catalog ? <Note testId="loomwright-settings-catalog-error">{`Can't read Loomwright's list of questions (${safe(settings.catalog.error)}). Your saved ticks are kept as long as you don't save here.`}</Note> : null}
      {lost.length === 0 ? null : (
        <Note testId="loomwright-settings-kinds-lost">
          {`${lost.length} ${lost.length === 1 ? "kind" : "kinds"} you ticked before ${"error" in settings.catalog ? "can't be checked now" : lost.length === 1 ? "is no longer one this Loomwright asks" : "are no longer ones this Loomwright asks"}, so saving here drops ${lost.length === 1 ? "it" : "them"}: ${lost.map((r) => r.label).join(", ")}.`}
        </Note>
      )}
      {auto && autoKnown ? (
        <div className="loomwright-outcomes">
          <div data-testid="loomwright-settings-still-yours">
            <h4>Still comes to you</h4>
            <ul>
              <li>
                <strong>Approvals</strong>: pushing, opening a PR, changing settings or what a crew member may do
              </li>
              <li>
                <strong>Risky questions</strong>, and ones that leave the plan
              </li>
              <li>
                <strong>Choices that throw work away</strong>, where Loomwright marks them yours
              </li>
              <li>
                <strong>Any question about a lane you stopped</strong>
              </li>
              <li>
                <strong>Any question you hold</strong>
                {" with “Leave for me”"}
              </li>
            </ul>
          </div>
          <SoFar api={api} workspace={workspace} pollMs={pollMs} ticked={ticked} />
        </div>
      ) : (
        <>
          <fieldset className="loomwright-kinds" disabled={busy}>
            <legend className="loomwright-sr-only">Kinds of question the Manager may answer</legend>
            <div className="loomwright-bar loomwright-kinds-bar">
              <span className="loomwright-strong" data-testid="loomwright-settings-kinds-count">
                {ticked === 0 ? "Nothing ticked, so every question comes to you" : `${ticked} of ${pickable.length} kinds ticked`}
              </span>
              <span>
                <Button size="row" variant="ghost" disabled={ticked === pickable.length} onClick={() => setAll(true)} data-testid="loomwright-settings-kinds-all">
                  Tick all
                </Button>
                <Button size="row" variant="ghost" disabled={ticked === 0} onClick={() => setAll(false)} data-testid="loomwright-settings-kinds-none">
                  Clear all
                </Button>
              </span>
            </div>
            {pickable.map((r) => (
              <label key={r.kind} className="loomwright-kind" data-testid="loomwright-settings-kind" data-kind={r.kind}>
                <input type="checkbox" checked={kinds.has(r.kind)} onChange={() => toggle(r.kind)} />
                <KindWords row={r} />
              </label>
            ))}
          </fieldset>
          {locked.length === 0 ? null : <LockedKinds rows={locked} />}
          {"error" in settings.catalog ? null : <p className="loomwright-quiet">{`From Loomwright ${safe(settings.catalog.version)}'s list of questions.`}</p>}
        </>
      )}
      <div className="loomwright-save-bar">
        {dirty ? (
          <span role="status" data-testid="loomwright-settings-questions-unsaved">
            Not saved yet. This counts for this project only.
          </span>
        ) : saved ? (
          <span role="status">Saved.</span>
        ) : (
          <span className="loomwright-quiet">For this project only. Nothing changes until you save.</span>
        )}
        {dirty || busy ? (
          <span className="loomwright-save-actions">
            <Button variant="ghost" disabled={busy} onClick={() => { form.undo(); setProblem(null); }} data-testid="loomwright-settings-questions-undo">
              Undo
            </Button>
            <Button variant="primary" loading={busy} disabled={!dirty} onClick={() => void save()} aria-label="Save who answers" data-testid="loomwright-settings-questions-save">
              Save
            </Button>
          </span>
        ) : null}
      </div>
      <FailureText failure={problem} className="loomwright-problem" testId="loomwright-settings-questions-problem" />
    </>,
    { "data-answers-nothing": settings.answers_nothing ? "true" : undefined, "data-auto": settings.auto_mode === true ? "true" : undefined, "data-allowed": String(settings.allowed_kinds.length) },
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

// ---- Merge overlap (D80) ---------------------------------------------------------------------------------------------

/** The largest simple-conflict limit the form takes (the kernel's `SIMPLE_LINE_MAX`). */
export const SIMPLE_LIMIT_MAX = 9999;

/** The mode choices, Loomwright's default first, and what each does. */
export const OVERLAP_MODES: readonly { readonly mode: MergeOverlapMode; readonly label: string; readonly effect: string }[] = Object.freeze([
  { mode: "warn", label: "Tell me and merge (default)", effect: "You are told, and the merge goes on. The lane sorts it out when it catches up." },
  { mode: "refuse", label: "Hold a large clash", effect: "A large clash holds the merge. A small one goes on, and the lane sorts it out when it catches up." },
  { mode: "off", label: "Don't check", effect: "Merges are not compared with running lanes." },
]);

const OVERLAP_TITLE = "If a merge clashes with a running lane";
const OVERLAP_WHEN = "It counts from the next merge.";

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
    <p>A clash is small when it stays within all three limits. Anything larger, or a clash over a binary or deleted file, is large. Only holding looks at the size.</p>
    <p>Even a small clash can change what the code means, so every one lists its files.</p>
    {repoLine(repo)}
  </>
);

/** What a mode does; a mode this app doesn't know shows as Loomwright names it. */
const overlapEffect = (mode: MergeOverlapMode): string => OVERLAP_MODES.find((m) => m.mode === mode)?.effect ?? safe(mode);

function MergeOverlapSettings({ api, workspace, pollMs }: Pick<TabProps, "api" | "workspace" | "pollMs">) {
  const polled = usePolledRead(`settings-merge-overlap:${workspace}`, () => readOverlapPolicy(api, workspace), () => false, pollMs);
  const { read, reload } = polled;
  const body = read.lastOk;
  const form = useOwnerDraft<OverlapForm>(polled);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [open, setOpen] = useKept(`settings-merge-overlap:${workspace}:open`, false);
  const limitsId = useId();
  const title = OVERLAP_TITLE;
  if (body === undefined)
    return <SettingRow title={title} testId="loomwright-settings-overlap-row" status={<Unread testId="loomwright-settings-overlap-state" polled={polled} reading={ROW_READING} failed={ROW_UNREAD} route="GET /loomwright/workspaces/:id/merge-overlap/policy" />} about={overlapAbout(null)} />;
  if (!body.supported) return <SettingRow title={title} testId="loomwright-settings-overlap-row" status={<Note testId="loomwright-settings-overlap-unsupported">{safe(body.why ?? "This Loomwright doesn't check merges against lanes; update Loomwright.")}</Note>} />;
  const policy = body.policy;
  if (policy === null) return <SettingRow title={title} testId="loomwright-settings-overlap-row" status={<Note testId="loomwright-settings-overlap-unread">{safe(body.why ?? "Loomwright's merge-overlap setting can't be read now.")}</Note>} about={overlapAbout(body.repo)} />;
  const stored: OverlapForm = { mode: policy.mode, files: String(policy.simple.max_files), hunks: String(policy.simple.max_hunks), lines: String(policy.simple.max_hunk_lines) };
  const shown: OverlapForm = form.draft ?? stored;
  const limitsChanged = shown.files !== stored.files || shown.hunks !== stored.hunks || shown.lines !== stored.lines;
  const limitsOpen = open || limitsChanged;
  const edit = (change: Partial<OverlapForm>): void => {
    const next = { ...shown, ...change };
    form.edit(next, next.mode === stored.mode && next.files === stored.files && next.hunks === stored.hunks && next.lines === stored.lines);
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
    if (reply.kind !== "ok") setProblem(replyFailed(reply, { action: "Save what counts as a simple overlap", request: "PUT /loomwright/workspaces/:id/merge-overlap/policy", undone: "nothing was changed", check: "Look at the setting before you change it again." }));
    else {
      setSaid(`Saved. ${OVERLAP_WHEN}${reply.body.line === "" ? "" : ` Loomwright: ${safe(reply.body.line)}`}`);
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
              {`Not saved yet. ${OVERLAP_WHEN}`}
            </span>
          ) : (
            sourceWords(policy.source === "default" ? "default" : "profile")
          )}
        </p>
      }
      control={
        <SelectField label={title} value={shown.mode} disabled={busy} onChange={(e) => edit({ mode: e.target.value as MergeOverlapMode })} data-testid="loomwright-settings-overlap-mode">
          {OVERLAP_MODES.map((m) => (
            <option key={m.mode} value={m.mode}>
              {m.label}
            </option>
          ))}
        </SelectField>
      }
      actionShown={(dirty && valid) || busy}
      action={
        <Button variant="primary" loading={busy} disabled={!valid || !dirty} onClick={() => void save()} aria-label="Save merge-overlap setting" data-testid="loomwright-settings-overlap-save">
          Save
        </Button>
      }
      about={overlapAbout(body.repo)}
    >
      <div className="loomwright-small-clash">
        <button type="button" className="loomwright-inline-action" aria-expanded={limitsOpen} aria-controls={limitsId} onClick={() => setOpen(!limitsOpen)}>
          What counts as a small clash
        </button>
        {limitsOpen ? (
          <form
            id={limitsId}
            className="loomwright-setting-pair loomwright-setting-limits"
            aria-label="Limits of a small clash"
            onSubmit={(e) => {
              e.preventDefault();
              if (valid && dirty) void save();
            }}
          >
            {limit("Most files", "files", shown.files, files, "files")}
            {limit("Most places in all", "places in all", shown.hunks, hunks, "hunks")}
            {limit("Most lines in each place", "lines in each place", shown.lines, lines, "lines")}
            {/* Enter in a field saves; three fields need a submit button for that, and Save is the visible one. */}
            <button type="submit" hidden tabIndex={-1} aria-hidden="true" />
          </form>
        ) : null}
      </div>
      <OldRead testId="loomwright-settings-overlap-old" route="GET /loomwright/workspaces/:id/merge-overlap/policy" polled={polled} />
      {policy.note === null ? null : <Note testId="loomwright-settings-overlap-note">{`Loomwright: ${safe(policy.note)}`}</Note>}
      {said === null ? null : (
        <p className="loomwright-note" role="status" data-testid="loomwright-settings-overlap-saved">
          {said}
        </p>
      )}
      <FailureText failure={problem} className="loomwright-problem" testId="loomwright-settings-overlap-problem" />
    </SettingRow>
  );
}

// ---- The tab ---------------------------------------------------------------------------------------------------------

export function ProjectSettingsTab({ api, workspace, pollMs }: TabProps) {
  // Switching the project keeps a section mounted with a new `workspace` (review r4-4). A project's unsaved form state
  // belongs to that project, so a section is keyed by it and each project gets a fresh one: an edit made for one is
  // never shown, or saved, against another.
  return <MergingAndLanes key={workspace} api={api} workspace={workspace} pollMs={pollMs} />;
}

function MergingAndLanes({ api, workspace, pollMs }: Pick<TabProps, "api" | "workspace" | "pollMs">) {
  // D203: read once each here, for their own rows and for what the merge choice says will happen.
  const merge = useMergeRead(api, workspace, pollMs);
  const wave = useWaveRead(api, workspace, pollMs);
  const risk = usePathListRead(api, workspace, pollMs, "risk_paths");
  const append = usePathListRead(api, workspace, pollMs, "append_files");
  const stored = merge.read.lastOk?.merge;
  return (
    <div className="loomwright-area loomwright-settings" data-testid="loomwright-run-settings">
      <div className="loomwright-machine-list" data-testid="loomwright-settings-merging">
        <MergeSetting api={api} workspace={workspace} polled={merge} facts={mergeFacts(wave.read.lastOk?.wave, risk.read.lastOk?.risk_paths)} />
        <PathListSetting api={api} workspace={workspace} polled={risk} listKey="risk_paths" merges={stored?.state !== "available" || stored.value === "auto"} />
      </div>
      <SettingList title="After and around a merge" testId="loomwright-settings-after-merge">
        <CleanupSetting api={api} workspace={workspace} pollMs={pollMs} />
        <MergeOverlapSettings api={api} workspace={workspace} pollMs={pollMs} />
      </SettingList>
      <SettingList title="Lanes" note="when a run works on several items at once" testId="loomwright-settings-lanes">
        <WaveSetting api={api} workspace={workspace} polled={wave} />
        <LaneDefaultSetting api={api} workspace={workspace} pollMs={pollMs} wave={wave.read.lastOk?.wave} />
        <PathListSetting api={api} workspace={workspace} polled={append} listKey="append_files" />
      </SettingList>
      <SettingList title="This project's list of items" testId="loomwright-settings-items">
        <ItemRefreshSetting api={api} workspace={workspace} pollMs={pollMs} />
      </SettingList>
    </div>
  );
}

export function ManagerQuestionsTab({ api, workspace, pollMs }: TabProps) {
  return <ManagerAndQuestions key={workspace} api={api} workspace={workspace} pollMs={pollMs} />;
}

function ManagerAndQuestions({ api, workspace, pollMs }: Pick<TabProps, "api" | "workspace" | "pollMs">) {
  const questions = useQuestionsRead(api, workspace, pollMs);
  return (
    <div className="loomwright-area loomwright-settings" data-testid="loomwright-manager-questions">
      <div className="loomwright-machine-list" data-testid="loomwright-settings-manager-list">
        <ManagerPicker api={api} workspace={workspace} pollMs={pollMs} />
      </div>
      <QuestionSettings api={api} workspace={workspace} pollMs={pollMs} polled={questions} />
      {questions.read.lastOk?.help_hold_minutes === undefined ? null : (
        <div className="loomwright-machine-list">
          <HelpHoldSetting api={api} workspace={workspace} minutes={questions.read.lastOk.help_hold_minutes} reload={questions.reload} />
        </div>
      )}
      <SettingPanel title="Standing answers" note="always the same answer, given before the Manager is asked">
        <StandingAnswers api={api} workspace={workspace} pollMs={pollMs} words={wordsOf(questions.read.lastOk)} />
      </SettingPanel>
    </div>
  );
}
