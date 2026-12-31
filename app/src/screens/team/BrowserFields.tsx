// The Edit form's browser part (D230, docs/design/mockups/browser-access.html): who may browse, which model reads the
// pages, and the limits for one task. The last two show only when the browser is on.
import { type ReactNode, useId, useRef, useState } from "react";
import type { DetectedModel } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { TextField } from "../../components/Input/Input";
import { countText } from "../../components/format";
import { BROWSER_ACCESS, BROWSER_LIMITS, type BrowserForm, browserLimitProblem, chosenModel, namedModel, pickAccess, siteOf, useModel } from "./browser";
import { linesOf } from "./model";
import { PickField, modelOptions } from "./pickers";

export interface BrowserFieldsProps {
  /** The first group's own id, so a link can open the form there. */
  readonly id?: string;
  readonly form: BrowserForm;
  readonly was: BrowserForm;
  readonly set: (patch: Partial<BrowserForm>) => void;
  readonly name: string;
  /** The member's own model as the form has it now. */
  readonly model: string;
  readonly models: readonly DetectedModel[];
  /** Why the kernel refused a field. */
  readonly errors: Partial<Record<keyof BrowserForm, string>>;
  /** What happens at the tokens for one task (D327). */
  readonly atLimit?: ReactNode;
}

interface OptionProps {
  readonly group: string;
  readonly value: string;
  readonly checked: boolean;
  readonly onPick: () => void;
  readonly title: string;
  readonly children: ReactNode;
}

/** One choice of a group, with its sentence. */
export function Option({ group, value, checked, onPick, title, children }: OptionProps) {
  const id = useId();
  return (
    <label className="crew-opt">
      <input type="radio" name={group} value={value} checked={checked} onChange={onPick} aria-labelledby={`${id}-t`} aria-describedby={`${id}-d`} />
      <b id={`${id}-t`}>{title}</b>
      <span id={`${id}-d`}>{children}</span>
    </label>
  );
}

function Sites({ value, onChange, error }: { readonly value: string; readonly onChange: (sites: string) => void; readonly error: string | undefined }) {
  const [typed, setTyped] = useState("");
  const [bad, setBad] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const sites = linesOf(value);
  const add = (): void => {
    const site = siteOf(typed);
    setBad(site === undefined);
    field.current?.focus();
    if (site === undefined) return;
    setTyped("");
    if (!sites.includes(site)) onChange([...sites, site].join("\n"));
  };
  return (
    <div className="crew-box" data-testid="team-browser-sites">
      {sites.map((site) => (
        <div key={site} className="crew-site">
          <b>{site}</b>
          <button
            type="button"
            className="crew-undo"
            aria-label={`Remove ${site}`}
            onClick={() => {
              // The row goes with its button, so focus moves on first.
              field.current?.focus();
              onChange(sites.filter((s) => s !== site).join("\n"));
            }}
          >
            Remove
          </button>
        </div>
      ))}
      <div className="crew-site crew-site-add">
        <TextField
          ref={field}
          label="Add a site"
          labelHidden
          placeholder="Add a site, such as nodejs.org"
          autoComplete="off"
          value={typed}
          error={bad ? "Type a site such as nodejs.org." : error}
          onChange={(e) => {
            setTyped(e.target.value);
            setBad(false);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            // Enter adds the site. It must not save the form.
            e.preventDefault();
            add();
          }}
        />
        <Button onClick={add}>Add</Button>
      </div>
    </div>
  );
}

export function BrowserFields({ id, form, was, set, name, model, models, errors, atLimit }: BrowserFieldsProps) {
  const group = useId();
  const own = chosenModel(form.browserModel);
  const reads = form.browserModel === "same" ? model : own;
  const reader = reads === undefined || reads === "" ? undefined : namedModel(models, reads);
  const memberModel = model === "" ? "" : ` (${namedModel(models, model).name})`;
  // Anthropic's price list, 2026-12-28: Opus $4 and $20, Sonnet $2 and $10 per million tokens.
  const cost = reader === undefined ? "" : reader.family === "opus" ? `Today that is ${reader.name}, which costs about twice as much as Sonnet.` : `Today that is ${reader.name}.`;
  const pickOwn = (): void => {
    if (own === undefined) set({ browserModel: useModel(models.find((m) => namedModel(models, m.value).family === "sonnet")?.value ?? "") });
  };
  const what: Readonly<Record<BrowserForm["browserAccess"], string>> = {
    off: `${name} can't open any page.`,
    public: "Read any public page that allows it. Signed in to nothing.",
    sites: "Nothing else opens, not even from a link.",
  };
  return (
    <>
      <fieldset id={id} tabIndex={-1} className="team-new-group" data-testid="team-browser">
        <legend className="team-new-legend">Browser</legend>
        <div className="crew-box">
          {BROWSER_ACCESS.map(({ value, label }) => (
            <Option key={value} group={`${group}-access`} value={value} checked={form.browserAccess === value} onPick={() => set(pickAccess(form, value))} title={label}>
              {what[value]}
            </Option>
          ))}
        </div>
        {errors.browserAccess === undefined ? null : <div className="field-hint field-error">{errors.browserAccess}</div>}
        {form.browserAccess === "sites" ? <Sites value={form.browserSites} onChange={(browserSites) => set({ browserSites })} error={errors.browserSites} /> : null}
      </fieldset>
      {form.browserAccess === "off" ? null : (
        <>
          <fieldset className="team-new-group" data-testid="team-browser-model">
            <legend className="team-new-legend">Model for web pages</legend>
            <div className="crew-box">
              <Option group={`${group}-model`} value="same" checked={form.browserModel === "same"} onPick={() => set({ browserModel: "same" })} title={`Same as ${name}${memberModel}`}>
                {`Follows ${name}'s model above. ${name} may pick another for one task, and the record shows it.`}
                {form.browserModel === "same" ? ` ${cost}` : ""}
              </Option>
              <Option group={`${group}-model`} value="use" checked={own !== undefined} onPick={pickOwn} title="A model I choose">
                {`${name} must ask you before it uses another.`}
              </Option>
              {own === undefined ? null : (
                <div className="crew-opt-more">
                  <PickField label="Model for web pages" value={own} onChange={(m) => set({ browserModel: useModel(m) })} options={modelOptions(models)} blank="Pick a model" hint={cost} error={errors.browserModel} testId="team-browser-own" />
                </div>
              )}
              <Option group={`${group}-model`} value="ask" checked={form.browserModel === "ask"} onPick={() => set({ browserModel: "ask" })} title="Ask me each time">
                A card asks which model before each task. Nothing starts until you answer.
              </Option>
            </div>
            {reader?.family === "haiku" ? (
              <p className="crew-warn" data-testid="team-browser-haiku">
                <strong>{own === undefined ? `${name} runs on Haiku, so Haiku would read the pages.` : "Haiku is the easiest to fool."}</strong> A page that hides instructions is likelier to trick it. Sonnet is safer here.
              </p>
            ) : null}
            <p className="team-new-hint">Name a model in the chat and it is used for that task, whatever is set here.</p>
          </fieldset>
          <fieldset className="team-new-group" data-testid="team-browser-limits">
            <legend className="team-new-legend">Limits for one browser task</legend>
            <div className="team-new-row">
              {BROWSER_LIMITS.map(({ key, label, hint, suggested, max }) => (
                <TextField
                  key={key}
                  label={label}
                  inputMode="numeric"
                  autoComplete="off"
                  value={form[key]}
                  onChange={(e) => set({ [key]: e.target.value })}
                  error={browserLimitProblem(form[key], max) ?? errors[key]}
                  hint={
                    <>
                      {hint}. {was[key] === "" ? <span className="crew-suggested">Suggested: {countText(suggested)}, not saved</span> : `Saved: ${countText(Number(was[key]))}`}
                    </>
                  }
                />
              ))}
            </div>
            {atLimit}
            {was.browserPages === "" ? <p className="team-new-hint">{`${name} can't start a browser task until you save these.`}</p> : null}
          </fieldset>
        </>
      )}
    </>
  );
}
