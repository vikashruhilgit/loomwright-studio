// The cards a requirement conversation's sessions wait on, and what happens once one is answered.
//
// The cards come from the live store's shared `approvals`, the same read Chat and the Approvals screen use. A private
// poll here was told nothing when a card was answered: the card stood for up to 15 s, and a second press on it was
// refused although the first had worked. A card answered here leaves at once (`answered`); one answered anywhere else
// leaves with the store's next read.
//
// An allowed step runs in a new turn that the kernel starts about a second later, so one read straight after the press
// can be too early: `useReadSoon` reads at once and keeps the page's own read at its busy rate for a short while.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Approval, StudioBridge } from "../../api/contract";
import { liveStoreFor, useResource } from "../../store/react";

/** How long after a card left the conversation is read at the busy rate. */
export const AFTER_ANSWER_MS = 10_000;

/** The approvals this conversation's sessions are waiting on, oldest first. */
export function threadApprovals(approvals: readonly Approval[] | undefined, sessions: readonly number[]): readonly Approval[] {
  const mine = new Set(sessions);
  return (approvals ?? []).filter((a) => a.status === "pending" && a.requesting_session !== null && mine.has(a.requesting_session));
}

export interface ReadSoon {
  /** A card left: from now on `due` holds for `AFTER_ANSWER_MS`. */
  readonly start: () => void;
  readonly due: () => boolean;
}

export function useReadSoon(): ReadSoon {
  const until = useRef(0);
  return useMemo(() => ({ start: () => void (until.current = Date.now() + AFTER_ANSWER_MS), due: () => Date.now() < until.current }), []);
}

export interface WaitingCards {
  readonly cards: readonly Approval[];
  /** The kernel took the answer to card `id`: it leaves now. */
  readonly answered: (id: number) => void;
}

/**
 * The pending cards of `sessions`. `readSeq` is the page's own read (`PolledRead.lastOkSeq`): the cards are read again
 * with each one, so a missed feed event costs no more than that read's own wait. `onLeft` runs when a card has left.
 */
export function useWaitingCards(api: StudioBridge, sessions: readonly number[], readSeq: number | undefined, onLeft: () => void): WaitingCards {
  const approvals = useResource("approvals", api);
  const [gone, setGone] = useState<ReadonlySet<number>>(new Set());
  const answered = useCallback((id: number) => setGone((was) => new Set(was).add(id)), []);
  const cards = threadApprovals(approvals?.data?.approvals, sessions).filter((a) => !gone.has(a.id));
  useEffect(() => {
    if (readSeq !== undefined) liveStoreFor(api).refetch("approvals");
  }, [api, readSeq]);
  const ids = cards.map((a) => a.id).join(" ");
  const before = useRef("");
  const left = useRef(onLeft);
  left.current = onLeft;
  useEffect(() => {
    const now = new Set(ids.split(" "));
    const some = before.current !== "" && before.current.split(" ").some((id) => !now.has(id));
    before.current = ids;
    if (some) left.current();
  }, [ids]);
  return { cards, answered };
}
