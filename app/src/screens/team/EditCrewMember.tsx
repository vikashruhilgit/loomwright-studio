// Edit (D198): the New crew member form, prefilled, for one agent, with one Save. What changes is listed beside it
// before anything is saved, each row with Undo.
//
// - The kernel holds the rules (`kernel/src/agents/edit.ts`): it names what a save gives the member and refuses it until
//   the owner confirms exactly that; it refuses a save when anything changed since the form opened. This form only shows
//   both, and keeps what was typed.
// - Wright's form has its model, effort and limits, and says why the rest is fixed.
// - A `role.md` the owner edited by hand is theirs: its wording is not offered here.
//
// Every kernel string is a React text child (invariant 3).
import { type ChangeEvent, type KeyboardEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import type { AgentEditResponse, RosterEntry, StudioBridge } from "../../api/contract";
import { Avatar } from "../../components/Avatar/Avatar";
import { Button } from "../../components/Button/Button";
import { Dialog } from "../../components/Dialog/Dialog";
import { SelectField, TextField } from "../../components/Input/Input";
import { Loading, SkeletonLines } from "../../components/Loader/Loader";
import { useDraft } from "../../shell/navigation";
import { type SaveOutcome, fetchAgentEdit, saveAgentEdit } from "./actions";
import { LimitFields, ModelFields, ShapeDialog, ToolsDialog, hueWord } from "./charter-fields";
import { EDIT_LABELS, type EditChange, type EditKey, MANAGER_NEEDS, changesBetween, changesBody, fieldLabel, formOf, limitProblem, rebase, startOf, undo, valueText, whenText } from "./edit";
import { AVATAR_HUES, type CharterForm, isWright, linesOf, toolsOf } from "./model";
import { TextArea, WorkspacePicker, effortOptions, useDetectedModels, useSavedWorkspaces } from "./pickers";

export interface EditCrewMemberProps {
  readonly api: StudioBridge;
  readonly agent: RosterEntry;
  readonly onCancel: () => void;
  /** Called once saved, with what to say about it. */
  readonly onSaved: (text: string) => void;
}

/** What the owner is editing: the values it opened with, and the form over them. */
interface EditDraft {
  readonly opened: AgentEditResponse;
  readonly was: CharterForm;
  readonly now: CharterForm;
}

type Ask = Extract<SaveOutcome, { kind: "confirm" }>;

const GAIN_LABELS: Readonly<Record<string, string>> = { tools: EDIT_LABELS.allowedTools, bash: EDIT_LABELS.allowedBashPrefixes, never: EDIT_LABELS.never, permission_mode: EDIT_LABELS.permissionMode, workspaces: EDIT_LABELS.workspaces };

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

function openedDraft(opened: AgentEditResponse): EditDraft {
  const was = formOf(opened.id, opened.values);
  return { opened, was, now: startOf(was) };
}

function ChangeRow({ change, name, onUndo }: { readonly change: EditChange; readonly name: string; readonly onUndo: () => void }) {
  const { label, from, to, added = [], removed = [] } = change;
  return (
    <li data-testid="team-change" data-key={change.key}>
      <span className="crew-change-name">{label}</span>
      <button type="button" className="crew-undo" onClick={onUndo} aria-label={`Undo ${label}`}>
        Undo
      </button>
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
      {change.more ? <span className="crew-more">Gives {name} more</span> : null}
    </li>
  );
}

export function EditCrewMember({ api, agent, onCancel: leave, onSaved }: EditCrewMemberProps) {
  const lead = isWright(agent);
  const headingId = useId();
  const formId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [draft, setDraft] = useDraft<EditDraft | null>(`team-edit:${agent.id}`, null);
  const held = useRef(draft);
  held.current = draft;
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const [picker, setPicker] = useState<"none" | "tools" | "shape">("none");
  const [ask, setAsk] = useState<Ask | undefined>(undefined);
  const [stale, setStale] = useState(false);
  const [refusal, setRefusal] = useState<{ readonly message: string; readonly field?: string } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const models = useDetectedModels(api);
  const saved = useSavedWorkspaces(api);

  /** Read the member as it is now. `keep` lays the owner's changes over it; without, a draft with changes is only checked. */
  const read = useCallback(
    async (keep: boolean): Promise<void> => {
      const outcome = await fetchAgentEdit(api, agent.id);
      if (!outcome.ok) {
        setFailed(outcome.message);
        return;
      }
      setFailed(undefined);
      const now = held.current;
      const fresh = openedDraft(outcome.body);
      if (now === null || changesBetween(now.was, now.now).length === 0) setDraft(fresh);
      else if (keep) setDraft({ ...fresh, now: rebase(now.was, now.now, fresh.was) });
      else setStale(now.opened.version !== fresh.opened.version);
      if (keep) setStale(false);
    },
    [api, agent.id, setDraft],
  );
  useEffect(() => {
    headingRef.current?.focus();
    void read(false);
  }, [read]);

  const onCancel = (): void => {
    setDraft(null);
    leave();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== "Escape" || event.defaultPrevented || picker !== "none" || ask !== undefined) return;
    event.preventDefault();
    onCancel();
  };
  const patch = (next: Partial<CharterForm>): void => setDraft((d) => (d === null ? d : { ...d, now: { ...d.now, ...next } }));

  // A level the model doesn't take is cleared, as a listed change: what is shown is what is sent. One saved with an
  // untouched model stays as it is.
  useEffect(() => {
    if (draft === null || models === undefined || draft.now.effort === "") return;
    if (draft.now.model === draft.was.model && draft.now.effort === draft.was.effort) return;
    if (!effortOptions(models, draft.now.model).some((o) => o.value === draft.now.effort)) setDraft({ ...draft, now: { ...draft.now, effort: "" } });
  }, [draft, models, setDraft]);

  const changes = draft === null ? [] : changesBetween(draft.was, draft.now);
  const name = draft === null || lead ? agent.display_name : draft.was.displayName;
  const running = agent.sessions_running;
  const more = changes.some((c) => c.more);
  const badLimit = draft !== null && [draft.now.tokensPerDay, draft.now.sessionsAtOnce, draft.now.delegationDepth].some((t) => limitProblem(t) !== undefined);
  const canSave = changes.length > 0 && !badLimit && !stale;

  const save = async (confirm?: string): Promise<void> => {
    if (draft === null || busy || !canSave) return;
    setBusy(true);
    setRefusal(undefined);
    setAsk(undefined);
    try {
      const outcome = await saveAgentEdit(api, agent.id, { version: draft.opened.version, changes: changesBody(draft.was, draft.now), ...(confirm === undefined ? {} : { confirm }) });
      if (outcome.kind === "saved") {
        const shownName = lead ? name : draft.now.displayName.trim();
        const when = changes.every((c) => ["displayName", "shape", "hue"].includes(c.key)) ? "" : ` ${whenText(shownName, changes, running)}`;
        setDraft(null);
        onSaved(`Saved ${plural(changes.length, "change")}.${when}`);
      } else if (outcome.kind === "confirm") setAsk(outcome);
      else if (outcome.kind === "changed") setStale(true);
      else setRefusal(outcome.field === undefined ? { message: outcome.message } : { message: outcome.message, field: outcome.field });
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
              {failed}
            </p>
          )}
          <div className="team-new-actions">
            <Button onClick={onCancel}>Cancel</Button>
          </div>
        </div>
      </section>
    );
  }

  const { was, now, opened } = draft;
  const text =
    (key: Exclude<EditKey, "never">) =>
    (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>): void =>
      patch({ [key]: event.target.value });
  /** A changed value's field says what it was. */
  const hints = Object.fromEntries(
    changes.filter((c) => c.from !== undefined).map((c) => [c.key, <span className="crew-was">Was {valueText(c.key, was[c.key as Exclude<EditKey, "never">])}</span>]),
  );
  const manages = opened.manages;
  const projects = manages.map((m) => m.repo ?? m.path).join(", ");
  const heldBy = (path: string): string | undefined => {
    const project = manages.find((m) => m.path === path || m.path.startsWith(`${path}/`));
    return project === undefined || !linesOf(was.workspaces).includes(path) ? undefined : `${name} manages ${project.repo ?? "this project"}. Pick another Manager on the project's Settings first.`;
  };
  const others = ask === undefined ? 0 : changes.filter((c) => !c.more).length;
  const refusedField = fieldLabel(refusal?.field);

  return (
    <section className="crew-edit" aria-labelledby={headingId} data-testid="team-edit" onKeyDown={onKeyDown}>
      <div className="crew-edit-main">
        <div className="team-new">
          {heading}
          {lead ? (
            <p className="team-new-note">Wright's model, effort and limits change here.</p>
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
                    <TextField label="Name" value={now.displayName} onChange={text("displayName")} hint={hints.displayName} autoComplete="off" />
                    <div className="team-new-row">
                      <div className="field-group">
                        <span className="field-label">Shape</span>
                        <div className="team-new-shape">
                          <Button size="row" aria-haspopup="dialog" onClick={() => setPicker("shape")} data-testid="team-pick-shape">
                            {`Shape: ${now.shape}`}
                          </Button>
                        </div>
                        {hints.shape === undefined ? null : <div className="field-hint">{hints.shape}</div>}
                      </div>
                      <SelectField label="Hue" value={now.hue} onChange={text("hue")} hint={hints.hue} data-testid="team-hue">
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
                    <TextArea label="Persona" rows={2} value={now.persona} onChange={text("persona")} hint="How it talks and decides, in one or two lines" />
                    <TextArea label="Duties" rows={3} value={now.duties} onChange={text("duties")} hint="One duty per line" />
                    <TextArea label="Boundaries" rows={2} value={now.boundaries} onChange={text("boundaries")} hint="One per line. Guidance for it; the kernel enforces only the tool policy, never list and limits" />
                  </>
                )}
              </>
            )}

            <ModelFields form={now} set={patch} models={models ?? []} hints={hints} noMode={lead} />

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
                </div>
              </fieldset>
            )}

            <LimitFields form={now} set={patch} hints={hints} problem={limitProblem} />

            {lead ? (
              <fieldset className="team-new-group" data-testid="team-edit-fixed">
                <legend className="team-new-legend">Fixed for Wright</legend>
                <dl className="crew-fact">
                  <dt>Name and avatar</dt>
                  <dd>Wright, the crowned whale. The lead agent is the same everywhere in Studio, and no crew member can take either.</dd>
                  <dt>Persona</dt>
                  <dd>Wright's own memory files hold it. Edit them on the Memory screen.</dd>
                  <dt>Tools, permission mode and workspaces</dt>
                  <dd>
                    Wright drafts the rest of the crew, so what it may do is part of Studio's safety rules. Only you can change it, by hand, in <code className="team-code">config/agents/wright.json</code>.
                  </dd>
                </dl>
              </fieldset>
            ) : (
              <WorkspacePicker value={now.workspaces} onChange={(workspaces) => patch({ workspaces })} saved={saved} heldBy={heldBy} />
            )}
          </form>
        </div>
      </div>

      <aside className="crew-side" aria-label="What changes" data-testid="team-changes">
        <div className="crew-side-head">
          <h3 className="crew-side-title" role="status">
            {changes.length === 0 ? "No changes yet" : plural(changes.length, "change")}
          </h3>
          <p className="crew-side-note" data-testid="team-changes-when">
            {changes.length === 0 ? "Change a field and it is listed here before anything is saved." : whenText(name, changes, running)}
          </p>
        </div>
        <ul className="crew-changes">
          {changes.map((c) => (
            <ChangeRow key={c.key} change={c} name={name} onUndo={() => setDraft((d) => (d === null ? d : { ...d, now: undo(d.was, d.now, c.key) }))} />
          ))}
        </ul>
        <div className="crew-side-foot">
          {stale ? (
            <div className="crew-err" role="alert" data-testid="team-edit-stale">
              Not saved: {name}'s settings changed while you were editing. Your changes are still here.
              <div>
                <Button size="row" onClick={() => void read(true)}>
                  Load the new settings
                </Button>
              </div>
              {failed === undefined ? null : <div>{failed}</div>}
            </div>
          ) : refusal !== undefined ? (
            <p className="crew-err" role="alert" data-testid="team-edit-error">
              Not saved. {refusedField === undefined ? null : <b>{refusedField}: </b>}
              {refusal.message}
            </p>
          ) : more ? (
            <p className="crew-side-note">You confirm what it gains before it saves.</p>
          ) : null}
          <div className="crew-side-actions">
            <Button onClick={onCancel} kbd="Esc">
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
          description={`From its next session, ${name} can do all of this. Anything Studio always asks you about, it still asks.`}
          action={{ label: "Give and save", onAction: () => void save(ask.confirm) }}
          onCancel={() => setAsk(undefined)}
        >
          <ul className="crew-gain" data-testid="team-gains">
            {ask.gains.map((g) => (
              <li key={g.field}>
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
