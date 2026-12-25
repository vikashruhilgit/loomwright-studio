// The AI providers page's reads. Only this page asks Grok and Cursor whether they are signed in (D201), and only while it
// is on screen: `active` is false on every other Settings pane, so opening one of those starts nothing. The kernel keeps
// each answer ten minutes, so coming back asks it again and costs nothing until then; Check again looks now.
import { useCallback, useEffect, useRef, useState } from "react";
import type { DetectResponse, SavedWorkspacesResponse, SignInsResponse, StudioBridge } from "../../api/contract";
import { readAiRouting, readDetect, send } from "../loomwright/cockpit-api";
import { NOT_READ, type Read, type Reply, nextRead } from "../schedules/model";
import { type ProjectRouting, projectNames } from "./ai-providers-model";

/** A project whose routing the kernel is still reading is asked again after this long, a few times. */
export const READING_RETRY_MS = 3_000;
const READING_TRIES = 6;

export interface AiProviders {
  readonly signIns: Read<SignInsResponse>;
  readonly detect: Read<DetectResponse>;
  /** A look is in flight. */
  readonly looking: boolean;
  /** `undefined` until the saved projects were read once. */
  readonly projects: readonly ProjectRouting[] | undefined;
  readonly projectsFailed: boolean;
  readonly checkAgain: () => void;
}

export function useAiProviders(api: StudioBridge, active: boolean, offline: boolean): AiProviders {
  const [signIns, setSignIns] = useState<Read<SignInsResponse>>(NOT_READ);
  const [detect, setDetect] = useState<Read<DetectResponse>>(NOT_READ);
  const [looking, setLooking] = useState(false);
  const [projects, setProjects] = useState<readonly ProjectRouting[] | undefined>(undefined);
  const [projectsFailed, setProjectsFailed] = useState(false);
  const look = useRef(0);
  const walk = useRef(0);

  const lookNow = useCallback(
    (fresh: boolean) => {
      look.current += 1;
      const mine = look.current;
      const land = <R,>(set: (f: (prev: Read<R>) => Read<R>) => void) => (reply: Reply<R>): void => {
        if (look.current === mine) set((prev) => nextRead(prev, reply));
      };
      setLooking(true);
      const signs = send<SignInsResponse>(api, fresh ? { method: "POST", path: "/detect/sign-ins/refresh" } : { method: "GET", path: "/detect/sign-ins" }).then(land(setSignIns));
      const mac = (fresh ? send<DetectResponse>(api, { method: "POST", path: "/detect/refresh" }) : readDetect(api)).then(land(setDetect));
      void Promise.all([signs, mac]).then(() => {
        if (look.current === mine) setLooking(false);
      });
    },
    [api],
  );

  // One project at a time: a page that lists ten projects must not start ten reads at once.
  const readProjects = useCallback(async () => {
    walk.current += 1;
    const mine = walk.current;
    const saved = await send<SavedWorkspacesResponse>(api, { method: "GET", path: "/workspaces" });
    if (walk.current !== mine) return;
    setProjectsFailed(saved.kind !== "ok");
    if (saved.kind !== "ok") return;
    const names = projectNames(saved.body.workspaces);
    setProjects((prev) => saved.body.workspaces.map((w) => ({ id: w.id, name: names.get(w.id) ?? "", view: prev?.find((p) => p.id === w.id)?.view })));
    let left = saved.body.workspaces.map((w) => w.id);
    for (let i = 0; i < READING_TRIES && left.length > 0; i += 1) {
      const again: number[] = [];
      for (const id of left) {
        const reply = await readAiRouting(api, id);
        if (walk.current !== mine) return;
        const view = reply.kind === "ok" ? reply.body.routing : ({ state: "absent", why: "it couldn't be read", plugin_version: null } as const);
        if (view.state === "reading") again.push(id);
        setProjects((prev) => prev?.map((p) => (p.id === id ? { ...p, view } : p)));
      }
      left = again;
      if (left.length > 0) await new Promise((r) => setTimeout(r, READING_RETRY_MS));
      if (walk.current !== mine) return;
    }
  }, [api]);

  useEffect(() => {
    if (!active || offline) return;
    lookNow(false);
    void readProjects();
  }, [active, offline, lookNow, readProjects]);

  useEffect(
    () => () => {
      look.current += 1;
      walk.current += 1;
    },
    [],
  );

  const checkAgain = useCallback(() => {
    lookNow(true);
    void readProjects();
  }, [lookNow, readProjects]);

  return { signIns, detect, looking, projects, projectsFailed, checkAgain };
}
