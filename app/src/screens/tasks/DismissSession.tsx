// D128: the owner's Dismiss on an `interrupted` session card (the Parked column).
//
// An interrupted session's process is gone (the kernel's reaper proved its group gone or not the session's), so nothing
// of it runs; it only stays resumable, and parked, until something settles it. When its Loomwright run is over the
// kernel settles it itself (`kernel/src/automate/finished-run-sessions.ts`); every other one the owner can dismiss here.
// Dismiss asks first, then sends `POST /sessions/:id/abandon`, which the kernel takes for an interrupted row as a
// Dismiss (`abandoned`, reason `dismissed_by_owner`, with its `session_status` event). It never stops, kills or signals
// anything. A refusal is shown in words; the board is read again whenever the kernel answered.
import { useState } from "react";
import type { AbandonResponse, ApiResult, StudioBridge } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { FailureLine } from "../../components/Failure/Failure";
import type { Failure } from "../../components/Failure/failure-model";
import { failed } from "../../components/Failure/failure-log";
import { printable } from "../approvals/printable";

const NO_ANSWER = { ok: false, status: 0, connection: { state: "unreachable", reason: "connection_failed" } } as const;

/** `POST /sessions/:id/abandon` for `id`: a thrown bridge call reads as no answer (status 0). */
export async function dismissSession(api: StudioBridge, id: number): Promise<ApiResult<AbandonResponse>> {
  try {
    return await api.request<AbandonResponse>({ method: "POST", path: "/sessions/:id/abandon", params: { id } });
  } catch {
    return NO_ANSWER;
  }
}

/** The kernel's refusal codes (`409 {error}`, `SessionError` codes), in words. */
const REFUSALS: Readonly<Record<string, string>> = {
  not_abandonable: "it is no longer interrupted (it may have been resumed). The board shows where it stands now.",
  not_found: "the kernel has no such session.",
};

/** A refused or unanswered Dismiss, as the owner is told it. */
export function dismissFailure(result: ApiResult<unknown>): Failure {
  return failed(result, {
    action: "Dismiss a session",
    request: "POST /sessions/:id/abandon",
    undone: "nothing was dismissed",
    check: "Look at the board before you try again.",
    refused: (code) => `Not dismissed: ${Object.hasOwn(REFUSALS, code) ? REFUSALS[code] : "the kernel refused it."}`,
  });
}

export interface DismissSessionProps {
  readonly id: number;
  readonly offline: boolean;
  readonly onDismiss: (id: number) => Promise<ApiResult<unknown>>;
}

/** The Dismiss row under an interrupted session card: Dismiss, then the question, then Dismiss session / Keep it. */
export function DismissSession({ id, offline, onDismiss }: DismissSessionProps) {
  const [asking, setAsking] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<Failure | undefined>();
  const dismiss = async (): Promise<void> => {
    if (offline || sending) return;
    setSending(true);
    setError(undefined);
    const result = await onDismiss(id);
    setSending(false);
    if (result.ok) {
      setAsking(false);
      return;
    }
    setError(dismissFailure(result));
  };
  return (
    <div className="tasks-card-dismiss" data-testid={`session-dismiss-${id}`}>
      {asking ? (
        <>
          <span className="tasks-card-dismiss-note" data-testid="session-dismiss-confirm">
            {`Dismiss session #${id}? Its process has already ended. Studio marks it abandoned, so it can no longer be resumed, and moves it out of Parked. Nothing running is touched.`}
          </span>
          <Button variant="danger" size="row" disabled={offline} loading={sending} data-testid="session-dismiss-confirm-yes" onClick={() => void dismiss()}>
            Dismiss session
          </Button>
          <Button variant="ghost" size="row" disabled={sending} data-testid="session-dismiss-cancel" onClick={() => setAsking(false)}>
            Keep it
          </Button>
        </>
      ) : (
        <Button
          variant="ghost"
          size="row"
          disabled={offline}
          data-testid="session-dismiss"
          onClick={() => {
            setError(undefined);
            setAsking(true);
          }}
        >
          Dismiss
        </Button>
      )}
      {error === undefined ? null : (
        <FailureLine report={error.report}>
          <span className="tasks-card-dismiss-note" role="status" data-tone="danger" data-testid="session-dismiss-error">
            {error.text}
          </span>
        </FailureLine>
      )}
    </div>
  );
}
