// D143: pickers in place of typed fields. Studio reads what this Mac offers (`GET /detect`: the models an idle session
// on the provider in use is offered, each with its effort levels; `GET /workspaces`: the saved folders) and offers
// those as choices. Every picker keeps "Other…", so a value Studio didn't list can still be typed: detection only
// proposes, the owner picks (invariant 1). When nothing was read (an older kernel, no provider ready, a failed read)
// the picker is the plain text field it replaced.
import { type TextareaHTMLAttributes, useEffect, useId, useRef, useState } from "react";
import type { DetectedModel, DetectResponse, SavedWorkspace, SavedWorkspacesResponse, StudioBridge } from "../../api/contract";
import { SelectField, TextField } from "../../components/Input/Input";

/** The select's value for "Other…": not a value any list offers (a model id, an effort or a folder never starts with a NUL). */
export const OTHER = "\u0000other";

export interface PickOption {
  readonly value: string;
  readonly label: string;
  /** Shown on hover: a model's description. */
  readonly title?: string;
}

/**
 * The models a picker offers from one `/detect` answer: the provider in use's list, else the first provider with a list
 * (an older kernel names none). Kept rows of an `unavailable` list still count: the list was read before. Empty: none.
 */
export function modelsOf(body: DetectResponse | undefined): readonly DetectedModel[] {
  if (body === undefined) return [];
  const own = typeof body.in_use === "string" ? body.models[body.in_use] : undefined;
  if (own !== undefined && own.rows.length > 0) return own.rows;
  if (typeof body.in_use === "string" && own !== undefined) return [];
  for (const list of Object.values(body.models)) if (list.rows.length > 0) return list.rows;
  return [];
}

/** A model as an option: its display name, with the value when the two differ ("Opus · opus"). */
export function modelOptions(models: readonly DetectedModel[]): readonly PickOption[] {
  return models.map((m) => ({ value: m.value, label: m.display_name === m.value || m.display_name === "" ? m.value : `${m.display_name} · ${m.value}`, ...(m.description === "" ? {} : { title: m.description }) }));
}

/**
 * The effort levels to offer for `model`: that model's own when it is listed, else every level any listed model has
 * (the model was typed by hand, so Studio can't say which apply). Empty: the plain field.
 */
export function effortOptions(models: readonly DetectedModel[], model: string): readonly PickOption[] {
  const own = models.find((m) => m.value === model || m.resolved === model);
  const levels = own !== undefined ? own.effort : [...new Set(models.flatMap((m) => m.effort))];
  return levels.map((e) => ({ value: e, label: e }));
}

/** `GET /detect` once on mount: the models to offer, `undefined` until it answers. A refusal or a thrown call reads as none. */
export function useDetectedModels(api: StudioBridge): readonly DetectedModel[] | undefined {
  const [models, setModels] = useState<readonly DetectedModel[] | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void (async () => {
      let rows: readonly DetectedModel[] = [];
      try {
        const res = await api.request<DetectResponse>({ method: "GET", path: "/detect" });
        if (res.ok) rows = modelsOf(res.body);
      } catch {
        rows = [];
      }
      if (live) setModels(rows);
    })();
    return () => {
      live = false;
    };
  }, [api]);
  return models;
}

/** `GET /workspaces` once on mount: the saved folders, `undefined` until it answers; none on a refusal. */
export function useSavedWorkspaces(api: StudioBridge): readonly SavedWorkspace[] | undefined {
  const [saved, setSaved] = useState<readonly SavedWorkspace[] | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void (async () => {
      let rows: readonly SavedWorkspace[] = [];
      try {
        const res = await api.request<SavedWorkspacesResponse>({ method: "GET", path: "/workspaces" });
        if (res.ok) rows = res.body.workspaces;
      } catch {
        rows = [];
      }
      if (live) setSaved(rows);
    })();
    return () => {
      live = false;
    };
  }, [api]);
  return saved;
}

export interface PickFieldProps {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly options: readonly PickOption[];
  /** The first option, for no value: "Pick a model", "Default". */
  readonly blank: string;
  /** Options before the listed ones, such as "Clear" for a field that clears. */
  readonly extra?: readonly PickOption[];
  readonly hint?: string;
  readonly testId?: string;
}

/**
 * A select of the listed options plus "Other…", which opens a text field for any value. A value not in the list opens
 * on Other… with that value. With no options it is the plain text field.
 */
export function PickField({ label, value, onChange, options, blank, extra = [], hint, testId }: PickFieldProps) {
  const listed = value === "" || options.some((o) => o.value === value) || extra.some((o) => o.value === value);
  const [other, setOther] = useState(!listed);
  const otherId = useId();
  // The last value this field sent itself. Only a value set from outside (a reset, a refill) moves Other…: unlisted
  // opens it, listed closes it. The field's own changes never do, so picking Other… (which sends "") keeps it open,
  // and typing through a listed value ("opus" on the way to "opus-x") doesn't close it under the owner.
  const own = useRef<string | null>(null);
  useEffect(() => {
    if (value === own.current) return;
    own.current = null;
    setOther(!listed);
  }, [value, listed]);
  const send = (next: string): void => {
    own.current = next;
    onChange(next);
  };
  if (options.length === 0) return <TextField label={label} value={value} onChange={(e) => onChange(e.target.value)} hint={hint} autoComplete="off" data-testid={testId} />;
  return (
    <div className="team-pick">
      <SelectField
        label={label}
        hint={hint}
        value={other ? OTHER : value}
        onChange={(e) => {
          if (e.target.value === OTHER) {
            setOther(true);
            send("");
            return;
          }
          setOther(false);
          send(e.target.value);
        }}
        data-testid={testId}
      >
        <option value="">{blank}</option>
        {[...extra, ...options].map((o) => (
          <option key={o.value} value={o.value} title={o.title}>
            {o.label}
          </option>
        ))}
        <option value={OTHER}>Other…</option>
      </SelectField>
      {other ? (
        <TextField
          id={otherId}
          label={`${label}, typed`}
          value={value}
          onChange={(e) => send(e.target.value)}
          autoComplete="off"
          data-testid={testId === undefined ? undefined : `${testId}-other`}
        />
      ) : null}
    </div>
  );
}

export interface TextAreaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "id"> {
  readonly label: string;
  readonly hint?: string;
}

/** A multi-line field in the Input primitives' look (`field-group`, `field-label`, `field`). */
export function TextArea({ label, hint, className, ...rest }: TextAreaProps) {
  const id = useId();
  return (
    <div className="field-group team-textarea">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <div className="field">
        <textarea {...rest} id={id} className={className ? `field-control ${className}` : "field-control"} aria-describedby={hint ? `${id}-hint` : undefined} />
      </div>
      {hint ? (
        <div className="field-hint" id={`${id}-hint`}>
          {hint}
        </div>
      ) : null}
    </div>
  );
}

/** The folder lines of a workspaces field, trimmed, blanks dropped. */
function lines(text: string): readonly string[] {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
}

export interface WorkspacePickerProps {
  /** The form's value: absolute folders, one per line. */
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly saved: readonly SavedWorkspace[] | undefined;
}

/**
 * The saved workspaces as checkboxes, then a field for any other folder, one per line. The form's value stays the
 * folders one per line: ticked saved folders first, then the typed ones. With no saved workspace it is the plain field.
 */
export function WorkspacePicker({ value, onChange, saved }: WorkspacePickerProps) {
  const chosen = lines(value);
  const savedPaths = (saved ?? []).map((w) => w.path);
  const typed = chosen.filter((p) => !savedPaths.includes(p));
  const ticked = savedPaths.filter((p) => chosen.includes(p));
  const [draft, setDraft] = useState(typed.join("\n"));
  // Keep the typed field in step when the value changes from outside (a reset); typing keeps its own blank lines.
  const typedText = typed.join("\n");
  useEffect(() => {
    setDraft((d) => (lines(d).join("\n") === typedText ? d : typedText));
  }, [typedText]);
  const compose = (nextTicked: readonly string[], nextTyped: string): void => onChange([...nextTicked, ...lines(nextTyped).filter((p) => !nextTicked.includes(p))].join("\n"));
  if (savedPaths.length === 0) {
    return <TextArea label="Workspaces" rows={2} value={value} onChange={(e) => onChange(e.target.value)} hint="One absolute folder per line" data-testid="team-workspaces" />;
  }
  return (
    <fieldset className="team-new-group" data-testid="team-workspaces">
      <legend className="team-new-legend">Workspaces</legend>
      <ul className="team-pick-list">
        {(saved ?? []).map((w) => (
          <li key={w.id}>
            <label className="team-pick-check">
              <input
                type="checkbox"
                checked={ticked.includes(w.path)}
                onChange={(e) => compose(e.target.checked ? [...ticked, w.path] : ticked.filter((p) => p !== w.path), draft)}
                data-testid="team-workspace-saved"
                data-path={w.path}
              />
              <span>{w.repo === null ? w.path : `${w.repo} · ${w.path}`}</span>
            </label>
          </li>
        ))}
      </ul>
      <TextArea
        label="Other folders"
        rows={2}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          compose(ticked, e.target.value);
        }}
        hint="One absolute folder per line"
        data-testid="team-workspaces-other"
      />
    </fieldset>
  );
}
