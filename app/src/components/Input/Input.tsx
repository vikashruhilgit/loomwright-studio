// Input (docs/design/design-system/components/Input). Fields rest on
// `surface` with a `border` edge (at least 3:1, WCAG 1.4.11), darken it on
// hover, and swap it for an `accent` edge and ring on focus.
//
// - `TextField`: `variant="text"` or `"search"` (leading search icon, trailing
//   kbd hint). `SelectField`: a native select with a trailing chevron.
//   Both render the visible `label` above the field (wired with htmlFor/id), an
//   optional `hint` under it, and for `error` a `danger` edge plus the message,
//   with `aria-invalid="true"` and `aria-describedby` pointing at it.
// - `Composer`: the one message box of every chat (D279), on `surface`. It has
//   no visible label, so `aria-label` is required. At rest it is one line; with
//   the cursor or text in it a row opens under the text, with its `tool` left
//   and Send right. Enter sends, Shift+Enter inserts a newline, it grows to six
//   lines then scrolls (CSS `field-sizing: content` with a six-line
//   max-height), and while an answer is being written Stop stands in Send's
//   place (`stop`).
// Glyphs (search, chevron) are inline `currentColor` SVGs: no icon library ships here.
import { type ComponentPropsWithRef, type KeyboardEvent, type ReactNode, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../Button/Button";
import { showKeys } from "../../platform/keys";
import "./Input.css";

interface FieldTextProps {
  /** Defaults to a generated id. */
  readonly id?: string;
  /** Shown above the field in the label style; never replaced by the placeholder. */
  readonly label: string;
  readonly hint?: ReactNode;
  /** The message under the field; sets `aria-invalid` and `aria-describedby`. Not an apology. */
  readonly error?: string;
  /** The label is read by assistive tech but not drawn: for a field in a row whose title already says it. */
  readonly labelHidden?: boolean;
}

function useFieldIds(props: FieldTextProps, extraDescribedBy: string | undefined) {
  const generated = useId();
  const id = props.id ?? generated;
  const hintId = props.hint ? `${id}-hint` : undefined;
  const errorId = props.error ? `${id}-error` : undefined;
  const describedBy = [errorId, hintId, extraDescribedBy].filter(Boolean).join(" ") || undefined;
  return { id, hintId, errorId, describedBy };
}

function FieldFrame({
  id,
  label,
  labelHidden,
  hint,
  error,
  hintId,
  errorId,
  variant,
  children,
}: FieldTextProps & {
  readonly id: string;
  readonly hintId: string | undefined;
  readonly errorId: string | undefined;
  readonly variant: "text" | "search" | "select";
  readonly children: ReactNode;
}) {
  return (
    <div className="field-group">
      <label className={labelHidden === true ? "field-label field-label-hidden" : "field-label"} htmlFor={id}>
        {label}
      </label>
      <div className="field" data-variant={variant} data-invalid={error ? "true" : undefined}>
        {children}
      </div>
      {hint ? (
        <div className="field-hint" id={hintId}>
          {hint}
        </div>
      ) : null}
      {error ? (
        <div className="field-hint field-error" id={errorId}>
          {error}
        </div>
      ) : null}
    </div>
  );
}

function SearchGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  );
}

function ChevronGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

export interface TextFieldProps extends FieldTextProps, Omit<ComponentPropsWithRef<"input">, "id" | "type" | "children"> {
  readonly variant?: "text" | "search";
  /** The text variant's input type; the search variant is always `type="search"`. */
  readonly type?: "text" | "email" | "url" | "password" | "number" | "time";
  /** Search only: replaces the built-in leading search glyph. */
  readonly icon?: ReactNode;
  /** Search only: the trailing shortcut hint, for example "/". */
  readonly kbd?: string;
  /** Search only: a tag that stands in the field before what is typed (a picked filter). */
  readonly tag?: ReactNode;
  /** Search only: the field opens a list. Draws the select's chevron at its end; the caller owns the list. */
  readonly opens?: boolean;
}

export function TextField({
  id: idProp,
  label,
  labelHidden,
  hint,
  error,
  variant = "text",
  type = "text",
  icon,
  kbd,
  tag,
  opens = false,
  className,
  "aria-describedby": ariaDescribedBy,
  ...rest
}: TextFieldProps) {
  const { id, hintId, errorId, describedBy } = useFieldIds({ id: idProp, label, hint, error }, ariaDescribedBy);
  const search = variant === "search";
  return (
    <FieldFrame id={id} label={label} labelHidden={labelHidden} hint={hint} error={error} hintId={hintId} errorId={errorId} variant={variant}>
      {search ? (
        <span className="field-icon" aria-hidden="true">
          {icon ?? <SearchGlyph />}
        </span>
      ) : null}
      {search ? tag : null}
      <input
        {...rest}
        id={id}
        type={search ? "search" : type}
        className={className ? `field-control ${className}` : "field-control"}
        aria-invalid={error ? "true" : undefined}
        aria-describedby={describedBy}
      />
      {search && kbd ? (
        <kbd className="field-kbd" aria-hidden="true">
          {showKeys(kbd)}
        </kbd>
      ) : null}
      {search && opens ? (
        <span className="field-icon" aria-hidden="true">
          <ChevronGlyph />
        </span>
      ) : null}
    </FieldFrame>
  );
}

export interface SelectFieldProps extends FieldTextProps, Omit<ComponentPropsWithRef<"select">, "id"> {}

export function SelectField({
  id: idProp,
  label,
  labelHidden,
  hint,
  error,
  className,
  children,
  "aria-describedby": ariaDescribedBy,
  ...rest
}: SelectFieldProps) {
  const { id, hintId, errorId, describedBy } = useFieldIds({ id: idProp, label, hint, error }, ariaDescribedBy);
  return (
    <FieldFrame id={id} label={label} labelHidden={labelHidden} hint={hint} error={error} hintId={hintId} errorId={errorId} variant="select">
      <select
        {...rest}
        id={id}
        className={className ? `field-control ${className}` : "field-control"}
        aria-invalid={error ? "true" : undefined}
        aria-describedby={describedBy}
      >
        {children}
      </select>
      <span className="field-icon field-chevron" aria-hidden="true">
        <ChevronGlyph />
      </span>
    </FieldFrame>
  );
}

/** The button that ends the answer being written; it stands where Send does. */
export interface ComposerStop {
  readonly onStop: () => void;
  /** Stop was pressed and the answer has not ended yet: a second press does nothing. */
  readonly stopping?: boolean;
  /** What it stops, for a screen reader and as the tip, for example "Stop Wright's answer". */
  readonly label?: string;
  readonly disabled?: boolean;
  readonly testId?: string;
}

export interface ComposerProps
  extends Omit<ComponentPropsWithRef<"textarea">, "value" | "defaultValue" | "onChange" | "aria-label" | "children" | "rows"> {
  /** Required: the composer has no visible label. */
  readonly "aria-label": string;
  /** Controlled text; omit it (and pass `defaultValue`) to let the composer own its text. */
  readonly value?: string;
  readonly defaultValue?: string;
  readonly onValueChange?: (value: string) => void;
  /** Called with the text on Enter or Send. An uncontrolled composer then clears itself. */
  readonly onSend: (text: string) => void;
  /** While an answer is being written: Stop takes Send's place. */
  readonly stop?: ComposerStop | undefined;
  /** Enter still sends while Stop shows (a chat whose messages queue). Without it, Enter waits for the answer. */
  readonly sendsMeanwhile?: boolean;
  /** One quiet line in the row while the owner writes and Stop shows: what Enter does now. */
  readonly note?: string | undefined;
  readonly sending?: boolean;
  /** The box stands in a page that scrolls: the element around it (the box and what stands under it) stays in sight as it opens and grows. */
  readonly scrollsWithPage?: boolean;
  /** Send waits for something else: the button's own reason and state. */
  readonly send?: { readonly disabled?: boolean; readonly title?: string | undefined; readonly describedBy?: string | undefined; readonly testId?: string };
  /** A control of the box itself (Talk): an icon at the right of the resting line, at the left of the open row. */
  readonly tool?: ReactNode;
  /** The words waiting in the empty box are a suggestion (D272): `hint` stands on the line's right. */
  readonly suggested?: { readonly shown: boolean; readonly hint: ReactNode };
}

/** After Stop leaves its place, a press meant for it must not send what is typed. */
const AFTER_STOP_MS = 500;

export function Composer({
  value,
  defaultValue = "",
  onValueChange,
  onSend,
  stop,
  sendsMeanwhile = false,
  note,
  sending = false,
  scrollsWithPage = false,
  send: sendButton,
  tool,
  suggested,
  onKeyDown,
  onFocus,
  className,
  disabled,
  ref,
  ...rest
}: ComposerProps) {
  const [inner, setInner] = useState(defaultValue);
  const controlled = value !== undefined;
  const text = controlled ? value : inner;
  const [focused, setFocused] = useState(false);
  const open = focused || text !== "";
  const root = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => field.current as HTMLTextAreaElement, []);

  // The box closes only when the press that left it is over: closing under a held pointer would move the page, and the
  // press would land on something else.
  const pointerDown = useRef(false);
  useEffect(() => {
    const leave = (): void => {
      if (root.current?.contains(document.activeElement) !== true) setFocused(false);
    };
    const down = (): void => void (pointerDown.current = true);
    let timer: number | undefined;
    const up = (): void => {
      pointerDown.current = false;
      // After the press's own click.
      timer = window.setTimeout(leave, 0);
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
    };
  }, []);

  // A button that had the focus and is gone (Stop once the answer ended, Talk once a talk began) hands it to the text.
  // An observer: `tool` draws itself, so this component may not render when it leaves.
  const had = useRef<Element | null>(null);
  useEffect(() => {
    if (root.current === null) return;
    const observer = new MutationObserver(() => {
      if (had.current === null || had.current.isConnected) return;
      had.current = null;
      if (document.activeElement === null || document.activeElement === document.body) field.current?.focus();
    });
    observer.observe(root.current, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (scrollsWithPage && focused) root.current?.parentElement?.scrollIntoView?.({ block: "nearest" });
  }, [scrollsWithPage, focused, text]);

  const stops = stop !== undefined;
  const stoppedAt = useRef(0);
  const stopped = useRef(stops);
  useLayoutEffect(() => {
    if (stopped.current && !stops) stoppedAt.current = performance.now();
    stopped.current = stops;
  }, [stops]);

  const update = (next: string) => {
    if (!controlled) setInner(next);
    onValueChange?.(next);
  };

  const send = () => {
    if ((stops && !sendsMeanwhile) || sending || disabled || sendButton?.disabled || text.trim() === "") return;
    onSend(text);
    if (!controlled) setInner("");
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    // Enter sends; Shift+Enter falls through to the platform's newline. Never send mid-composition: Enter there commits
    // the composed text (229 is the key code an input method's own key carries). A held Enter sends once.
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      if (!event.repeat) send();
    }
  };

  return (
    // The box around the text is no control: a press on its empty part puts the cursor in the text.
    <div
      ref={root}
      className="composer"
      data-open={open ? "" : undefined}
      onFocus={(event) => {
        had.current = event.target;
        if (event.target instanceof HTMLTextAreaElement) setFocused(true);
      }}
      onBlur={(event) => {
        // Another window took the keyboard: the cursor is still here.
        if (document.activeElement === event.target) return;
        had.current = null;
        if (!pointerDown.current && !event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
      onMouseDown={(event) => {
        if (event.target instanceof Element && event.target.closest("textarea, button") !== null) return;
        event.preventDefault();
        field.current?.focus();
      }}
    >
      <div className="composer-text suggested-box" data-suggested={suggested?.shown === true}>
        <textarea
          {...rest}
          ref={field}
          rows={1}
          disabled={disabled}
          className={className ? `composer-input ${className}` : "composer-input"}
          value={text}
          onChange={(event) => update(event.target.value)}
          onFocus={onFocus}
          onKeyDown={handleKeyDown}
        />
        {suggested?.hint}
      </div>
      {open || stops || (tool !== undefined && tool !== null) ? (
        <div className="composer-row">
          {open || !stops ? tool : null}
          {open && stops && note !== undefined && text !== "" ? <span className="composer-note">{note}</span> : null}
          <span className="composer-gap" />
          {stops ? (
            <Button
              key="stop"
              variant="secondary"
              size="row"
              icon={<StopGlyph />}
              loading={stop.stopping === true}
              disabled={disabled === true || stop.disabled === true}
              aria-label={stop.label}
              title={stop.label}
              onClick={stop.onStop}
              data-testid={stop.testId}
            >
              Stop
            </Button>
          ) : open ? (
            <Button
              key="send"
              variant="primary"
              size="row"
              kbd="⏎"
              loading={sending}
              disabled={disabled === true || sendButton?.disabled === true}
              title={sendButton?.title}
              aria-describedby={sendButton?.describedBy}
              onClick={(event) => {
                // `detail` is 0 for a press from the keyboard.
                if (event.detail > 0 && stoppedAt.current > 0 && performance.now() - stoppedAt.current < AFTER_STOP_MS) return;
                send();
              }}
              data-testid={sendButton?.testId}
            >
              Send
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function StopGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor">
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </svg>
  );
}
