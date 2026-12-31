// New crew member (AC6, AC7): a crew member exists only through a charter the
// owner saw (D22, invariant 9). The form starts empty, with no presets: every
// identity, persona, duty, boundary, model, mode, tool, limit and workspace is
// what the owner types or picks, and the kernel picks none either.
//
// - Create builds the charter (`charterOf`) and calls `POST /agents` once. The
//   kernel's `validateCharter` is the one validator: a `400 charter_invalid` /
//   `agent_id_invalid` (or `409 id_taken`) refusal is shown with its `field`
//   and `message`. On `201` the form closes; the new card arrives from the
//   feed (`agent_created` refetches `agents`), never from a local insert.
// - The tool picker (allowed tools, Bash prefixes and the `never` list) and the
//   shape picker are Team's own `Dialog`s. Dialogs never stack, and this form
//   is not one, so each picker opens over the form.
// - Limits are tokens and sessions, never dollars (D24).
//
// Every value the owner types is sent as text and shown as React text only.
import { type ChangeEvent, type FormEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import type { StudioBridge } from "../../api/contract";
import { Avatar } from "../../components/Avatar/Avatar";
import { Button } from "../../components/Button/Button";
import { SelectField, TextField } from "../../components/Input/Input";
import { askWright, createAgent } from "./actions";
import { LimitFields, ModelFields, ShapeDialog, ToolsDialog, hueWord } from "./charter-fields";
import { TextArea, WorkspacePicker, effortOptions, useDetectedModels, useSavedWorkspaces } from "./pickers";
import { AVATAR_HUES, type CharterForm, EMPTY_FORM, charterOf, linesOf, toolsOf } from "./model";
import { useDraft } from "../../shell/navigation";
import { FailureLine } from "../../components/Failure/Failure";
import type { Failure, Told } from "../../components/Failure/failure-model";

export interface NewCrewMemberProps {
  readonly api: StudioBridge;
  readonly onCancel: () => void;
  /** Called after `201`; the card itself arrives from the feed. */
  readonly onCreated: (displayName: string) => void;
}

type Picker = "none" | "tools" | "shape";

export function NewCrewMember({ api, onCancel: leave, onCreated }: NewCrewMemberProps) {
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [form, setForm] = useDraft<CharterForm>("new-crew-member", EMPTY_FORM);
  const [description, setDescription] = useDraft("new-crew-member:words", "");
  /** Cancel says the draft is not wanted; going to another screen does not. */
  const onCancel = (): void => {
    setForm(EMPTY_FORM);
    setDescription("");
    leave();
  };
  const [picker, setPicker] = useState<Picker>("none");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<{ readonly message: string; readonly field?: string; readonly failure?: Failure } | undefined>(undefined);
  const [askError, setAskError] = useState<Told | undefined>(undefined);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const set =
    (key: keyof Omit<CharterForm, "never">) =>
    (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>): void => {
      const value = event.target.value;
      setForm((f) => ({ ...f, [key]: value }));
    };
  const patch = (next: Partial<CharterForm>): void => setForm((f) => ({ ...f, ...next }));
  const models = useDetectedModels(api);
  const saved = useSavedWorkspaces(api);

  // Escape cancels the form, but never while a picker dialog is open: the
  // dialog's own Escape closes the dialog (its events bubble here through the portal).
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented || picker !== "none") return;
    event.preventDefault();
    onCancel();
  };

  const create = async (event?: FormEvent) => {
    event?.preventDefault();
    if (busy) return;
    setBusy(true);
    setRefusal(undefined);
    try {
      // A level the chosen model doesn't take shows as Default, so it isn't sent either.
      const effort = effortOptions(models ?? [], form.model).some((o) => o.value === form.effort) ? form.effort : "";
      const outcome = await createAgent(api, charterOf({ ...form, effort }));
      if (outcome.ok) {
        setForm(EMPTY_FORM);
        setDescription("");
        onCreated(form.displayName.trim());
      }
      else setRefusal(outcome);
    } finally {
      setBusy(false);
    }
  };

  // AC7, the chosen path: "Ask Wright to draft it" sends the owner's words to
  // Wright through `POST /ask` and then opens Chat (`#/chat`), where Wright's
  // reply and its draft arrive. Why this path and not a pre-filled composer:
  // `POST /ask` is a contract route that needs nothing from Chat (item 13, a
  // sibling lane), whereas a pre-fill would need Chat to read a request from
  // the hash, which the shell does not pass on (`screenForHash` takes only the
  // first segment). It creates nothing: Wright can only propose the charter
  // through `kernel_agent_create`, which the kernel always holds for the
  // owner's approval, and the owner presses this button with the text in view.
  const askWrightToDraft = async () => {
    const words = description.trim();
    if (words === "") {
      setAskError({ text: "Describe what it should do first; Wright drafts the charter from your words." });
      return;
    }
    setBusy(true);
    setAskError(undefined);
    try {
      const outcome = await askWright(api, `Draft a charter for a new crew member, for me to review before anything is created. What it should do, in my words: ${words}`);
      if (outcome.ok) {
        setDescription("");
        window.location.hash = "#/chat";
      }
      else setAskError(outcome.failure);
    } finally {
      setBusy(false);
    }
  };

  const chosenTools = toolsOf(form.allowedTools);
  const chosenPrefixes = linesOf(form.allowedBashPrefixes);
  const toolSummary =
    chosenTools.length + chosenPrefixes.length + form.never.length === 0
      ? "None chosen: it may use no tool and no Bash command."
      : [
          chosenTools.length === 0 ? "no tools" : `tools: ${chosenTools.join(", ")}`,
          chosenPrefixes.length === 0 ? "no Bash" : `Bash: ${chosenPrefixes.join(", ")}`,
          form.never.length === 0 ? "no extra never list" : `never: ${form.never.join(", ")}`,
        ].join(" · ");

  return (
    <section className="team-new" aria-labelledby={headingId} data-testid="team-new" onKeyDown={onKeyDown}>
      <h2 className="team-new-title" id={headingId} ref={headingRef} tabIndex={-1}>
        New crew member
      </h2>
      <p className="team-new-note">
        Describe it in your own words and Wright drafts the charter. Or fill the charter in yourself. Nothing is predefined.
      </p>
      <TextArea label="What should it do?" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
      <div className="team-new-ask">
        <Button variant="secondary" loading={busy} onClick={() => void askWrightToDraft()}>
          Ask Wright to draft it
        </Button>
        <span className="team-new-or">or fill it in below</span>
      </div>
      {askError === undefined ? null : (
        <FailureLine report={askError.report}>
          <p className="team-insp-error" role="alert" data-testid="team-ask-error">
            {askError.text}
          </p>
        </FailureLine>
      )}

      <form className="team-new-form" aria-label="Charter" onSubmit={(e) => void create(e)}>
        <fieldset className="team-new-group">
          <legend className="team-new-legend">Identity</legend>
          <div className="team-new-row">
            <TextField label="Id" value={form.id} onChange={set("id")} hint="A lowercase letter, then lowercase letters, digits or hyphens" autoComplete="off" />
            <TextField label="Name" value={form.displayName} onChange={set("displayName")} autoComplete="off" />
          </div>
          <div className="team-new-row">
            <div className="field-group">
              <span className="field-label">Shape</span>
              <div className="team-new-shape">
                {form.shape === "" ? null : (
                  <Avatar agent={{ id: form.id || "new", name: form.displayName || form.shape, shape: form.shape, hue: form.hue }} state="idle" size={24} />
                )}
                <Button size="row" aria-haspopup="dialog" onClick={() => setPicker("shape")} data-testid="team-pick-shape">
                  {form.shape === "" ? "Pick a shape…" : `Shape: ${form.shape}`}
                </Button>
              </div>
            </div>
            <SelectField label="Hue" value={form.hue} onChange={set("hue")} data-testid="team-hue">
              <option value="">Pick a hue</option>
              {AVATAR_HUES.map((hue) => (
                <option key={hue} value={hue}>
                  {hueWord(hue)}
                </option>
              ))}
            </SelectField>
          </div>
        </fieldset>

        <TextArea label="Persona" rows={2} value={form.persona} onChange={set("persona")} hint="How it talks and decides, in one or two lines" />
        <TextArea label="Duties" rows={3} value={form.duties} onChange={set("duties")} hint="One duty per line" />
        <TextArea label="Boundaries" rows={2} value={form.boundaries} onChange={set("boundaries")} hint="One per line. Guidance for it; the kernel enforces only the tool policy, never list and limits" />

        <ModelFields form={form} set={patch} models={models ?? []} hints={{ effort: "Optional" }} />

        <fieldset className="team-new-group">
          <legend className="team-new-legend">Tool policy · enforced</legend>
          <p className="team-new-summary" data-testid="team-tool-summary">
            {toolSummary}
          </p>
          <Button size="row" aria-haspopup="dialog" onClick={() => setPicker("tools")} data-testid="team-choose-tools">
            Choose tools…
          </Button>
        </fieldset>

        <LimitFields form={form} set={patch}>
          <p className="team-new-hint">Limits are tokens and sessions, not dollars. With a number of tokens per day, Studio tells you when it is reached and the work goes on. At five times the number it stops and asks you.</p>
        </LimitFields>

        <WorkspacePicker value={form.workspaces} onChange={(workspaces) => patch({ workspaces })} saved={saved} />

        {refusal === undefined ? null : (
          <FailureLine report={refusal.failure?.report}>
            <p className="team-insp-error" role="alert" data-testid="team-create-error">
              {refusal.field === undefined ? null : <span className="team-new-field">{refusal.field}</span>}
              {refusal.field === undefined ? null : " · "}
              {refusal.message}
            </p>
          </FailureLine>
        )}

        <div className="team-new-actions">
          <Button onClick={onCancel} kbd="Esc">
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={busy}>
            Create
          </Button>
        </div>
      </form>

      {picker === "tools" ? (
        <ToolsDialog
          form={form}
          onUse={(tools) => {
            patch(tools);
            setPicker("none");
          }}
          onCancel={() => setPicker("none")}
        />
      ) : null}

      {picker === "shape" ? (
        <ShapeDialog
          form={form}
          onUse={(shape) => {
            patch({ shape });
            setPicker("none");
          }}
          onCancel={() => setPicker("none")}
        />
      ) : null}
    </section>
  );
}
