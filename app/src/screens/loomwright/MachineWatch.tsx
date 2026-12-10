// D70: the project's "Watch this machine" switch, on the Run settings tab beside the Manager's other settings. Off by
// default. Turning it on grants nothing by itself (owner's ruling 4, D22): the panel first shows the Manager's charter
// change (the one added tool), and on the owner's go the kernel asks Wright to draft exactly that change, which the owner
// approves in Approvals; only then does the kernel wake the Manager, once per crossing of the owner's hold rule. Turning
// it off stops the wakes and removes the tool the same visible way. Limits are tokens and sessions, never dollars (D24).
// Every kernel string renders as React text only.
import { useState } from "react";
import type { MachineWatchResponse } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { safe } from "../settings/model";
import { readMachineWatch, replyProblem, setMachineWatch, usePolledRead } from "./cockpit-api";
import { timeText } from "./model";
import { Note } from "./parts";
import type { TabProps } from "./ProjectTabs";

/** The tool as the owner reads it: its short name. */
export const toolName = (tool: string): string => tool.replace(/^mcp__kernel__/, "");

/** The switch's help: what it does, what it never does, and what each wake costs. */
export const WATCH_HELP =
  "Off unless you switch it on. While on, Studio wakes this project's Manager once each time the machine crosses your hold rule, and not again until the machine is back below it; with no rule set, it never wakes. The Manager can only propose: hold or release a run, stop a lane, kill a named process, or clean up a janitor row. Each proposal is a card only you decide. Automatic holds and releases come only from your rule, through Loomwright. Each wake costs a Manager session: it counts against the Manager's tokens per day and sessions at once, and on an API key that is real spend.";

/** The state line, in words, and the approval link when a charter change waits for the owner. */
export function watchLine(v: MachineWatchResponse): { readonly text: string; readonly link?: { readonly href: string; readonly label: string } } {
  const tool = toolName(v.tool);
  const manager = v.manager === null ? "the Manager" : safe(v.manager);
  const approval = v.pending_approval === null ? undefined : { href: `#/approvals/${v.pending_approval}`, label: `Review the charter change in Approvals (#${v.pending_approval})` };
  switch (v.state) {
    case "no_manager":
      return { text: "This project has no Manager, so nothing can watch the machine. Choose a Manager first." };
    case "watching":
      return { text: `On: ${manager} may propose with ${tool}, and is woken once per crossing of your hold rule.` };
    case "awaiting_approval":
      return approval === undefined
        ? { text: `On, but not watching yet: ${manager}'s charter doesn't grant ${tool}. Wright has been asked to draft that change; it appears in Approvals for you to approve.` }
        : { text: `On, but not watching yet: ${manager}'s charter change (adding ${tool}) waits for your approval.`, link: approval };
    case "off":
      if (v.removal_pending) {
        return approval === undefined
          ? { text: `Off. ${manager} still holds ${tool}; Wright has been asked to draft the change that removes it, for you to approve. It is not woken for the machine meanwhile.` }
          : { text: `Off. The change that removes ${tool} from ${manager}'s charter waits for your approval; it is not woken for the machine meanwhile.`, link: approval };
      }
      return { text: "Off: the Manager is never woken for the machine." };
  }
}

/** The owner's rule line. */
export function ruleLine(v: MachineWatchResponse): string {
  if (v.rule === null) return "No hold rule is set for this machine, so the Manager is never woken. The rule is yours to set, per machine; Studio sets none.";
  const crossing = v.crossing === null ? "" : v.crossing.latched ? ` The machine crossed it at ${timeText(v.crossing.at)} and is not back below it yet.` : ` Last crossed at ${timeText(v.crossing.at)}; back below it since.`;
  return `Your hold rule: ${safe(v.rule)}.${crossing}`;
}

export function MachineWatch({ api, workspace, pollMs }: Pick<TabProps, "api" | "workspace" | "pollMs">) {
  const { read, reload } = usePolledRead(`settings-machine-watch:${workspace}`, () => readMachineWatch(api, workspace), () => false, pollMs);
  const view = read.lastOk;
  const [confirming, setConfirming] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (view === undefined) {
    const latest = read.latest;
    return <Note testId="loomwright-watch-state">{latest === undefined || latest.kind === "ok" ? "Reading the machine watch…" : `The machine watch can't be read: ${replyProblem("GET /loomwright/workspaces/:id/manager/watch", latest)}.`}</Note>;
  }
  const tool = toolName(view.tool);
  const manager = view.manager === null ? "the Manager" : safe(view.manager);
  const line = watchLine(view);
  const save = async (enabled: boolean): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const reply = await setMachineWatch(api, workspace, enabled);
    setBusy(false);
    setConfirming(null);
    if (reply.kind === "refused") setProblem(safe(reply.message ?? reply.error));
    else if (reply.kind !== "ok") setProblem(replyProblem("PUT /loomwright/workspaces/:id/manager/watch", reply));
    reload();
  };
  return (
    <div data-testid="loomwright-watch" data-state={view.state}>
      <fieldset className="loomwright-kinds" disabled={busy || view.state === "no_manager"}>
        <legend className="loomwright-label">Watch this machine</legend>
        <label className="loomwright-kind">
          <input type="checkbox" checked={view.enabled} onChange={() => setConfirming(!view.enabled)} data-testid="loomwright-watch-toggle" />
          <span>Let the Manager watch this machine and propose what to do when it is overloaded</span>
        </label>
        <p className="loomwright-quiet" data-testid="loomwright-watch-help">
          {WATCH_HELP}
        </p>
      </fieldset>
      {confirming === null ? null : (
        <div className="loomwright-note" role="group" aria-label="Charter change" data-testid="loomwright-watch-confirm">
          <p data-testid="loomwright-watch-change">
            {confirming
              ? `Turning this on changes ${manager}'s charter: it adds the tool ${tool} (the job "Watch this machine") and nothing else. Studio asks Wright to draft that change, and it is granted only when you approve it in Approvals. Until then the Manager is not woken for the machine.`
              : `Turning this off stops the wakes now. If no other project's watch uses ${manager}, Studio asks Wright to draft the change that removes ${tool} from its charter, which you approve in Approvals.`}
          </p>
          <Button size="row" variant="primary" loading={busy} onClick={() => void save(confirming)} data-testid="loomwright-watch-confirm-go">
            {confirming ? "Turn on and ask for the charter change" : "Turn off"}
          </Button>
          <Button size="row" variant="ghost" disabled={busy} onClick={() => setConfirming(null)} data-testid="loomwright-watch-confirm-cancel">
            Cancel
          </Button>
        </div>
      )}
      <p data-testid="loomwright-watch-line">
        {line.text}
        {line.link === undefined ? null : (
          <>
            {" "}
            <a href={line.link.href} data-testid="loomwright-watch-link">
              {line.link.label}
            </a>
          </>
        )}
      </p>
      <p className="loomwright-quiet" data-testid="loomwright-watch-rule">
        {ruleLine(view)}
      </p>
      {problem === null ? null : (
        <p className="loomwright-problem" role="alert" data-testid="loomwright-watch-problem">
          {problem}
        </p>
      )}
    </div>
  );
}
