// D304: a run or lanes that stopped for a changed setup (`./setup-stop.ts`), with a link to each card that answers it.
import { Fragment } from "react";
import type { SetupStopped } from "./setup-stop";

/** Spans only, so it can sit inside a paragraph or a card's reason line. */
export function SetupStopLines({ stopped }: { readonly stopped: SetupStopped }) {
  return (
    <span data-testid="setup-stop">
      {stopped.parts.map((p, i) => (
        <Fragment key={p.text}>
          {i === 0 ? null : " "}
          {p.text}
          {p.card === undefined ? null : (
            <>
              {" "}
              <a className="loomwright-link" href={`#/approvals/${p.card}`} data-testid="setup-stop-link">
                Review the change
              </a>
            </>
          )}
        </Fragment>
      ))}
    </span>
  );
}
