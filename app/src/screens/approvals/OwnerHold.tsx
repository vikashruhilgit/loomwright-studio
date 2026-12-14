// D90: the owner's hold on a pending question card ("Leave for me").
//
// The owner may keep a question for themselves: while it is held, neither the project Manager (auto mode or the allowed
// kinds) nor a run session answers it; only the owner does. Seen live 2026-12-13: the owner left L10's card #164 on
// purpose, and auto mode answered it through the stopped coordinator. The kernel keeps the hold
// (`POST /approvals/:id/hold`, `/release`, each an event); this control sets and lifts it and says what it does. It
// decides nothing: the card's own Answer and Decline stay as they are, and answering a held card is the owner's answer.
import { useEffect, useState } from "react";
import type { Approval, ApprovalDecisionResponse, StudioBridge } from "../../api/contract";
import { Badge } from "../../components/Badge/Badge";
import { Button } from "../../components/Button/Button";
import { timeText } from "../../components/format";

/** What the control says while the card is held. */
export const HELD_TEXT = "Left for you. The Manager won't answer it, even in auto mode, and no run session can answer it for you.";
/** What the control says while it is not held. */
export const NOT_HELD_TEXT = "Leave for me keeps this question for you: auto mode and the Manager skip it until you answer or let them.";

interface OwnerHoldProps {
  readonly api: StudioBridge;
  readonly approval: Approval;
  /** Any decision in flight on this card: the hold waits for it. */
  readonly disabled: boolean;
  /** Told the kernel's answer (the approval with or without its hold), so the list can refetch. */
  readonly onChanged: (approval: Approval) => void;
}

function clock(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? "" : timeText(at, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

/** The hold control on a pending question card. */
export function OwnerHold({ api, approval, disabled, onChanged }: OwnerHoldProps) {
  // The kernel's last answer for this card wins until the listing catches up with it.
  const [held, setHeld] = useState<{ readonly held_at: string } | undefined>(approval.owner_hold);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  useEffect(() => {
    setHeld(approval.owner_hold);
    setError(undefined);
  }, [approval.id, approval.owner_hold?.held_at]);

  const toggle = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await api.request<ApprovalDecisionResponse>({ method: "POST", path: held === undefined ? "/approvals/:id/hold" : "/approvals/:id/release", params: { id: approval.id } });
      if (result.ok) {
        setHeld(result.body.approval.owner_hold);
        onChanged(result.body.approval);
      } else {
        setError("body" in result && typeof result.body.message === "string" ? result.body.message : "Studio couldn't change the hold. Nothing changed.");
      }
    } catch {
      setError("Studio couldn't reach the kernel. Nothing changed.");
    } finally {
      setBusy(false);
    }
  };

  const at = held === undefined ? "" : clock(held.held_at);
  return (
    <div className="approvals-hold" data-testid="owner-hold" data-held={held === undefined ? "false" : "true"}>
      {held === undefined ? (
        <p className="approvals-reason">{NOT_HELD_TEXT}</p>
      ) : (
        <p className="approvals-reason">
          <Badge tone="attention">Held for you</Badge> {HELD_TEXT}
          {at === "" ? "" : ` Held at ${at}.`}
        </p>
      )}
      <Button variant="secondary" loading={busy} disabled={disabled || busy} onClick={() => void toggle()} data-testid="owner-hold-toggle">
        {held === undefined ? "Leave for me" : "Let auto mode answer"}
      </Button>
      {error === undefined ? null : (
        <p className="approvals-notice" data-tone="danger" role="status">
          {error}
        </p>
      )}
    </div>
  );
}
