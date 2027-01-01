// Moving and deleting several things at once (D342), and what came of it. What couldn't be done stays selected, with why.
import { useState } from "react";
import type { ApiRequest, FrameDeleteResponse, FrameFailed, FrameItem, FramePlaceResponse, StudioBridge } from "../../api/contract";
import { asSentence } from "../../components/Failure/failure-model";
import type { Told } from "../../components/Failure/failure-model";
import { send } from "../loomwright/cockpit-api";
import { replyFailed } from "../schedules/model";
import { titleOfItem } from "./Tile";
import type { Selecting } from "./useSelecting";

/** How many things the kernel takes in one request. */
const AT_ONCE = 200;
const CHECK = "See what the Library says before you try again.";
const MOVE = { action: "Move it", request: "PUT /frame/library/place", undone: "nothing was moved", check: CHECK };
const MOVE_REST = { ...MOVE, undone: "the rest wasn’t moved" };
const DELETE = { action: "Delete it", request: "POST /frame/library/delete", undone: "nothing was deleted", check: "See what the Library and the Trash hold before you try again." };
const DELETE_REST = { ...DELETE, undone: "the rest wasn’t deleted" };

/** What couldn't be done: of how many, and each with its name and why. */
export interface Left {
  readonly did: "moved" | "deleted";
  readonly of: number;
  readonly things: readonly { readonly name: string; readonly why: string }[];
}

export interface Together {
  /** What is going on, and with which things. */
  readonly busy: { readonly did: Left["did"]; readonly ids: ReadonlySet<string> } | null;
  readonly left: Left | null;
  readonly problem: Told | null;
  /** Says why something can't be done at all. */
  refuse(text: string): void;
  forget(): void;
  move(items: readonly FrameItem[], folder: number | null): Promise<void>;
  remove(items: readonly FrameItem[]): Promise<void>;
}

export function useTogether(api: StudioBridge, selecting: Selecting, reload: () => void): Together {
  const [busy, setBusy] = useState<Together["busy"]>(null);
  const [left, setLeft] = useState<Left | null>(null);
  const [problem, setProblem] = useState<Told | null>(null);
  const forget = (): void => {
    setLeft(null);
    setProblem(null);
  };

  const run = async (did: Left["did"], items: readonly FrameItem[], request: (some: readonly FrameItem[]) => ApiRequest): Promise<void> => {
    if (busy !== null || items.length === 0) return;
    setBusy({ did, ids: new Set(items.map((i) => i.id)) });
    forget();
    const failed: FrameFailed[] = [];
    let rest: readonly FrameItem[] = items;
    while (rest.length > 0) {
      const reply = await send<FramePlaceResponse | FrameDeleteResponse>(api, request(rest.slice(0, AT_ONCE)));
      if (reply.kind !== "ok") {
        const { text, report } = replyFailed(reply, did === "moved" ? (rest === items ? MOVE : MOVE_REST) : rest === items ? DELETE : DELETE_REST);
        setProblem({ text: asSentence(text.replace(/\.$/, "")), report });
        break;
      }
      failed.push(...reply.body.failed);
      rest = rest.slice(AT_ONCE);
    }
    const names = new Map(items.map((i) => [i.id, titleOfItem(i)]));
    if (failed.length > 0) setLeft({ did, of: items.length, things: failed.map((f) => ({ name: names.get(f.item) ?? f.item, why: f.message })) });
    // Only what was done leaves the selection: one thing moved by its own list leaves the others selected.
    const not = new Set([...failed.map((f) => f.item), ...rest.map((i) => i.id)]);
    selecting.drop(new Set(items.map((i) => i.id).filter((id) => !not.has(id))));
    setBusy(null);
    reload();
  };

  return {
    busy,
    left,
    problem,
    forget,
    refuse: (text) => {
      setLeft(null);
      setProblem({ text });
    },
    move: (items, folder) => run("moved", items, (some) => ({ method: "PUT", path: "/frame/library/place", body: { items: some.map((i) => i.id), folder } })),
    remove: (items) => run("deleted", items, (some) => ({ method: "POST", path: "/frame/library/delete", body: { items: some.map((i) => ({ item: i.id, made: i.inside?.made ?? null, approved: i.approved, gone: i.gone })) } })),
  };
}
