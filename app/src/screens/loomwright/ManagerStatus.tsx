// lq2: the project's Manager status, one line above the project tabs. lq5 adds a link to the picker in Settings (D202)
// (any crew member, or none) beside the none and assigned states. It reads the kernel's
// `GET /loomwright/workspaces/:id/manager` and says where the Manager stands:
//   none           switching automation on asks Wright to draft one (and, after a denied draft, "Ask Wright again");
//                  "Use <name>" for each crew member the kernel would accept now (existing Managers first);
//   drafting       Wright is drafting one, with a link to the chat;
//   draft_waiting  "Approve <name> in Approvals (#id)", linking the card;
//   draft_approved "Make <name> the Manager" (the owner's slot write; the kernel checks the charter);
//   assigned       the Manager's name.
// Its only writes are the owner's two routes (assign, ask again). It reads again while something is under way, so the
// line follows Wright's turn and the owner's decision without a refresh. Names come from the kernel as data (a crew
// member's display name or id), shown as plain text.
import { useState } from "react";
import type { ProjectManagerStatus, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { assignManager, offerManager, readManager, usePolledRead } from "./cockpit-api";
import { workspaceLink } from "./route";
import { FailureText } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { replyFailed } from "../schedules/model";
import { Unreadable } from "./reads";

/** One status in words, with at most one link and one owner action. Pure. */
export interface ManagerLine {
  readonly text: string;
  readonly link?: { readonly href: string; readonly label: string };
  readonly action?: "offer" | "assign";
}

/** The words for `status`; `undefined` (a kernel that sends no status) reads as the slot alone. */
export function managerLine(status: ProjectManagerStatus | undefined, manager: string | null): ManagerLine {
  if (status === undefined) return { text: manager === null ? "Manager: none." : `Manager: ${manager}.` };
  switch (status.state) {
    case "assigned":
      return { text: `Manager: ${status.manager}. Its page runs start as its own sessions.` };
    case "drafting":
      return { text: "Manager: Wright is drafting one for you.", link: { href: "#/chat", label: status.thread_id === null ? "Open the chat" : `Open the chat (thread ${status.thread_id})` } };
    case "draft_waiting": {
      const name = status.name ?? status.agent ?? "the drafted Manager";
      return { text: `Manager: Wright's draft is waiting for you.`, link: { href: `#/approvals/${status.approval_id}`, label: `Approve ${name} in Approvals (#${status.approval_id})` } };
    }
    case "draft_approved":
      return { text: `Manager: ${status.name ?? status.agent} is on the team but not this project's Manager yet.`, action: "assign" };
    case "none":
      if (status.last_offer === null) return { text: "Manager: none. Switching automation on (Automate set to Ask or Auto) asks Wright to draft one." };
      return {
        text: status.last_offer.ended === "denied" ? "Manager: none. You declined Wright's last draft." : "Manager: none. Wright's last turn ended without a draft.",
        action: "offer",
      };
  }
}

export interface ManagerStatusProps {
  readonly api: StudioBridge;
  readonly workspace: number;
  readonly pollMs: number;
}

export function ManagerStatus({ api, workspace, pollMs }: ManagerStatusProps) {
  const { read, reload } = usePolledRead(`manager:${workspace}`, () => readManager(api, workspace), (body) => body.status === undefined || body.status.state !== "assigned", pollMs);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Failure | null>(null);
  const body = read.lastOk;
  if (body === undefined) {
    const latest = read.latest;
    if (latest === undefined || latest.kind === "ok") return null;
    return (
      <Unreadable latest={latest} route="GET /loomwright/workspaces/:id/manager">
        {(why) => (
          <p className="loomwright-manager" data-testid="loomwright-manager">
            {`The Manager can't be read: ${why}.`}
          </p>
        )}
      </Unreadable>
    );
  }
  const line = managerLine(body.status, body.manager);
  const candidates = body.status?.state === "none" ? (body.status.candidates ?? []) : [];
  const finish = (reply: Awaited<ReturnType<typeof offerManager>>): void => {
    setBusy(false);
    if (reply.kind !== "ok") setProblem(replyFailed(reply, { action: "Set the project's Manager", request: "PUT /loomwright/workspaces/:id/manager", undone: "nothing was changed", check: "Look at the setting before you change it again." }));
    reload();
  };
  const act = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    const status = body.status;
    finish(line.action === "assign" && status?.state === "draft_approved" ? await assignManager(api, workspace, status.agent) : await offerManager(api, workspace));
  };
  // "Use <name>": the owner's slot write for a crew member that needs no new charter; the kernel re-checks it.
  const use = async (agent: string): Promise<void> => {
    setBusy(true);
    setProblem(null);
    finish(await assignManager(api, workspace, agent));
  };
  return (
    <div className="loomwright-manager" data-testid="loomwright-manager" data-state={body.status?.state ?? "unknown"}>
      <span>{line.text}</span>
      {line.link !== undefined ? (
        <a href={line.link.href} data-testid="loomwright-manager-link">
          {line.link.label}
        </a>
      ) : null}
      {body.status === undefined || body.status.state === "assigned" || body.status.state === "none" ? (
        <a href={workspaceLink(workspace, "manager")} data-testid="loomwright-manager-settings">
          {body.manager === null ? "Pick one in Settings" : "Change it in Settings"}
        </a>
      ) : null}
      {line.action !== undefined ? (
        <Button size="row" variant="secondary" loading={busy} onClick={() => void act()} data-testid="loomwright-manager-action">
          {line.action === "assign" && body.status?.state === "draft_approved" ? `Make ${body.status.name ?? body.status.agent} the Manager` : "Ask Wright again"}
        </Button>
      ) : null}
      {candidates.map((c) => (
        <Button key={c.agent} size="row" variant="secondary" disabled={busy} onClick={() => void use(c.agent)} data-testid="loomwright-manager-use" data-agent={c.agent}>
          {c.manages > 0 ? `Use ${c.name} (manages ${c.manages})` : `Use ${c.name}`}
        </Button>
      ))}
      <FailureText failure={problem} testId="loomwright-manager-problem" />
    </div>
  );
}
