// D222, part 6: `GET /power` for the cup in the bottom bar, which is never unmounted. It has no timer. It reads:
//   - once when the kernel is reached;
//   - when the live feed says keep awake changed;
//   - with the bar's machine reading (`beat`, every 15 s), only while a choice other than Off is saved: the charger, the
//     battery and a run can move what it does with no event of their own. With Off, nothing can, so nothing is read.
import { useCallback, useEffect, useRef, useState } from "react";
import type { PowerResponse, StudioBridge } from "../../api/contract";
import { type PolledRead, send } from "../loomwright/cockpit-api";
import { NOT_READ, type Read, nextRead } from "../schedules/model";
import { onPowerChanged } from "./power-changed";

export type PowerRead = Pick<PolledRead<PowerResponse>, "read" | "reload" | "lastOkSeq" | "readsStarted">;

/** Whether what was read can be different by now with no event to say so, or was never answered. */
function mayMove({ latest }: Read<PowerResponse>): boolean {
  if (latest === undefined) return false;
  if (latest.kind === "ok") return latest.body.keep_awake !== undefined && latest.body.keep_awake.choice !== "off";
  // A kernel without the route answers the same next time.
  return latest.kind !== "refused" || latest.status >= 500;
}

export function useCupPower(api: StudioBridge, live: boolean, beat: unknown): PowerRead {
  const [read, setRead] = useState<Read<PowerResponse>>(NOT_READ);
  const [lastOkSeq, setLastOkSeq] = useState<number | undefined>(undefined);
  const started = useRef(0);
  const reading = useRef(false);
  const on = useRef(false);
  const readsStarted = useCallback(() => started.current, []);

  const reload = useCallback(() => {
    if (!on.current) return;
    started.current += 1;
    const seq = started.current;
    reading.current = true;
    void send<PowerResponse>(api, { method: "GET", path: "/power" }).then((reply) => {
      // Only the newest read counts, and none that a lost kernel left behind.
      if (seq !== started.current) return;
      reading.current = false;
      if (!on.current) return;
      setRead((prev) => nextRead(prev, reply));
      if (reply.kind === "ok") setLastOkSeq(seq);
    });
  }, [api]);

  useEffect(() => {
    if (!live) return undefined;
    on.current = true;
    reload();
    const off = onPowerChanged(reload);
    return () => {
      off();
      on.current = false;
      // What it said before is no claim about the kernel that comes back.
      setRead(NOT_READ);
    };
  }, [live, reload]);

  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    if (!reading.current && mayMove(latest.current)) reload();
  }, [beat, reload]);

  return { read, reload, lastOkSeq, readsStarted };
}
