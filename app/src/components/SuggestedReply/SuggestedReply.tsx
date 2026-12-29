// A suggested reply for a message box (D272): the choice an answer recommends waits in grey in the empty box, Tab puts it
// in, and the other choices are buttons under it. Every press here only FILLS the box; the owner sends.
//
// Built for any box that answers one text (`choicesOf`); a requirement conversation and Chat with Wright use it.
//
// The keyboard is never trapped: Tab is taken only while the grey text shows (an empty box, no modifier, no half-typed
// character), Shift+Tab never is, and Escape puts the suggestion aside so the next Tab moves on. Aside, its words are
// still there as a button.
import { useId, useState } from "react";
import type { KeyboardEvent, ReactNode, RefObject } from "react";
import { type Choices, replyText } from "./choices";
import "./SuggestedReply.css";

export interface SuggestedReply {
  /** The grey words, while they show: the box's placeholder. */
  readonly grey: string | undefined;
  /** What the box is described by, while the grey words show. */
  readonly describedBy: string | undefined;
  /** Runs the box's key; true when it was taken (the caller does nothing more with it). */
  readonly onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  /** Inside the box's own wrapper (`suggested-box`), after the box. */
  readonly hint: ReactNode;
  /** Under the box. */
  readonly others: ReactNode;
}

const NOTHING: SuggestedReply = { grey: undefined, describedBy: undefined, onKeyDown: () => false, hint: null, others: null };

export function useSuggestedReply({ choices, about, text, onFill, box }: {
  /** What the newest answer offers; `undefined` whenever nothing may be suggested. */
  readonly choices: Choices | undefined;
  /** Which answer they are from: a suggestion put aside stays aside until another answer comes. */
  readonly about: number | string;
  readonly text: string;
  readonly onFill: (text: string) => void;
  readonly box: RefObject<HTMLTextAreaElement | null>;
}): SuggestedReply {
  const [aside, setAside] = useState<number | string | null>(null);
  const describedBy = useId();
  if (choices === undefined || text !== "") return NOTHING;
  const suggested = aside === about ? undefined : choices.recommended;
  const fill = (choice: string): void => {
    const words = replyText(choice);
    onFill(words);
    const el = box.current;
    if (el === null) return;
    el.focus();
    // After React has put the words in: the caret goes behind them.
    requestAnimationFrame(() => {
      if (el.value === words) el.setSelectionRange(words.length, words.length);
    });
  };
  const rest = choices.all.filter((c) => c !== suggested);
  return {
    grey: suggested === undefined ? undefined : replyText(suggested),
    describedBy: suggested === undefined ? undefined : describedBy,
    onKeyDown: (event) => {
      if (suggested === undefined || event.nativeEvent.isComposing || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
      if (event.key !== "Tab" && event.key !== "Escape") return false;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Tab") fill(suggested);
      else setAside(about);
      return true;
    },
    hint:
      suggested === undefined ? null : (
        <>
          {/* Pressed with a finger or the mouse; the keyboard has Tab, so it is no stop of its own. */}
          <button type="button" className="suggested-use" tabIndex={-1} aria-label={`Use the suggested reply: ${replyText(suggested)}`} onClick={() => fill(suggested)} data-testid="suggested-use">
            Tab to use
          </button>
          <span id={describedBy} className="suggested-words">
            {`Suggested reply: ${replyText(suggested)} Press Tab to put it in the box, or Escape to leave it and move on. Nothing is sent until you press Send.`}
          </span>
        </>
      ),
    others: (
      <div className="suggested-others" role="group" aria-label={suggested === undefined ? "Suggested replies" : "Other replies"} data-testid="suggested-others">
        {suggested === undefined ? null : <span className="suggested-or">Or</span>}
        {rest.map((c) => (
          <button key={c} type="button" className="suggested-other" onClick={() => fill(c)}>
            {c}
          </button>
        ))}
      </div>
    ),
  };
}
