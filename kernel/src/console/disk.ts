// The console's disk detail part (D133): what takes space, what is safe to clean, and the owner's cleanups.
//
//   routes  GET  /health/disk            {sections: DiskSection[], measuring: DiskSectionId[], cleans: CleanRecord[]}:
//                                         each section's last measurement (or `unmeasured`), served at once. The first
//                                         read measures only the cheap sections (Docker's df, the stored janitor
//                                         reports); a du-heavy one waits for the owner's Measure.
//           POST /health/disk/measure    body {section}: starts a fresh scan of that section unless one is running,
//                                         and answers {measuring: true} at once; the page re-reads GET to see it end
//           POST /health/disk/clean      body {action}: the owner asks for one cleanup; the kernel re-resolves it
//                                         and holds one approval card (`../health/disk/clean.ts`), and answers
//                                         {approval_id, deduped}, or 409 {error: not_offered|refused, message}; the
//                                         owner's command only (403 session_refused from a kernel session)
//   due     each decided clean card one step on (`DiskCleaner.settle`): re-check, then the one command
//
// Scans only read (invariant 3), and each is bounded: a time limit per tool call, a deadline per section, one scan per
// section at a time, kept until the owner measures again. No threshold ships (invariant 1).
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { ContributedRoute, ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { HOST_DEPS, lsofPath } from "../health/index.js";
import type { ExecFn } from "../health/index.js";
import { scanCaches, scanDownloads } from "../health/disk/caches.js";
import { DiskCleaner, dueCards, isCleanRequest, recentCleans, requestClean } from "../health/disk/clean.js";
import type { CleanContext } from "../health/disk/clean.js";
import { scanDocker } from "../health/disk/docker.js";
import type { DiskFs } from "../health/disk/fs.js";
import { REAL_FS, findTool, toolDirs } from "../health/disk/fs.js";
import { scanLeftovers } from "../health/disk/leftovers.js";
import { DISK_SECTIONS, isDiskSection, unmeasured } from "../health/disk/types.js";
import type { DiskSection, DiskSectionId } from "../health/disk/types.js";
import { scanWorktrees } from "../health/disk/worktrees.js";
import type { DueWorkContext } from "../loop/types.js";
import type { Store } from "../store/store.js";
import { emptyConsolePart } from "./types.js";
import type { ConsolePart } from "./types.js";

/** The sections the first read measures by itself: each is one quick call, never a folder walk. */
export const CHEAP_SECTIONS: readonly DiskSectionId[] = Object.freeze(["docker", "leftovers"]);

export interface DiskPartOptions {
  readonly exec?: ExecFn;
  readonly fs?: DiskFs;
  readonly home?: string;
  readonly tmpdir?: string;
  readonly envPath?: string;
  readonly readText?: (path: string) => string | undefined;
  readonly cleaner?: DiskCleaner;
}

/** What a section measured before a cleanup ran says until it is measured again. */
export const STALE_NOTE = "A cleanup ran since this was measured: measure again for current sizes.";

/** The section an action id belongs to (its prefix). */
export function sectionOfAction(id: string): DiskSectionId {
  return id.startsWith("docker.") ? "docker" : id.startsWith("downloads.") ? "downloads" : "caches";
}

interface Slot {
  value: DiskSection | undefined;
  running: Promise<void> | undefined;
}

export function makeDiskPart(options: DiskPartOptions = {}): ConsolePart {
  const exec = options.exec ?? ((file, args, o) => HOST_DEPS.exec(file, args, o));
  const fs = options.fs ?? REAL_FS;
  const home = options.home ?? homedir();
  const tmp = options.tmpdir ?? tmpdir();
  const dirs = toolDirs(home, options.envPath ?? process.env.PATH);
  const readText = options.readText ?? ((path) => HOST_DEPS.readText(path));
  const cleaner = options.cleaner ?? new DiskCleaner();
  const stale = new Set<DiskSectionId>();
  const slots = new Map<DiskSectionId, Slot>(DISK_SECTIONS.map((id) => [id, { value: undefined, running: undefined }]));

  const checkoutsOf = (store: Store): { path: string; id: number }[] => store.prepare<[], { id: number; path: string }>("SELECT id, path FROM saved_workspaces ORDER BY id").all();
  const contextOf = (store: Store, now: () => Date): CleanContext => {
    const checkouts = checkoutsOf(store).map((w) => w.path);
    return {
      exec,
      fs,
      home,
      tmpdir: tmp,
      toolDirs: dirs,
      docker: findTool("docker", dirs, fs),
      protectedRoots: [store.dataDir, join(home, ".loomwright-studio"), join(home, "studio-work"), join(home, ".claude"), ...checkouts, ...checkouts.map((c) => `${c}-lanes`)],
      trash: join(home, ".Trash"),
      downloads: join(home, "Downloads"),
      now,
    };
  };
  const scan = async (id: DiskSectionId, store: Store, now: () => Date): Promise<DiskSection> => {
    const ctx = contextOf(store, now);
    switch (id) {
      case "docker":
        return scanDocker({ exec, docker: ctx.docker, now });
      case "leftovers":
        return scanLeftovers({ store, dataDir: store.dataDir, readText, now });
      case "worktrees": {
        const ws = checkoutsOf(store);
        return scanWorktrees({ exec, git: findTool("git", dirs, fs) ?? "/usr/bin/git", lsof: lsofPath(HOST_DEPS.fileExists), checkouts: ws.map((w) => w.path), workspaceIds: Object.fromEntries(ws.map((w) => [w.path, w.id])), now });
      }
      case "caches":
        return scanCaches({ exec, fs, home, tmpdir: tmp, toolDirs: dirs, now });
      case "downloads":
        return scanDownloads({ exec, fs, home, tmpdir: tmp, toolDirs: dirs, now, downloads: ctx.downloads });
    }
  };
  const start = (id: DiskSectionId, store: Store, now: () => Date): void => {
    const slot = slots.get(id);
    if (slot === undefined || slot.running !== undefined) return;
    stale.delete(id);
    slot.running = scan(id, store, now)
      .then((v) => {
        slot.value = v;
      })
      .catch((e: unknown) => {
        slot.value = { ...unmeasured(id), state: "unavailable", at: now().toISOString(), took_ms: null, note: `The scan failed: ${e instanceof Error ? e.message : String(e)}` };
      })
      .finally(() => {
        slot.running = undefined;
      });
  };
  const view = (): { sections: DiskSection[]; measuring: DiskSectionId[] } => ({
    sections: DISK_SECTIONS.map((id) => {
      const v = slots.get(id)?.value;
      if (v === undefined) return unmeasured(id);
      return stale.has(id) ? { ...v, note: [v.note, STALE_NOTE].filter((n) => n !== null).join(" ") } : v;
    }),
    measuring: DISK_SECTIONS.filter((id) => slots.get(id)?.running !== undefined),
  });

  const routes: ContributedRoute[] = [
    {
      method: "GET",
      path: "/health/disk",
      handler(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
        for (const id of CHEAP_SECTIONS) if (slots.get(id)?.value === undefined) start(id, req.store, req.now);
        return Promise.resolve({ status: 200, body: { ...view(), cleans: recentCleans(req.store) } });
      },
    },
    {
      method: "POST",
      path: "/health/disk/measure",
      handler(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
        const section = (req.body as { section?: unknown } | null)?.section;
        if (!isDiskSection(section)) return Promise.resolve({ status: 400, body: { error: "invalid_input", message: `body must be {section: ${DISK_SECTIONS.join("|")}}` } });
        start(section, req.store, req.now);
        return Promise.resolve({ status: 200, body: { measuring: true } });
      },
    },
    {
      method: "POST",
      path: "/health/disk/clean",
      async handler(req): Promise<ContributedRouteResponse> {
        if (req.caller?.client === "session") return { status: 403, body: { error: "session_refused", message: "A cleanup is the owner's command from the disk page; a session can't ask for one." } };
        if (!isCleanRequest(req.body)) return { status: 400, body: { error: "invalid_input", message: "body must be {action} as GET /health/disk gave it" } };
        const answer = await requestClean(req.store, req.body.action, contextOf(req.store, req.now));
        if (!answer.ok) return { status: 409, body: { error: answer.error, message: answer.message } };
        return { status: 200, body: { approval_id: answer.approval_id, deduped: answer.deduped } };
      },
    },
  ];
  const settle = async (ctx: DueWorkContext): Promise<void> => {
    if (dueCards(ctx.store).length === 0) return;
    const settled = await cleaner.settle(ctx.store, contextOf(ctx.store, ctx.now));
    // A clean changes what its section shows: the page must not show the old sizes as current.
    for (const s of settled) if (s.outcome === "started") stale.add(sectionOfAction(s.action_id));
  };
  return Object.freeze({ ...emptyConsolePart("disk"), routes: Object.freeze(routes), dueWork: Object.freeze([settle]) });
}

/** Whether `method path` is the disk page's clean: refused to a kernel-started session by the API server (D133). */
export function isDiskActionWrite(method: string | undefined, path: string): boolean {
  return method === "POST" && path === "/health/disk/clean";
}

export const diskPart: ConsolePart = makeDiskPart();
