// D304: a run or lanes that stopped for a changed setup (`./setup-stop.ts`), with a link to the card that answers it.
import type { SetupStopped } from "./setup-stop";

/** Spans only, so it can sit inside a paragraph or a card's reason line. */
export function SetupStopLines({ stopped }: { readonly stopped: SetupStopped }) {
  return (
    <span data-testid="setup-stop">
      {stopped.text}
      {stopped.card === undefined ? null : (
        <>
          {" "}
          <a className="loomwright-link" href={`#/approvals/${stopped.card}`} data-testid="setup-stop-link">
            Review the change
          </a>
        </>
      )}
    </span>
  );
}
