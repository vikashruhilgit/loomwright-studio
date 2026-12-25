// Wright's access card (D217): what a held `kernel_access_request` asks, in the kernel's own fixed words. Wright writes
// none of them, so the owner decides by what the kernel will do, not by a model's account of it.
//
// The kernel's `choices` give the card its two answers ("Allow", "Not now") and no Always, as every kernel-held card
// (D107), so nothing here gates a button.
import type { Approval } from "../../api/contract";
import { ACCESS_REQUEST_ACTION, payloadTool } from "./kernel-mirror";
import { printable } from "./printable";
import "./approvals.css";

/** The card's words: its title and its lines, each with the part before its first colon as a label when it has one. */
export interface AccessRequest {
  readonly title: string;
  readonly lines: readonly { readonly label: string | undefined; readonly text: string }[];
}

/** The access card approval `a` is, or `undefined`. */
export function accessRequestOf(a: Approval): AccessRequest | undefined {
  if (a.action !== ACCESS_REQUEST_ACTION || payloadTool(a.payload) !== `mcp__kernel__${ACCESS_REQUEST_ACTION}` || a.display === undefined) return undefined;
  const [title, ...rest] = a.display.split("\n").map((l) => printable(l));
  if (title === undefined || title === "") return undefined;
  return {
    title,
    lines: rest.map((line) => {
      const at = line.indexOf(": ");
      return at < 0 ? { label: undefined, text: line } : { label: line.slice(0, at), text: line.slice(at + 2) };
    }),
  };
}

/** The lines under the panel's title, which is the card's own (`AccessRequest.title`). */
export function AccessRequestCard({ request }: { readonly request: AccessRequest }) {
  return (
    <section className="approvals-merge" aria-label={request.title} data-testid="access-card">
      <dl className="approvals-merge-body approvals-access-body">
        {request.lines.map((line) =>
          line.label === undefined ? null : (
            <div className="approvals-merge-row" key={line.label}>
              <dt className="approvals-label">{line.label}</dt>
              <dd className="approvals-merge-value">
                <p className="approvals-access-text">{line.text}</p>
              </dd>
            </div>
          ),
        )}
      </dl>
      {request.lines.map((line) =>
        line.label === undefined ? (
          <p className="approvals-access-foot" key={line.text}>
            {line.text}
          </p>
        ) : null,
      )}
    </section>
  );
}
