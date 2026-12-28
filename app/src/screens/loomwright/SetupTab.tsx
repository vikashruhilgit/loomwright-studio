// The Setup checks section of a project's Settings (D202; lc-3, AC2 and AC7): the workspace's readiness checks in plain
// words (`setupWords`), what can be fixed first, then what is ready in one fold, then what nobody ran. A `missing` or
// `partial` check whose fix is an action links to that action's card (`actionLink`, the fix's args carried as one
// `args` field); a `studio` fix is a button to the place in Studio that does it (Integrations for the repo's policy;
// the cockpit's own report refresh); a `manual` fix shows its step, whose words say why Studio can't take it. A check's
// own id and evidence stay under it as a small detail. They carry script text: untrusted, shown as text.
import { useState } from "react";
import { Button } from "../../components/Button/Button";
import { safe } from "../settings/model";
import { checkReadiness, refreshWorkspace } from "./cockpit-api";
import { Loading, SkeletonLines } from "../../components/Loader/Loader";
import type { LoomwrightReadinessCheck } from "../../api/contract";
import { CheckMark, Fold, NoMatch, Note } from "./parts";
import { checkStateWords, linkArgs, matchesSearch, readinessChecks, searchTerms, setupCount, timeText } from "./model";
import { canFix, setupFailure, setupLine, setupWords } from "./upkeep-model";
import type { TabProps } from "./ProjectTabs";
import { actionLink } from "./route";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";

function CheckSetup({ api, workspace, running, again, reload }: Pick<TabProps, "api" | "workspace" | "reload"> & { readonly running: boolean; readonly again: boolean }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | undefined>(undefined);
  const check = async (): Promise<void> => {
    if (busy || running) return;
    setBusy(true);
    const reply = await checkReadiness(api, workspace);
    setBusy(false);
    if (reply.kind !== "ok") {
      setProblem(replyFailed(reply, { action: "Check the setup", request: "POST /loomwright/workspaces/:id/readiness", undone: "nothing was checked", check: "Look at when it was last checked before you press it again." }));
      return;
    }
    setProblem(undefined);
    reload();
  };
  return (
    <div className="loomwright-setup-check">
      <Button size="row" variant="secondary" loading={busy || running} disabled={busy || running} onClick={() => void check()} data-testid="loomwright-check-setup">
        {again ? "Check again" : "Check now"}
      </Button>
      <FailureText failure={problem} className="loomwright-problem" testId="loomwright-check-setup-problem" />
    </div>
  );
}

/** Integrations, where a repo's policy is detected. */
export const INTEGRATIONS_HASH = "#/integrations";

/** A `studio` fix: a button that does the step, here or in the Studio place that has it. */
function StudioFix({ api, workspace, place, reload }: Pick<TabProps, "api" | "workspace" | "reload"> & { readonly place: "repo_policy" | "refresh_reports" }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | undefined>(undefined);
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
    setProblem(reply.kind === "ok" ? undefined : replyFailed(reply, { action: "Read the setup again", request: "POST /loomwright/workspaces/:id/refresh", undone: "nothing was read", check: "Look at when it was last read before you press it again." }));
    reload();
  };
  return (
    <span>
      <Button size="row" variant="secondary" loading={busy} onClick={() => void refresh()} data-testid="loomwright-fix-studio" data-place={place}>
        Refresh reports
      </Button>
      <FailureText failure={problem} className="loomwright-problem" />
    </span>
  );
}

function Fix({ api, workspace, check, title, button, reload }: Pick<TabProps, "api" | "workspace" | "reload"> & { readonly check: LoomwrightReadinessCheck; readonly title: string; readonly button: string }) {
  const { fix } = check;
  if (fix === null || !canFix(check)) return null;
  if (fix.kind === "studio") return <StudioFix api={api} workspace={workspace} place={fix.place} reload={reload} />;
  if (fix.kind === "manual") return null;
  return (
    <a className="loomwright-link" href={actionLink(workspace, fix.action, linkArgs(fix.args))} aria-label={`${button}: ${title}`} data-testid="loomwright-fix-link">
      {button}
    </a>
  );
}

function CheckRow({ api, workspace, check, reload }: Pick<TabProps, "api" | "workspace" | "reload"> & { readonly check: LoomwrightReadinessCheck }) {
  const { title, means, fix } = setupWords(check);
  // An `unknown` check offers its fix only when Studio can do it (detecting the repo's policy reads it).
  const step = canFix(check) && check.fix !== null ? check.fix : null;
  return (
    <li className="loomwright-upkeep-row" data-testid="loomwright-check" data-check={check.id} data-state={check.state}>
      <CheckMark state={check.state} />
      <div className="loomwright-upkeep-copy">
        <span className="loomwright-upkeep-title">{title}</span>
        {means === null ? null : <span>{means}</span>}
        {step === null ? null : <span data-testid={step.kind === "manual" ? "loomwright-fix-step" : undefined}>{safe(step.step)}</span>}
        <span className="loomwright-upkeep-detail">{`${safe(check.id)}: ${safe(check.evidence)}`}</span>
      </div>
      <span className="loomwright-upkeep-act">
        <Fix api={api} workspace={workspace} check={check} title={title} button={fix} reload={reload} />
      </span>
    </li>
  );
}

export function SetupTab({ api, workspace, data, reload, query = "" }: TabProps) {
  const { running } = data.readiness;
  const count = setupCount(data.readiness);
  const failure = setupFailure(data.readiness);
  if (count === null || failure !== null) {
    return (
      <div className="loomwright-area" data-testid="loomwright-setup">
        {failure !== null ? (
          <Note testId="loomwright-setup-failed">{`The check failed, so nothing here is known to be ready. (${safe(failure)})`}</Note>
        ) : running ? (
          <Loading text="Checking the setup…" testId="loomwright-setup-none">
            <SkeletonLines count={4} />
          </Loading>
        ) : (
          <Note testId="loomwright-setup-none">Not checked since Studio started, so what is ready isn't known.</Note>
        )}
        <CheckSetup api={api} workspace={workspace} running={running} again={failure !== null} reload={reload} />
      </div>
    );
  }
  // lc-8: a search keeps the readiness checks that match it, by the words on the row or the check's own.
  const terms = searchTerms(query);
  const checks = readinessChecks(data.readiness).filter((c) => {
    const { title, means } = setupWords(c);
    return matchesSearch(terms, c.id, c.state, checkStateWords(c.state), title, means, c.evidence, c.fix?.step);
  });
  const toFix = checks.filter(canFix);
  const ready = checks.filter((c) => c.state === "ok");
  const unchecked = checks.filter((c) => c.state === "unknown" && !canFix(c));
  const row = (c: LoomwrightReadinessCheck) => <CheckRow key={c.id} api={api} workspace={workspace} check={c} reload={reload} />;
  return (
    <div className="loomwright-area" data-testid="loomwright-setup">
      <div className="loomwright-setup-head" data-testid="loomwright-setup-head">
        <div>
          <p className="loomwright-upkeep-line" data-testid="loomwright-setup-progress">
            {setupLine(count)}
          </p>
          <p className="loomwright-upkeep-detail">{running ? "Checking again…" : data.readiness.result?.finished_at === undefined ? null : `Checked at ${timeText(data.readiness.result.finished_at)}.`}</p>
        </div>
        <CheckSetup api={api} workspace={workspace} running={running} again reload={reload} />
      </div>
      {terms.length > 0 && checks.length === 0 ? <NoMatch query={query} /> : null}
      {toFix.length === 0 ? null : (
        <section className="loomwright-group">
          <h3 className="loomwright-label">To fix</h3>
          <ul className="loomwright-upkeep" aria-label="To fix">
            {toFix.map(row)}
          </ul>
        </section>
      )}
      {ready.length === 0 ? null : (
        <div className="loomwright-upkeep">
          <Fold title="Ready" side={String(ready.length)} open={count.toFix === 0 || terms.length > 0} testId="loomwright-setup-ready">
            <ul className="loomwright-upkeep-rows">{ready.map(row)}</ul>
          </Fold>
        </div>
      )}
      {unchecked.length === 0 ? null : (
        <section className="loomwright-group" data-testid="loomwright-setup-unchecked">
          <h3 className="loomwright-label">Not checked</h3>
          <ul className="loomwright-upkeep" aria-label="Not checked">
            {unchecked.map(row)}
          </ul>
        </section>
      )}
    </div>
  );
}
