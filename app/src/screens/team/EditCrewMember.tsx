// Edit (D198): the New crew member form, prefilled, for one agent, with one Save. What changes is listed beside it
// before anything is saved, each row with Undo.
//
// - The kernel holds the rules (`kernel/src/agents/edit.ts`): it names what a save gives the member and refuses it until
//   the owner confirms exactly that; it refuses a save when anything changed since the form opened. This form only shows
//   both, and keeps what was typed.
// - Studio's browser (D230) and writing in other chats (D273) are turned on here and nowhere else, for Wright too.
// - Wright's form has its model, effort, limits, browser and other chats, and says why the rest is fixed.
// - A `role.md` the owner edited by hand is theirs: its wording is not offered here.
//
// Every kernel string is a React text child (invariant 3).
import { ReadSentence, type Unread } from "../../components/Failure/ReadFailure";
import { type ChangeEvent, type KeyboardEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import type { AgentEditResponse, RosterEntry, StudioBridge } from "../../api/contract";
import { AtLimit } from "../../components/AtLimit/AtLimit";
import { Avatar } from "../../components/Avatar/Avatar";
import { Button } from "../../components/Button/Button";
import { Dialog } from "../../components/Dialog/Dialog";
import { SelectField, TextField } from "../../components/Input/Input";
import { Loading, SkeletonLines } from "../../components/Loader/Loader";
import { useDraft } from "../../shell/navigation";
import { type SaveOutcome, fetchAgentEdit, saveAgentEdit } from "./actions";
import { LimitFields, ModelFields, ShapeDialog, ToolsDialog, hueWord } from "./charter-fields";
import { BrowserFields } from "./BrowserFields";
import { browserProblem } from "./browser";
import { OtherChatsFields } from "./OtherChatsFields";
import { otherChatsProblem } from "./other-chats";
import { EDIT_LABELS, type EditChange, type EditForm, type EditKey, type Elsewhere, MANAGER_NEEDS, atLimitBody, changesBetween, changesBody, choiceOf, fieldKey, formOf, limitProblem, rebase, startOf, undo, whenText, withFittingEffort } from "./edit";
import { AVATAR_HUES, isWright, linesOf, toolsOf } from "./model";
import { TextArea, WorkspacePicker, effortOptions, useDetectedModels, useSavedWorkspaces } from "./pickers";
import { FailureLine } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";

export interface EditCrewMemberProps {
  readonly api: StudioBridge;
  readonly agent: RosterEntry;
  /** The whole crew, Wright too, for whose chats it may write in. */
  readonly crew: readonly RosterEntry[];
  /** Opened for its browser part (the Browser screen's "Let Wright use it"): the form starts there. */
  readonly atBrowser?: boolean;
  readonly onCancel: () => void;
  /** Called once saved, with what to say about it. */
  readonly onSaved: (text: string) => void;
}

/** What the owner is editing: the values it opened with, and the form over them. */
interface EditDraft {
  readonly opened: AgentEditResponse;
  readonly was: EditForm;
  readonly now: EditForm;
  /** Fields changed elsewhere as well as here, with what each says there. */
  readonly elsewhere: Elsewhere;
}

type Ask = Extract<SaveOutcome, { kind: "confirm" }>;

const GAIN_LABELS: Readonly<Record<string, string>> = { tools: EDIT_LABELS.allowedTools, bash: EDIT_LABELS.allowedBashPrefixes, never: EDIT_LABELS.never, permission_mode: EDIT_LABELS.permissionMode, workspaces: EDIT_LABELS.workspaces, browser: EDIT_LABELS.browserAccess, other_chats: EDIT_LABELS.otherChats };

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

function openedDraft(opened: AgentEditResponse): EditDraft {
  const was = formOf(opened.id, opened.values, opened.at_limit);
  return { opened, was, now: startOf(was), elsewhere: {} };
}

/** Whether the owner changed anything themselves: an old effort word the form starts without is not theirs. */
const touched = (d: EditDraft): boolean => changesBetween(startOf(d.was), d.now).length > 0;

interface ChangeRowProps {
  readonly change: EditChange;
  readonly name: string;
  /** What the same field says after a change made elsewhere. */
  readonly elsewhere: string | undefined;
  /** Absent for a change the form had to make itself. */
  readonly onUndo: (() => void) | undefined;
}

function ChangeRow({ change, name, elsewhere, onUndo }: ChangeRowProps) {
  const { label, from, to, added = [], removed = [] } = change;
  return (
    <li data-testid="team-change" data-key={change.key}>
      <span className="crew-change-name">{label}</span>
      {onUndo === undefined ? null : (
        <button
          type="button"
          className="crew-undo"
          onClick={(event) => {
            // The row goes with its change, so focus moves on first: to the next row's Undo, else to the list's title.
            const row = event.currentTarget.closest("li");
            const next = row?.nextElementSibling?.querySelector("button") ?? row?.previousElementSibling?.querySelector("button");
            (next ?? row?.closest("aside")?.querySelector<HTMLElement>(".crew-side-title"))?.focus();
            onUndo();
          }}
          aria-label={`Undo ${label}`}
        >
          Undo
        </button>
      )}
      <span className="crew-change-value">
        {from !== undefined ? (
          <>
            <s>{from}</s> → <b>{to}</b>
          </>
        ) : added.length + removed.length === 0 ? (
          "new wording"
        ) : (
          <>
            {added.length === 0 ? null : (
              <>
                added <b>{added.join(", ")}</b>
              </>
            )}
            {added.length === 0 || removed.length === 0 ? null : " · "}
            {removed.length === 0 ? null : (
              <>
                removed <b>{removed.join(", ")}</b>
              </>
            )}
          </>
        )}
      </span>
      {elsewhere === undefined ? null : (
        <span className="crew-elsewhere" data-testid="team-change-elsewhere">
          Also changed elsewhere, to: <q>{elsewhere === "" ? "nothing" : elsewhere}</q> Saving replaces that.
        </span>
      )}
      {change.more ? <span className="crew-more">Gives {name} more</span> : null}
    </li>
  );
}

/** Why the settings couldn't be read, with its details. */
const Unreadable = ({ latest, of }: { readonly latest: Unread; readonly of: string }) => (
  <ReadSentence latest={latest} step={{ action: "Read the crew member's settings", request: "GET /agents/:id/edit" }} of={of} down="The kernel isn't answering, so these can't be read until it is back.">
    {(why) => <span>{why}</span>}
  </ReadSentence>
);

export function EditCrewMember({ api, agent, crew, atBrowser = false, onCancel: leave, onSaved }: EditCrewMemberProps) {
  const lead = isWright(agent);
  const headingId = useId();
  const formId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [draft, setDraft] = useDraft<EditDraft | null>(`team-edit:${agent.id}`, null);
  const held = useRef(draft);
  held.current = draft;
  /** False once the form is left: an answer that comes later must not close, or fill, what is open by then. */
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const [failed, setFailed] = useState<Unread | undefined>(undefined);
  const [picker, setPicker] = useState<"none" | "tools" | "shape">("none");
  const [ask, setAsk] = useState<Ask | undefined>(undefined);
  /** The settings changed since this form read them: found by a save, or on coming back to a kept draft. */
  const [stale, setStale] = useState<"save" | "return" | undefined>(undefined);
  const [refusal, setRefusal] = useState<{ readonly failure: Failure; readonly key?: EditKey } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  /** What was saved while the owner went on typing, so the form stayed open. */
  const [done, setDone] = useState<string | undefined>(undefined);
  const models = useDetectedModels(api);
  const saved = useSavedWorkspaces(api);

  /**
   * Read the member as it is now. `keep` lays the owner's changes over it; without, a draft with changes is only
   * checked. False when it couldn't be read.
   */
  const read = useCallback(
    async (keep: boolean): Promise<boolean> => {
      const outcome = await fetchAgentEdit(api, agent.id);
      if (!here.current) return false;
      if (!outcome.ok) {
        setFailed(outcome.unread);
        return false;
      }
      setFailed(undefined);
      const now = held.current;
      const fresh = openedDraft(outcome.body);
      if (now === null || !touched(now)) {
        setDraft(fresh);
        setStale(undefined);
      } else if (keep) {
        const over = rebase(now.was, now.now, fresh.was);
        // Text both sides changed stays flagged until the owner's own is undone, through another reload too.
        setDraft({ ...fresh, now: over.form, elsewhere: { ...now.elsewhere, ...over.elsewhere } });
      } else setStale(now.opened.version === fresh.opened.version ? undefined : "return");
      if (keep) setStale(undefined);
      return true;
    },
    [api, agent.id, setDraft],
  );
  // On opening; and again when the draft is gone under an open form: a save sent before the owner left and came back
  // clears what it sent.
  const loaded = draft !== null;
  const asked = useRef(false);
  useEffect(() => {
    if (!loaded || !asked.current) void read(false);
    asked.current = true;
  }, [read, loaded]);
  // On opening, and again when the settings arrive: the form's own heading replaces the one of the loading page.
  useEffect(() => {
    const browser = atBrowser ? document.getElementById(`${formId}-browser`) : null;
    // `focus` alone would leave it at the window's edge.
    browser?.scrollIntoView?.({ block: "start" });
    (browser ?? headingRef.current)?.focus({ preventScroll: browser !== null });
  }, [loaded, atBrowser, formId]);

  /** Read again from a button that goes once it worked, so focus moves to the heading. */
  const readFrom = (keep: boolean, pressed: HTMLElement): void =>
    void read(keep).then((ok) => {
      const at = document.activeElement;
      // Not when the owner has moved into a field meanwhile.
      if (ok && (at === null || at === document.body || at === pressed)) headingRef.current?.focus();
    });
  // A save refused as changed turns Save off: focus that was on it moves to what to do next.
  const loadButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const at = document.activeElement;
    if (stale === "save" && (at === null || at === document.body || (at instanceof HTMLButtonElement && at.disabled))) loadButton.current?.focus();
  }, [stale]);

  const onCancel = (): void => {
    // A save on its way can't be called back, so there is nothing to cancel until it answers.
    if (busy) return;
    setDraft(null);
    leave();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== "Escape" || event.defaultPrevented || picker !== "none" || ask !== undefined) return;
    event.preventDefault();
    onCancel();
  };
  const patch = (next: Partial<EditForm>): void => {
    setRefusal(undefined);
    if (!busy) setDone(undefined);
    setDraft((d) => (d === null ? d : { ...d, now: { ...d.now, ...next } }));
  };

  // What is shown, listed and sent: a level the picked model doesn't take reads as cleared. The picked one is kept, so
  // it is back with a model that takes it.
  const fitted = draft === null || models === undefined ? draft?.now : withFittingEffort(draft.was, draft.now, (model, effort) => effortOptions(models, model).some((o) => o.value === effort));
  const changes = draft === null || fitted === undefined ? [] : changesBetween(draft.was, fitted, models, (id) => crew.find((a) => a.id === id)?.display_name ?? id);
  const name = draft === null || lead ? agent.display_name : draft.was.displayName;
  const running = agent.sessions_running;
  const more = changes.some((c) => c.more);
  const badLimit = draft !== null && [draft.now.tokensPerDay, draft.now.sessionsAtOnce, draft.now.delegationDepth].some((t) => limitProblem(t) !== undefined);
  const partHeld = draft === null ? undefined : (browserProblem(draft.now) ?? otherChatsProblem(draft.now));
  const canSave = changes.length > 0 && !badLimit && partHeld === undefined && stale === undefined;

  const save = async (confirm?: string): Promise<void> => {
    if (draft === null || fitted === undefined || busy || !canSave) return;
    setBusy(true);
    setDone(undefined);
    setFailed(undefined);
    setRefusal(undefined);
    setAsk(undefined);
    try {
      const outcome = await saveAgentEdit(api, agent.id, { version: draft.opened.version, changes: changesBody(draft.was, fitted), ...atLimitBody(draft.was, fitted), ...(confirm === undefined ? {} : { confirm }) });
      if (outcome.kind === "saved") {
        const shownName = lead ? name : draft.now.displayName.trim();
        const when = changes.every((c) => ["displayName", "shape", "hue"].includes(c.key)) ? "" : ` ${whenText(shownName, changes, running)}`;
        // Typing done while it saved is not in it. That stays, as a change from what is saved now.
        const typed = held.current !== null && held.current.now !== draft.now;
        // One opened afresh since (the owner left, came back and cancelled) is not this save's to change.
        setDraft((d) => (d === null || d.now === draft.now ? null : d.was !== draft.was ? d : { ...d, was: fitted, elsewhere: {} }));
        if (here.current && typed) {
          setDone(`Saved ${plural(changes.length, "change")}.`);
          await read(true);
          return;
        }
        if (here.current) onSaved(`Saved ${plural(changes.length, "change")}.${when}`);
      } else if (outcome.kind === "confirm") setAsk(outcome);
      else if (outcome.kind === "changed") setStale("save");
      else {
        const key = fieldKey(outcome.field);
        setRefusal(key === undefined ? { failure: outcome.failure } : { failure: outcome.failure, key });
      }
    } finally {
      setBusy(false);
    }
  };

  const heading = (
    <h2 className="team-new-title crew-edit-title" id={headingId} ref={headingRef} tabIndex={-1}>
      <Avatar agent={{ id: agent.id, name, shape: draft?.now.shape || agent.avatar.shape, hue: draft?.now.hue || agent.avatar.hue }} state="idle" size={36} />
      Edit {name}
    </h2>
  );

  if (draft === null) {
    return (
      <section className="crew-edit-main" aria-labelledby={headingId} data-testid="team-edit" onKeyDown={onKeyDown}>
        <div className="team-new">
          {heading}
          {failed === undefined ? (
            <Loading text={`Reading ${agent.display_name}'s settings…`}>
              <SkeletonLines shape="text" />
            </Loading>
          ) : (
            <p className="team-insp-error" role="alert" data-testid="team-edit-failed">
              <Unreadable latest={failed} of={agent.id} />
            </p>
          )}
          <div className="team-new-actions">
            {failed === undefined ? null : <Button onClick={(e) => readFrom(false, e.currentTarget)}>Try again</Button>}
            <Button onClick={onCancel}>Cancel</Button>
          </div>
        </div>
      </section>
    );
  }

  const { was, opened, elsewhere } = draft;
  const now = fitted ?? draft.now;
  const text =
    (key: Exclude<EditKey, "never">) =>
    (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>): void =>
      patch({ [key]: event.target.value });
  /** A changed value's field says what it was. */
  const hints = Object.fromEntries(
    changes.filter((c) => c.from !== undefined).map((c) => [c.key, <span className="crew-was">Was {c.from}</span>]),
  );
  // D327. Only a kernel that sends the choice learns a number.
  if (opened.at_limit !== undefined && now.tokensPerDay.trim() === "") hints.tokensPerDay ??= <>No number yet. Studio learns it from the first 5 days, and until then doesn't stop at five times</>;
  const manages = opened.manages;
  const projects = manages.map((m) => m.repo ?? m.path).join(", ");
  const heldBy = (path: string): string | undefined => {
    const project = manages.find((m) => m.path === path || m.path.startsWith(`${path}/`));
    if (project === undefined || !linesOf(was.workspaces).includes(path)) return undefined;
    // Another ticked folder that holds the project too is enough, as it is for the kernel.
    const kept = linesOf(now.workspaces).some((w) => w !== path && (project.path === w || project.path.startsWith(`${w}/`)));
    return kept ? undefined : `${name} manages ${project.repo ?? "this project"}. Pick another Manager on the project's Settings first.`;
  };
  const undoOf = (key: EditKey): void => {
    setRefusal(undefined);
    setDraft((d) => (d === null ? d : { ...d, now: undo(d.was, d.now, key), elsewhere: { ...d.elsewhere, [key]: undefined } }));
  };
  const others = ask === undefined ? 0 : changes.filter((c) => !c.more).length;
  const refusedField = refusal?.key === undefined ? undefined : EDIT_LABELS[refusal.key];
  const errors: Partial<Record<EditKey, string>> = refusal?.key === undefined ? {} : { [refusal.key]: refusal.failure.text };

  return (
    <section className="crew-edit" aria-labelledby={headingId} data-testid="team-edit" onKeyDown={onKeyDown}>
      <div className="crew-edit-main">
        <div className="team-new">
          {heading}
          {lead ? (
            <p className="team-new-note">Wright's model, effort, limits, browser and other chats change here.</p>
          ) : (
            <p className="team-new-note">
              Id <code className="team-code">{agent.id}</code> never changes: it names this member's files and history.
              {manages.length === 0 ? null : ` ${name} is the Manager of ${projects}, so a few choices are held in place below.`}
            </p>
          )}
          <form
            id={formId}
            className="team-new-form"
            aria-label={`Edit ${name}`}
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            {lead ? null : (
              <>
                <fieldset className="team-new-group">
                  <legend className="team-new-legend">Identity</legend>
                  <div className="team-new-row">
                    <TextField label="Name" value={now.displayName} onChange={text("displayName")} hint={hints.displayName} error={errors.displayName} autoComplete="off" />
                    <div className="team-new-row">
                      <div className="field-group">
                        <span className="field-label">Shape</span>
                        <div className="team-new-shape">
                          <Button size="row" aria-haspopup="dialog" onClick={() => setPicker("shape")} data-testid="team-pick-shape">
                            {`Shape: ${now.shape}`}
                          </Button>
                        </div>
                        {errors.shape === undefined ? null : <div className="field-hint field-error">{errors.shape}</div>}
                        {hints.shape === undefined ? null : <div className="field-hint">{hints.shape}</div>}
                      </div>
                      <SelectField label="Hue" value={now.hue} onChange={text("hue")} hint={hints.hue} error={errors.hue} data-testid="team-hue">
                        {AVATAR_HUES.map((hue) => (
                          <option key={hue} value={hue}>
                            {hueWord(hue)}
                          </option>
                        ))}
                      </SelectField>
                    </div>
                  </div>
                </fieldset>
                {opened.role?.state === "edited" ? (
                  <div className="crew-warn" data-testid="team-edit-role-kept">
                    You changed {name}'s <code className="team-code">role.md</code> by hand, so its persona, duties and boundaries are edited there. This form won't write over your version.
                    <div className="crew-warn-file">
                      <code className="team-code">{opened.role.file}</code>
                    </div>
                    <a className="btn team-link" data-variant="secondary" data-size="row" href="#/memory">
                      <span className="btn-label">Open Memory</span>
                    </a>
                  </div>
                ) : (
                  <>
                    <TextArea label="Persona" rows={2} value={now.persona} onChange={text("persona")} error={errors.persona} hint="How it talks and decides, in one or two lines" />
                    <TextArea label="Duties" rows={3} value={now.duties} onChange={text("duties")} error={errors.duties} hint="One duty per line" />
                    <TextArea label="Boundaries" rows={2} value={now.boundaries} onChange={text("boundaries")} error={errors.boundaries} hint="One per line. Guidance for it; the kernel enforces only the tool policy, never list and limits" />
                  </>
                )}
              </>
            )}

            <ModelFields form={now} set={patch} models={models ?? []} hints={hints} errors={errors} noMode={lead} />

            {lead ? null : (
              <fieldset className="team-new-group">
                <legend className="team-new-legend">Tool policy · enforced</legend>
                <dl className="crew-fact" data-testid="team-tool-summary">
                  <dt>May use</dt>
                  <dd>{toolsOf(now.allowedTools).join(", ") || "no tools"}</dd>
                  <dt>Bash</dt>
                  <dd>{linesOf(now.allowedBashPrefixes).join(", ") || "no commands"}</dd>
                  <dt>Never</dt>
                  <dd>{now.never.join(", ") || "nothing extra"}</dd>
                </dl>
                <div>
                  <Button size="row" aria-haspopup="dialog" onClick={() => setPicker("tools")} data-testid="team-choose-tools">
                    Choose tools…
                  </Button>
                  {(["allowedTools", "allowedBashPrefixes", "never"] as const).map((key) => (errors[key] === undefined ? null : <div key={key} className="field-hint field-error">{errors[key]}</div>))}
                </div>
              </fieldset>
            )}

            <LimitFields form={now} set={patch} hints={hints} errors={errors} problem={limitProblem}>
              {opened.at_limit === undefined || choiceOf(now, "atLimit") === "" ? null : <AtLimit of="tokens per day" value={choiceOf(now, "atLimit") || "tell"} onPick={(atLimit) => patch({ atLimit })} />}
            </LimitFields>

            <OtherChatsFields form={now} set={patch} name={name} others={crew.filter((a) => a.id !== agent.id)} error={errors.otherChats} />

            <BrowserFields id={`${formId}-browser`} form={now} was={was} set={patch} name={name} model={now.model} models={models ?? []} errors={errors} atLimit={opened.at_limit === undefined || choiceOf(now, "browserAtLimit") === "" ? null : <AtLimit oneTask of="tokens for one task" value={choiceOf(now, "browserAtLimit") || "tell"} onPick={(browserAtLimit) => patch({ browserAtLimit })} />} />

            {lead ? (
              <fieldset className="team-new-group" data-testid="team-edit-fixed">
                <legend className="team-new-legend">Fixed for Wright</legend>
                <dl className="crew-fact">
                  <dt>Name, crown and colour</dt>
                  <dd>The same everywhere in Studio, and no crew member can take them. You pick how Wright looks in Settings, under Talk.</dd>
                  <dt>Persona</dt>
                  <dd>Wright's own memory files hold it. Edit them on the Memory screen.</dd>
                  <dt>Tools, permission mode and workspaces</dt>
                  <dd>
                    Wright drafts the rest of the crew, so what it may do is part of Studio's safety rules. Only you can change it, by hand, in <code className="team-code">config/agents/wright.json</code>.
                  </dd>
                </dl>
              </fieldset>
            ) : (
              <WorkspacePicker value={now.workspaces} onChange={(workspaces) => patch({ workspaces })} saved={saved} heldBy={heldBy} error={errors.workspaces} />
            )}
          </form>
        </div>
      </div>

      <aside className="crew-side" aria-label="What changes" data-testid="team-changes">
        <div className="crew-side-head">
          <h3 className="crew-side-title" tabIndex={-1}>
            <span role="status">{changes.length === 0 ? "No changes yet" : plural(changes.length, "change")}</span>
          </h3>
          <p className="crew-side-note" data-testid="team-changes-when">
            {changes.length === 0 ? "Change a field and it is listed here before anything is saved." : whenText(name, changes, running)}
          </p>
        </div>
        <ul className="crew-changes">
          {changes.map((c) => (
            <ChangeRow
              key={c.key}
              change={c}
              name={name}
              elsewhere={elsewhere[c.key]}
              onUndo={c.key === "effort" && now.effort !== draft.now.effort ? undefined : () => undoOf(c.key)}
            />
          ))}
        </ul>
        <div className="crew-side-foot">
          {stale !== undefined ? (
            <div className="crew-err" role="alert" data-testid="team-edit-stale">
              {stale === "save" ? `Not saved: ${name}'s settings changed while you were editing.` : `${name}'s settings changed since you started this edit.`}
              {changes.length === 0 ? null : " Your changes are still here."}
              <div>
                <Button size="row" ref={loadButton} onClick={(e) => readFrom(true, e.currentTarget)}>
                  Load the new settings
                </Button>
              </div>
              {failed === undefined ? null : <div><Unreadable latest={failed} of={agent.id} /></div>}
            </div>
          ) : failed !== undefined ? (
            <div className="crew-err" role="alert">
              {done} <Unreadable latest={failed} of={agent.id} />
              <div>
                <Button size="row" onClick={(e) => readFrom(done !== undefined, e.currentTarget)}>
                  Try again
                </Button>
              </div>
            </div>
          ) : refusal !== undefined ? (
            <FailureLine report={refusal.failure.report}>
              <p className="crew-err" role="alert" data-testid="team-edit-error">
                {refusedField === undefined ? null : <b>{refusedField}: </b>}
                {refusal.failure.text}
              </p>
            </FailureLine>
          ) : done !== undefined ? (
            <p className="crew-side-note" role="status" data-testid="team-edit-done">
              {done}
              {changes.length === 0 ? null : " What you changed since is not saved yet."}
            </p>
          ) : partHeld !== undefined ? (
            <p className="crew-err" role="alert" data-testid="team-browser-problem">
              {partHeld}
            </p>
          ) : more ? (
            <p className="crew-side-note">You confirm what it gains before it saves.</p>
          ) : null}
          <div className="crew-side-actions">
            <Button onClick={onCancel} kbd="Esc" disabled={busy}>
              Cancel
            </Button>
            <Button variant="primary" loading={busy} type="submit" form={formId} disabled={!canSave}>
              {more ? "Save…" : "Save"}
            </Button>
          </div>
        </div>
      </aside>

      {picker === "tools" ? (
        <ToolsDialog
          form={now}
          onUse={(tools) => {
            patch(tools);
            setPicker("none");
          }}
          onCancel={() => setPicker("none")}
          {...(manages.length === 0
            ? {}
            : {
                held: {
                  never: MANAGER_NEEDS,
                  tools: "Exact tool names. A Manager can't have Skill, or the tools that merge or change the crew",
                  bash: "One command prefix per line. A Manager can't have a shell or Loomwright's own scripts",
                  note: "A Manager's runs push and open the pull request, so those can't be ruled out here. Each is still held for you.",
                },
              })}
        />
      ) : null}
      {picker === "shape" ? (
        <ShapeDialog
          form={now}
          onUse={(shape) => {
            patch({ shape });
            setPicker("none");
          }}
          onCancel={() => setPicker("none")}
        />
      ) : null}
      {ask === undefined ? null : (
        <Dialog
          kind="decision"
          wide
          title={`Give ${name} more than it has today?`}
          description={`From its next ${ask.gains.every((g) => g.field === "browser") ? "browser task" : "session"}, ${name} can do all of this. Anything Studio always asks you about, it still asks.`}
          action={{ label: "Give and save", onAction: () => void save(ask.confirm) }}
          onCancel={() => setAsk(undefined)}
        >
          <ul className="crew-gain" data-testid="team-gains">
            {ask.gains.map((g) => (
              <li key={g.text}>
                {g.text}
                <span>{GAIN_LABELS[g.field] ?? g.field}</span>
              </li>
            ))}
          </ul>
          {others === 0 ? null : <p className="team-new-hint crew-gain-rest">{`${plural(others, "other change")} ${others === 1 ? "is" : "are"} saved with ${ask.gains.length === 1 ? "this" : "these"}.`}</p>}
        </Dialog>
      )}
    </section>
  );
}
