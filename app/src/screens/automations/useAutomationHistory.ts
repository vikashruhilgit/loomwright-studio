// `GET /automations/history`, page by page. The kernel looks at a limited number of fires per request, so a filtered
// page can come back short: this goes on by itself until it has a page or there are no older ones.
//
// What was read stays on screen until newer answers land, and is held per window, so going into a row and back, or a
// kernel that stopped, shows what was there. A failed read never drops it.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiResult, AutomationHistoryResponse, AutomationHistoryRow, AutomationHistoryState, StudioBridge } from "../../api/contract";
import { type FailedReply, isDown, untold } from "../../components/Failure/ReadFailure";
import { type Reply, replyOf } from "../schedules/model";

export const HISTORY_PAGE = 50;

export interface HistoryQuestion {
  readonly trigger?: number;
  readonly state?: AutomationHistoryState;
  readonly q: string;
}

export interface Pages {
  /** The newest fire looked at so far. */
  readonly newest: number;
  readonly rows: readonly AutomationHistoryRow[];
  readonly cursor: string | null;
}

interface Held {
  readonly key: string;
  readonly pages: Pages | undefined;
  readonly latest: Reply<AutomationHistoryResponse> | undefined;
  /** Reading the first page, or an older one. */
  readonly reading: "first" | "older" | undefined;
  readonly olderError: FailedReply | undefined;
}

export interface HistoryView {
  readonly rows: readonly AutomationHistoryRow[] | undefined;
  readonly more: boolean;
  readonly reading: "first" | "older" | undefined;
  readonly down: boolean;
  readonly failure: FailedReply | undefined;
  readonly olderError: FailedReply | undefined;
  readonly refetch: () => void;
  readonly loadOlder: () => void;
}

const kept = new WeakMap<StudioBridge, Map<string, Pages>>();
const KEPT = 8;
function keep(api: StudioBridge, key: string, pages: Pages): void {
  const all = kept.get(api) ?? new Map<string, Pages>();
  kept.set(api, all);
  all.delete(key);
  all.set(key, pages);
  for (const old of [...all.keys()].slice(0, Math.max(0, all.size - KEPT))) all.delete(old);
}

export async function ask<R>(send: () => Promise<ApiResult<R>>): Promise<Reply<R>> {
  try {
    return replyOf(await send());
  } catch {
    return replyOf<R>(undefined);
  }
}

/** A page that answers for every fire from `next_before` up takes the place of what was held of them. */
export function withNewest(held: Pages | undefined, fresh: AutomationHistoryResponse): Pages {
  const from = fresh.next_before === null ? 0 : Number(fresh.next_before);
  const newest = fresh.newest ?? 0;
  // Unless the two meet, there may be fires between them that nobody has read.
  const meets = held !== undefined && from > 0 && from <= held.newest && (held.cursor === null || Number(held.cursor) <= from);
  return meets ? { rows: [...fresh.rows, ...held.rows.filter((r) => r.id < from)], newest, cursor: held.cursor } : { rows: fresh.rows, newest, cursor: fresh.next_before };
}

export function useAutomationHistory(api: StudioBridge, question: HistoryQuestion): HistoryView {
  const { trigger, state, q } = question;
  const key = JSON.stringify([trigger ?? null, state ?? null, q]);
  const start = (): Held => ({ key, pages: kept.get(api)?.get(key), latest: undefined, reading: "first", olderError: undefined });
  const [stored, setHeld] = useState<Held>(start);
  const held = stored.key === key ? stored : start();
  const now = useRef(held);
  now.current = held;
  const turn = useRef(0);

  const read = useCallback(
    (kind: "first" | "older"): void => {
      turn.current += 1;
      const mine = turn.current;
      const change = (next: Partial<Held>): void => {
        now.current = { ...now.current, ...next };
        if (now.current.pages !== undefined) keep(api, key, now.current.pages);
        setHeld(now.current);
      };
      const first = now.current.pages?.rows.length ?? 0;
      const had = now.current.pages !== undefined;
      change({ reading: kind, olderError: undefined });
      void (async () => {
        let before = kind === "older" ? (now.current.pages?.cursor ?? undefined) : undefined;
        for (;;) {
          const reply = await ask(() =>
            api.request<AutomationHistoryResponse>({
              method: "GET",
              path: "/automations/history",
              query: { limit: String(HISTORY_PAGE), ...(before === undefined ? {} : { before }), ...(trigger === undefined ? {} : { trigger: String(trigger) }), ...(state === undefined ? {} : { state }), ...(q === "" ? {} : { q }) },
            }),
          );
          if (turn.current !== mine) return;
          if (reply.kind !== "ok") {
            const why = untold(reply);
            change(before === undefined ? { latest: reply, reading: undefined } : { latest: reply, reading: undefined, olderError: why });
            return;
          }
          const pages: Pages = before === undefined ? withNewest(now.current.pages, reply.body) : { newest: now.current.pages?.newest ?? 0, rows: [...(now.current.pages?.rows ?? []), ...reply.body.rows], cursor: reply.body.next_before };
          // A look at what is new ends there; a page being filled goes on until it is full.
          const full = pages.cursor === null || (kind === "first" && had) || pages.rows.length - (kind === "older" ? first : 0) >= HISTORY_PAGE;
          change({ pages, latest: reply, ...(full ? { reading: undefined } : {}) });
          if (full) return;
          before = pages.cursor ?? undefined;
        }
      })();
    },
    [api, key, trigger, state, q],
  );

  useEffect(() => {
    read("first");
    return () => {
      turn.current += 1;
    };
  }, [read]);

  const refetch = useCallback(() => {
    // An older page on its way isn't thrown away for a look at what is new: the next event looks again.
    if (now.current.reading === undefined) read("first");
  }, [read]);
  const loadOlder = useCallback(() => {
    if (now.current.reading === undefined && now.current.pages?.cursor != null) read("older");
  }, [read]);

  return {
    rows: held.pages?.rows,
    more: held.pages?.cursor != null,
    reading: held.reading,
    down: isDown(held.latest),
    failure: held.olderError === undefined ? untold(held.latest) : undefined,
    olderError: held.olderError,
    refetch,
    loadOlder,
  };
}
