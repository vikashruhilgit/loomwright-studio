// A message row's state in the thread's own words: "<name> is working on it", "Failed: <detail>", "Paused: …".
// One source for the thread's row (Thread.tsx's MessageView) and the charter card's line about a sent Reply
// (CharterAsk's ReplyState), so the two never drift. The kernel's detail is a React text child only.
import type { ReactNode } from "react";
import type { ThreadItem } from "../../api/contract";
import { parseRetryAt, when } from "./model";

type MessageItem = Extract<ThreadItem, { readonly type: "message" }>;

/** The failures whose own words say it all: shown without the kernel's code in front (D266). */
const PLAIN_FAILURE = /^(?:session_completed_without_reply|session_cut_short): (?=\S)/;

/** Ended by a Stop before its reply (the kernel's `session_stopped: …`): the owner's own doing, so not worded as a failure. */
export function isStopped(item: Pick<MessageItem, "status" | "detail">): boolean {
  return item.status === "failed" && item.detail?.startsWith("session_stopped: ") === true;
}

/** Studio stopped before the answer was there (the kernel's `studio_stopped: …`, D322). */
export function isCutOff(item: Pick<MessageItem, "status" | "detail">): boolean {
  return item.status === "failed" && item.detail?.startsWith("studio_stopped: ") === true;
}

/** The words for `item`'s state while it has no reply (`name` is the agent working on it); `null` when replied or unknown. */
export function RowStateText({ item, name }: { readonly item: Pick<MessageItem, "status" | "detail">; readonly name: string }): ReactNode {
  if (item.status === "queued" || item.status === "running") return <>{name} is working on it</>;
  if (isStopped(item)) return <>Stopped before it finished.</>;
  if (isCutOff(item)) {
    const session = /#(\d+)$/.exec(item.detail ?? "")?.[1];
    return (
      <>
        Cut off: Studio stopped before {name} had answered.{session === undefined ? null : ` What it wrote is in session #${session}.`}
      </>
    );
  }
  if (item.status === "failed") {
    return (
      <>
        Failed: <span className="chat-detail">{item.detail?.replace(PLAIN_FAILURE, "") ?? "the kernel gave no reason"}</span>
      </>
    );
  }
  if (item.status === "parked") {
    const retry = parseRetryAt(item.detail);
    // D259: another session has the project; the kernel says which.
    const waits = /^project_busy: (.+); (?:retry at \S+|retry time unknown)$/s.exec(item.detail ?? "")?.[1];
    if (waits !== undefined) return <>{waits}</>;
    return retry === null ? (
      "Paused: retry time unknown"
    ) : (
      <>
        Paused: retries at <time dateTime={retry}>{when(retry)}</time>
      </>
    );
  }
  return null;
}
