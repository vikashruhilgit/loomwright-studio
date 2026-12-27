// D222, part 5: keep awake as the kernel has it, and one change to it. The Power section and the strip's offer use it.
import { useRef, useState } from "react";
import type { KeepAwakeBody, KeepAwakeResponse, KeepAwakeView, PowerResponse, StudioBridge } from "../../api/contract";
import { type PolledRead, replyProblem, send } from "../loomwright/cockpit-api";

export interface KeepAwakeControl {
  /** Undefined: not read, or a kernel without it. */
  readonly keep: KeepAwakeView | undefined;
  readonly busy: boolean;
  readonly problem: string | null;
  readonly change: (body: KeepAwakeBody) => void;
}

export function useKeepAwake(api: StudioBridge, polled: PolledRead<PowerResponse>): KeepAwakeControl {
  const [saved, setSaved] = useState<{ readonly keep: KeepAwakeView; readonly after: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const sending = useRef(false);
  // The answer to a change stands until a read that started after it: the kernel can end a choice by itself.
  const newer = saved === null || (polled.lastOkSeq !== undefined && polled.lastOkSeq > saved.after);
  const change = (body: KeepAwakeBody): void => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setProblem(null);
    void (async () => {
      const reply = await send<KeepAwakeResponse>(api, { method: "PUT", path: "/power/keep-awake", body });
      if (reply.kind === "ok") {
        setSaved({ keep: reply.body.keep_awake, after: polled.readsStarted() });
        polled.reload();
      } else setProblem(`That wasn't saved. ${replyProblem("PUT /power/keep-awake", reply)}`);
      sending.current = false;
      setBusy(false);
    })();
  };
  return { keep: newer ? polled.read.lastOk?.keep_awake : saved.keep, busy, problem, change };
}
