// The Loomwright screen's Setup tab (lc-3, AC2 and AC7): the workspace's readiness checks in the kernel's order, with
// progress ("N of M ready"). A `missing` or `partial` check whose fix is an action links to that action's card
// (`actionLink`, the fix's args carried as one `args` field); a `manual` fix shows its step. Evidence lines carry
// script text: untrusted, shown as text.
import { Badge, type BadgeTone } from "../../components/Badge/Badge";
import { safe } from "../settings/model";
import { NoMatch, Note } from "./parts";
import { checkStateWords, linkArgs, matchesSearch, readinessChecks, readinessText, searchTerms } from "./model";
import type { TabProps } from "./ProjectTabs";
import { actionLink } from "./route";

const TONE: Readonly<Record<string, BadgeTone>> = { ok: "ok", missing: "attention", partial: "attention", unknown: "neutral" };

export function SetupTab({ workspace, data, query = "" }: TabProps) {
  const progress = readinessText(data.readiness);
  // lc-8: a search keeps the readiness checks that match it.
  const terms = searchTerms(query);
  const checks = readinessChecks(data.readiness).filter((c) => matchesSearch(terms, c.id, c.state, checkStateWords(c.state), c.evidence, c.fix?.step));
  if (progress === null) {
    return <Note testId="loomwright-setup-none">{data.readiness.running ? "Readiness is being checked; the result is not in yet." : "Readiness has not been checked since the kernel started."}</Note>;
  }
  return (
    <div className="loomwright-area" data-testid="loomwright-setup">
      <p className="loomwright-label" data-testid="loomwright-setup-progress">
        {data.readiness.running ? `${progress} · checking again…` : progress}
      </p>
      {terms.length > 0 && checks.length === 0 ? <NoMatch query={query} /> : null}
      <ol className="loomwright-items" aria-label="Readiness checks">
        {checks.map((check) => {
          const fixable = (check.state === "missing" || check.state === "partial") && check.fix !== null;
          return (
            <li key={check.id} className="loomwright-item" data-testid="loomwright-check" data-check={check.id} data-state={check.state}>
              <span className="loomwright-mono">{safe(check.id)}</span> <Badge tone={TONE[check.state] ?? "neutral"}>{checkStateWords(check.state)}</Badge>
              <span className="loomwright-item-evidence">{safe(check.evidence)}</span>
              {fixable && check.fix?.kind === "action" ? (
                <span className="loomwright-item-evidence">
                  {`${safe(check.fix.step)} `}
                  <a className="loomwright-link" href={actionLink(workspace, check.fix.action, linkArgs(check.fix.args))} data-testid="loomwright-fix-link">
                    {`Open ${safe(check.fix.action)}`}
                  </a>
                </span>
              ) : null}
              {fixable && check.fix?.kind === "manual" ? (
                <span className="loomwright-item-evidence" data-testid="loomwright-fix-step">
                  {safe(check.fix.step)}
                </span>
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
