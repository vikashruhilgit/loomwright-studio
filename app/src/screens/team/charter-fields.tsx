// The charter fields the New crew member and Edit forms share, so a crew member is described in one way: the model row,
// the limits, and the shape and tool pickers (each its own `Dialog` over the form).
import { type ReactNode, useState } from "react";
import type { DetectedModel } from "../../api/contract";
import { Avatar } from "../../components/Avatar/Avatar";
import { useWrightLook } from "../../components/Avatar/look";
import { Dialog } from "../../components/Dialog/Dialog";
import { SelectField, TextField } from "../../components/Input/Input";
import { AVATAR_SHAPES, type CharterForm, NEVER_CATEGORIES, PERMISSION_MODES, STUDIO_STOPS_AT } from "./model";
import { EffortField, PickField, TextArea, modelOptions } from "./pickers";

/** A hue as the owner reads it: the kernel's `crew-teal` is "teal". */
export function hueWord(hue: string): string {
  return hue.startsWith("crew-") ? hue.slice("crew-".length) : hue;
}

type Hints = Partial<Record<keyof CharterForm, ReactNode>>;
/** Why a field was refused, shown at the field. */
type Errors = Partial<Record<keyof CharterForm, string>>;

export interface ModelFieldsProps {
  readonly form: CharterForm;
  readonly set: (patch: Partial<CharterForm>) => void;
  readonly models: readonly DetectedModel[];
  readonly hints?: Hints;
  readonly errors?: Errors;
  /** Wright's permission mode is not set here. */
  readonly noMode?: boolean;
}

/** Model, Effort and Permission mode. */
export function ModelFields({ form, set, models, hints = {}, errors = {}, noMode = false }: ModelFieldsProps) {
  return (
    <fieldset className="team-new-group">
      <legend className="team-new-legend">Model</legend>
      <div className={noMode ? "team-new-row" : "team-new-row team-new-row-3"}>
        <PickField label="Model" value={form.model} onChange={(model) => set({ model })} options={modelOptions(models)} blank="Pick a model" hint={hints.model} error={errors.model} testId="team-model" />
        <EffortField label="Effort" value={form.effort} onChange={(effort) => set({ effort })} models={models} model={form.model} blank="Default" hint={hints.effort} error={errors.effort} testId="team-effort" />
        {noMode ? null : (
          <SelectField label="Permission mode" value={form.permissionMode} onChange={(e) => set({ permissionMode: e.target.value })} hint={hints.permissionMode} error={errors.permissionMode} data-testid="team-permission-mode">
            <option value="">Pick a mode</option>
            {PERMISSION_MODES.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </SelectField>
        )}
      </div>
      {/* Why no other AI is in the list, where it is looked for (D201). Both forms keep their draft when it is followed. */}
      <p className="team-new-hint">
        Crew run on Claude only. Grok and other AIs can take steps of a Loomwright run instead.{" "}
        <a className="team-providers-link" href="#/settings/ai-providers">
          See AI providers
        </a>
      </p>
    </fieldset>
  );
}

export interface LimitFieldsProps {
  readonly form: CharterForm;
  readonly set: (patch: Partial<CharterForm>) => void;
  readonly hints?: Hints;
  readonly errors?: Errors;
  readonly problem?: (text: string) => string | undefined;
  readonly children?: ReactNode;
}

const LIMITS = [
  ["tokensPerDay", "Tokens per day"],
  ["sessionsAtOnce", "Sessions at once"],
  ["delegationDepth", "Requests in a row"],
] as const;

export function LimitFields({ form, set, hints = {}, errors = {}, problem, children }: LimitFieldsProps) {
  return (
    <fieldset className="team-new-group">
      <legend className="team-new-legend">Limits</legend>
      <div className="team-new-row team-new-row-3">
        {LIMITS.map(([key, label]) => (
          <TextField key={key} label={label} inputMode="numeric" value={form[key]} onChange={(e) => set({ [key]: e.target.value })} hint={hints[key] ?? (key === "delegationDepth" ? `Between agents, with no word from you. Blank: Studio stops at ${STUDIO_STOPS_AT}` : "Blank: no limit")} error={problem?.(form[key]) ?? errors[key]} />
        ))}
      </div>
      {children}
    </fieldset>
  );
}

export interface ToolsDialogProps {
  readonly form: CharterForm;
  readonly onUse: (tools: Pick<CharterForm, "allowedTools" | "allowedBashPrefixes" | "never">) => void;
  readonly onCancel: () => void;
  /** Never items that can't be added, and what to say about each field (a project's Manager). */
  readonly held?: { readonly never: readonly string[]; readonly tools: string; readonly bash: string; readonly note: string };
}

export function ToolsDialog({ form, onUse, onCancel, held }: ToolsDialogProps) {
  const [tools, setTools] = useState({ allowedTools: form.allowedTools, allowedBashPrefixes: form.allowedBashPrefixes, never: form.never });
  return (
    <Dialog
      kind="decision"
      wide
      title={`Tools ${form.displayName.trim() || "this crew member"} may use`}
      description="The kernel enforces these: each tool by its exact name, Bash only by these prefixes, and the never list on top of the fixed rails."
      action={{ label: "Use these", onAction: () => onUse(tools) }}
      onCancel={onCancel}
    >
      <div className="team-picker" data-testid="team-tool-picker">
        <TextArea label="Allowed tools" rows={2} value={tools.allowedTools} onChange={(e) => setTools((t) => ({ ...t, allowedTools: e.target.value }))} hint={held?.tools ?? "Exact tool names, separated by commas or spaces"} />
        <TextArea label="Bash prefixes" rows={2} value={tools.allowedBashPrefixes} onChange={(e) => setTools((t) => ({ ...t, allowedBashPrefixes: e.target.value }))} hint={held?.bash ?? "One command prefix per line"} />
        <fieldset className="team-new-group">
          <legend className="team-new-legend">Never</legend>
          <div className="team-checks">
            {NEVER_CATEGORIES.map((category) => {
              // One it already holds can still be taken off.
              const off = held?.never.includes(category) === true && !tools.never.includes(category);
              return (
                <label key={category} className="team-check" data-off={off ? "true" : undefined}>
                  <input
                    type="checkbox"
                    name="never"
                    value={category}
                    disabled={off}
                    checked={tools.never.includes(category)}
                    onChange={(e) => setTools((t) => ({ ...t, never: e.target.checked ? NEVER_CATEGORIES.filter((c) => c === category || t.never.includes(c)) : t.never.filter((c) => c !== category) }))}
                  />
                  <code className="team-code">{category}</code>
                </label>
              );
            })}
          </div>
          {held === undefined ? null : <p className="team-new-hint">{held.note}</p>}
        </fieldset>
      </div>
    </Dialog>
  );
}

export function ShapeDialog({ form, onUse, onCancel }: { readonly form: CharterForm; readonly onUse: (shape: string) => void; readonly onCancel: () => void }) {
  const [shape, setShape] = useState(form.shape);
  // D216: a new wearer isn't offered Wright's look. A crew member already in it keeps it.
  const wrights = useWrightLook();
  const offered = AVATAR_SHAPES.filter((s) => s !== wrights || s === form.shape);
  return (
    <Dialog kind="decision" title="Shape" description={`The creature this crew member wears. ${wrights === "jellyfish" ? "The whale and the jellyfish are" : "The whale is"} Wright's.`} action={{ label: "Use shape", onAction: () => onUse(shape) }} onCancel={onCancel}>
      <fieldset className="team-new-group" data-testid="team-shape-picker">
        <legend className="team-new-legend">Shape</legend>
        <div className="team-shapes">
          {offered.map((s) => (
            <label key={s} className="team-shape">
              <input type="radio" name="shape" value={s} checked={shape === s} onChange={() => setShape(s)} />
              <span aria-hidden="true" className="team-shape-avatar">
                <Avatar agent={{ id: `shape-${s}`, name: s, shape: s, hue: form.hue }} state="idle" size={24} />
              </span>
              <span>{s}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </Dialog>
  );
}
