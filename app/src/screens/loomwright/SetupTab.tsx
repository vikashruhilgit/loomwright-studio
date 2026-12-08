// The Loomwright screen's Setup tab (lc-3, AC2 and AC7): the workspace's readiness checks in the kernel's order, with
// progress ("N of M ready"). A `missing` or `partial` check whose fix is an action links to that action's card
// (`actionLink`, the fix's args carried as one `args` field); a `manual` fix shows its step. Evidence lines carry
// script text: untrusted, shown as text.
import { useState } from "react";
import { Badge, type BadgeTone } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { safe } from "../settings/model";
import { checkReadiness, replyProblem } from "./cockpit-api";
import { NoMatch, Note } from "./parts";
import { checkStateWords, linkArgs, matchesSearch, readinessChecks, readinessCount, readinessText, searchTerms } from "./model";
import type { TabProps } from "./ProjectTabs";
import { actionLink } from "./route";

const TONE: Readonly<Record<string, BadgeTone>> = { ok: "ok", missing: "attention", partial: "attention", unknown: "neutral" };

function CheckMark({ state }: { readonly state: string }) {
  const ok = state === "ok";
  return (
    <svg className="loomwright-check-mark" data-state={state} viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      {ok ? <path d="m5 12.5 4.5 4.5L19 7" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /> : <path d="M12 8v5M12 16h.01" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />}
    </svg>
  );
}

function CheckSetup({ api, workspace, running, again, reload }: Pick<TabProps, "api" | "workspace" | "reload"> & { readonly running: boolean; readonly again: boolean }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const check = async (): Promise<void> => {
    if (busy || running) return;
    setBusy(true);
    const reply = await checkReadiness(api, workspace);
    setBusy(false);
    if (reply.kind !== "ok") {
      setProblem(`Check failed: ${replyProblem("POST /loomwright/workspaces/:id/readiness", reply)}.`);
      return;
    }
    setProblem(undefined);
    reload();
  };
  return (
    <div className="loomwright-setup-check">
      <Button size="row" variant="primary" loading={busy || running} disabled={busy || running} onClick={() => void check()} data-testid="loomwright-check-setup">
        {again ? "Check again" : "Check setup"}
      </Button>
      {problem === undefined ? null : (
        <p className="loomwright-problem" role="alert" data-testid="loomwright-check-setup-problem">
          {problem}
        </p>
      )}
    </div>
  );
}

export function SetupTab({ api, workspace, data, reload, query = "" }: TabProps) {
  const progress = readinessText(data.readiness);
  const count = readinessCount(data.readiness);
  const running = data.readiness.running;
  // lc-8: a search keeps the readiness checks that match it.
  const terms = searchTerms(query);
  const checks = readinessChecks(data.readiness).filter((c) => matchesSearch(terms, c.id, c.state, checkStateWords(c.state), c.evidence, c.fix?.step));
  if (progress === null) {
    return (
      <div className="loomwright-area" data-testid="loomwright-setup">
        <Note testId="loomwright-setup-none">{running ? "Readiness is being checked; the result is not in yet." : "Readiness has not been checked since the kernel started."}</Note>
        <CheckSetup api={api} workspace={workspace} running={running} again={false} reload={reload} />
      </div>
    );
  }
  return (
    <div className="loomwright-area" data-testid="loomwright-setup">
      <div className="loomwright-setup-head">
        <p className="loomwright-label" data-testid="loomwright-setup-progress">
          {running ? `${progress} · checking again…` : progress}
        </p>
        {count === null ? null : count.ready === count.total ? <Badge tone="ok">Ready</Badge> : <Badge tone="attention">{`${count.total - count.ready} to fix`}</Badge>}
        <CheckSetup api={api} workspace={workspace} running={running} again reload={reload} />
      </div>
      {terms.length > 0 && checks.length === 0 ? <NoMatch query={query} /> : null}
      <ol className="loomwright-checks" aria-label="Readiness checks">
        {checks.map((check) => {
          const fixable = (check.state === "missing" || check.state === "partial") && check.fix !== null;
          return (
            <li key={check.id} data-testid="loomwright-check" data-check={check.id} data-state={check.state}>
              <CheckMark state={check.state} />
              <span className="loomwright-check-copy">
                <span className="loomwright-mono">{safe(check.id)}</span>
                <Badge tone={TONE[check.state] ?? "neutral"}>{checkStateWords(check.state)}</Badge>
                <span className="loomwright-item-evidence">{safe(check.evidence)}</span>
                {fixable && check.fix?.kind === "manual" ? (
                  <span className="loomwright-item-evidence" data-testid="loomwright-fix-step">
                    {safe(check.fix.step)}
                  </span>
                ) : null}
                {fixable && check.fix?.kind === "action" ? <span className="loomwright-item-evidence">{safe(check.fix.step)}</span> : null}
              </span>
              {fixable && check.fix?.kind === "action" ? (
                <a className="loomwright-link" href={actionLink(workspace, check.fix.action, linkArgs(check.fix.args))} data-testid="loomwright-fix-link">
                  {`Open ${safe(check.fix.action)}`}
                </a>
              ) : (
                <span />
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
