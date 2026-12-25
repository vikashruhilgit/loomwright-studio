// The Setup checks section of a project's Settings (D202; lc-3, AC2 and AC7): the workspace's readiness checks in the kernel's order, with
// progress ("N of M ready"). A `missing` or `partial` check whose fix is an action links to that action's card
// (`actionLink`, the fix's args carried as one `args` field); a `studio` fix is a button to the place in Studio that
// does it (Integrations for the repo's policy; the cockpit's own report refresh); a `manual` fix shows its step, whose
// words say why Studio can't take it. Evidence lines carry script text: untrusted, shown as text.
import { useState } from "react";
import { Badge, type BadgeTone } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { safe } from "../settings/model";
import { checkReadiness, refreshWorkspace, replyProblem } from "./cockpit-api";
import { CheckMark, NoMatch, Note } from "./parts";
import { checkStateWords, linkArgs, matchesSearch, readinessChecks, readinessText, searchTerms, setupCount } from "./model";
import type { TabProps } from "./ProjectTabs";
import { actionLink } from "./route";

const TONE: Readonly<Record<string, BadgeTone>> = { ok: "ok", missing: "attention", partial: "attention", unknown: "neutral" };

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

/** Integrations, where a repo's policy is detected. */
export const INTEGRATIONS_HASH = "#/integrations";

/** A `studio` fix: a button that does the step, here or in the Studio place that has it. */
function StudioFix({ api, workspace, place, reload }: Pick<TabProps, "api" | "workspace" | "reload"> & { readonly place: "repo_policy" | "refresh_reports" }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  if (place === "repo_policy") {
    return (
      <a className="loomwright-link" href={INTEGRATIONS_HASH} data-testid="loomwright-fix-studio" data-place={place}>
        Open Integrations
      </a>
    );
  }
  const refresh = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    const reply = await refreshWorkspace(api, workspace);
    setBusy(false);
    setProblem(reply.kind === "ok" ? undefined : `Refresh failed: ${replyProblem("POST /loomwright/workspaces/:id/refresh", reply)}.`);
    reload();
  };
  return (
    <span>
      <Button size="row" variant="secondary" loading={busy} onClick={() => void refresh()} data-testid="loomwright-fix-studio" data-place={place}>
        Refresh reports
      </Button>
      {problem === undefined ? null : (
        <span className="loomwright-problem" role="alert">
          {problem}
        </span>
      )}
    </span>
  );
}

export function SetupTab({ api, workspace, data, reload, query = "" }: TabProps) {
  const progress = readinessText(data.readiness);
  const count = setupCount(data.readiness);
  const running = data.readiness.running;
  // lc-8: a search keeps the readiness checks that match it.
  const terms = searchTerms(query);
  const checks = readinessChecks(data.readiness).filter((c) => matchesSearch(terms, c.id, c.state, checkStateWords(c.state), c.evidence, c.fix?.step));
  if (progress === null) {
    return (
      <div className="loomwright-area" data-testid="loomwright-setup">
        <Note testId="loomwright-setup-none">{running ? "Checking the setup; the result is not in yet." : "Not checked since Studio started, so what is ready isn't known."}</Note>
        <CheckSetup api={api} workspace={workspace} running={running} again={false} reload={reload} />
      </div>
    );
  }
  return (
    <div className="loomwright-area" data-testid="loomwright-setup">
      <div className="loomwright-setup-head" data-testid="loomwright-setup-head">
        <p className="loomwright-label" data-testid="loomwright-setup-progress">
          {running ? `${progress} · checking again…` : progress}
        </p>
        {count === null || count.toFix === 0 ? null : <Badge tone="attention">{`${count.toFix} to fix`}</Badge>}
        {count === null || count.notChecked === 0 ? null : <Badge tone="neutral">{`${count.notChecked} not checked`}</Badge>}
        {count !== null && count.toFix === 0 && count.notChecked === 0 ? <Badge tone="ok">Ready</Badge> : null}
        <CheckSetup api={api} workspace={workspace} running={running} again reload={reload} />
      </div>
      {terms.length > 0 && checks.length === 0 ? <NoMatch query={query} /> : null}
      <ol className="loomwright-checks" aria-label="Readiness checks">
        {checks.map((check) => {
          // An `unknown` check offers its fix only when Studio can do it (detecting the repo's policy reads it).
          const fixable = (check.state === "missing" || check.state === "partial" || (check.state === "unknown" && check.fix?.kind === "studio")) && check.fix !== null;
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
                {fixable && (check.fix?.kind === "action" || check.fix?.kind === "studio") ? <span className="loomwright-item-evidence">{safe(check.fix.step)}</span> : null}
              </span>
              {fixable && check.fix?.kind === "action" ? (
                <a className="loomwright-link" href={actionLink(workspace, check.fix.action, linkArgs(check.fix.args))} data-testid="loomwright-fix-link">
                  {`Open ${safe(check.fix.action)}`}
                </a>
              ) : fixable && check.fix?.kind === "studio" ? (
                <StudioFix api={api} workspace={workspace} place={check.fix.place} reload={reload} />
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
