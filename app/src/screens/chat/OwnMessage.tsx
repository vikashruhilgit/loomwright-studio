// What the owner can still do with a message of their own (D322): take it back until its answer begins, and send one
// that Studio's stop cut off again. Neither ever happens by itself.
import { useState } from "react";
import type { AskResponse, MessageTakeBackResponse, StudioBridge, ThreadItem } from "../../api/contract";
import { Button } from "../../components/Button/Button";
import { useKernelReach } from "../../shell/last-known";
import { liveStoreFor } from "../../store/react";
import { threadResource } from "../../store/resources";
import { type CardRefusal, Refusal, useCardAction } from "./cardActions";
import { askBodyOf } from "./continuity";
import { sentAlong, write } from "./model";
import { isCutOff } from "./RowState";

type MessageItem = Extract<ThreadItem, { readonly type: "message" }>;

/** The kernel's `detail` of a message its owner took back (`TAKEN_BACK` in `kernel/src/brain/messages.ts`). Chat leaves it out. */
export const isTakenBack = (item: ThreadItem): boolean => item.type === "message" && item.status === "failed" && item.detail?.startsWith("taken_back: ") === true;

/** The owner's own typed or spoken words, not a page they sent and not words a button of a thread wrote. */
const isOwn = (item: MessageItem): boolean => item.source === "ask" && item.from_agent === null && item.written_by_studio !== true && sentAlong(item) === undefined;

export const BEGUN = "Its answer has begun, so it can't be taken back. Stop, in the message box, ends it.";

export interface OwnMessageProps {
  readonly api: StudioBridge;
  readonly item: MessageItem;
  /** The owner sent the same words again since. */
  readonly sentAgain: boolean;
  readonly onTakenBack: (back: MessageTakeBackResponse) => void;
}

export function OwnMessage({ api, item, sentAgain, onTakenBack }: OwnMessageProps) {
  const { busy, act } = useCardAction();
  const [refusal, setRefusal] = useState<CardRefusal>("");
  const [sent, setSent] = useState(false);
  const { offline } = useKernelReach(api);
  if (!isOwn(item)) return null;
  const waits = (item.status === "queued" || item.status === "parked") && item.session_id === null;
  const again = isCutOff(item) && !sentAgain && !sent;
  // Said until the answer is there, also once the row has left the queue.
  const said = item.status === "replied" ? "" : refusal;
  if (!waits && !again && said === "") return null;
  const touched = [threadResource(item.agent), "messages"] as const;

  const takeBack = (): void =>
    act("back", async () => {
      setRefusal("");
      const out = await write<MessageTakeBackResponse>(api, "/messages/:id/take-back", { id: item.id }, undefined, touched);
      if (out.ok) return onTakenBack(out.body);
      if (out.code === "already_begun") for (const name of touched) liveStoreFor(api).refetch(name);
      setRefusal(out.code === "already_begun" ? BEGUN : out.failure);
    });
  const sendAgain = (): void =>
    act("again", async () => {
      setRefusal("");
      const out = await write<AskResponse>(api, "/ask", undefined, askBodyOf({ text: item.text, agent: item.agent, continues: item.id }), touched);
      if (out.ok) setSent(true);
      else setRefusal(out.failure);
    });

  return (
    <div className="chat-own">
      {waits ? (
        <Button variant="ghost" size="row" onClick={takeBack} loading={busy === "back"} disabled={offline} data-testid="chat-take-back">
          Take back
        </Button>
      ) : null}
      {again ? (
        <Button variant="secondary" size="row" onClick={sendAgain} loading={busy === "again"} disabled={offline} data-testid="chat-send-again">
          Send again
        </Button>
      ) : null}
      <Refusal refusal={said} />
    </div>
  );
}
