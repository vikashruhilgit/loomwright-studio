// D298: a run that waits for another run: the sentence and which run has what (`./held-elsewhere.ts`).
import type { HeldElsewhere } from "../../api/contract";
import { heldLines, heldSentence } from "./held-elsewhere";
import "./held-elsewhere.css";

/** Spans only, so it can sit inside a paragraph or a card's reason line. */
export function HeldElsewhereLines({ held }: { readonly held: HeldElsewhere | undefined }) {
  const lines = heldLines(held);
  return (
    <span className="held-elsewhere" data-testid="held-elsewhere">
      <span>{heldSentence(held)}</span>
      {lines.map((line, i) => (
        <span key={i} className="held-elsewhere-item" data-testid="held-elsewhere-item">
          {line}
        </span>
      ))}
    </span>
  );
}
