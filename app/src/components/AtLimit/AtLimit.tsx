// What happens when a token limit is reached (D327): the one choice, drawn the same at every limit. The kernel keeps it
// and acts on it (`kernel/src/budget/token-limits.ts`).
import { useId } from "react";
import type { TokenLimitChoice } from "../../api/contract";
import "./AtLimit.css";

export interface AtLimitProps {
  readonly value: TokenLimitChoice;
  readonly onPick: (choice: TokenLimitChoice) => void;
  /** Which limit it is, when a page has more than one. */
  readonly of?: string;
  /** A web task is one piece of work: at its number it reports and ends. */
  readonly oneTask?: boolean;
  readonly disabled?: boolean;
}

/** The two choices in words, also for a list of changes. */
export const choiceTitle = (choice: TokenLimitChoice, oneTask = false): string => (choice === "tell" ? "Tell me and go on" : oneTask ? "Report what it has, then end" : "Finish this one, then wait for me");

export function AtLimit({ value, onPick, of, oneTask = false, disabled = false }: AtLimitProps) {
  const id = useId();
  const says: Readonly<Record<TokenLimitChoice, string>> = {
    tell: "If it uses five times as much, it stops for a moment and asks you. The work is kept.",
    wait: oneTask ? "It gives its answer from what it has read so far." : "The next one starts when you say so, or the next day.",
  };
  return (
    <fieldset className="at-limit" disabled={disabled} data-testid="at-limit">
      <legend>When it reaches the number{of === undefined ? null : <span className="at-limit-of">: {of}</span>}</legend>
      <div className="at-limit-box">
        {(["tell", "wait"] as const).map((choice) => (
          <label key={choice}>
            <input type="radio" name={id} value={choice} checked={value === choice} onChange={() => onPick(choice)} aria-labelledby={`${id}-${choice}`} aria-describedby={`${id}-${choice}-d`} />
            <b id={`${id}-${choice}`}>{choiceTitle(choice, oneTask)}</b>
            <span id={`${id}-${choice}-d`}>{says[choice]}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
