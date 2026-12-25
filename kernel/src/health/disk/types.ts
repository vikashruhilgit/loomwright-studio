// The disk detail page's reading (D133, `docs/proposals/2026-12-17-disk-detail-page.md`): what is taking space, what
// kind of data it is, why each row is or isn't safe to clean, and the named cleanups the kernel can run after an
// owner's card. Mechanism only (invariant 1): sizes and facts, ranked by size, no threshold and no suggestion.

/** The page's sections, each its own bounded scan with its own cache and age. */
export const DISK_SECTIONS = ["docker", "leftovers", "worktrees", "caches", "downloads"] as const;
export type DiskSectionId = (typeof DISK_SECTIONS)[number];

export function isDiskSection(v: unknown): v is DiskSectionId {
  return typeof v === "string" && (DISK_SECTIONS as readonly string[]).includes(v);
}

/** What kind of data a row is: what decides whether cleaning it loses anything. */
export type DiskKind = "cache" | "docker_image" | "docker_build_cache" | "docker_container" | "docker_volume" | "leftover" | "worktree" | "user_data" | "system_temp";

/** How safe a cleanup is, in the page's words: `safe` loses nothing, `caution` costs a rebuild or a re-pull, `risky` may lose data. */
export type DiskSafety = "safe" | "caution" | "risky";

export interface DiskRow {
  /** Unique within its section. */
  readonly id: string;
  readonly what: string;
  readonly path: string | null;
  /** MB, or null when it could not be measured (never 0 for "unknown"). */
  readonly size_mb: number | null;
  readonly kind: DiskKind;
  /** Why it is or isn't safe to clean, in words the page shows. */
  readonly why: string;
  /** The facts behind `why` (a live process, uncommitted files, an unpushed branch), each one line. */
  readonly facts: readonly string[];
  /** The id of the action that cleans it, when one is offered; else null (report only). */
  readonly action: string | null;
  /** Where else it is acted on (Loomwright's Cleanup section), or null. */
  readonly link: { readonly href: string; readonly label: string } | null;
}

/** A named cleanup the kernel can run after the owner's card. */
export interface DiskAction {
  readonly id: string;
  readonly section: DiskSectionId;
  readonly title: string;
  /** The exact command, for the page and the card. A Trash move is shown as `move to Trash: <path>`. */
  readonly command: string;
  /** What it frees, by the scan's figure (MB), or null when unknown. */
  readonly frees_mb: number | null;
  /** What it removes, item by item when the scan lists them (each volume of a volume prune). */
  readonly removes: readonly string[];
  /** What the clean costs. */
  readonly costs: string;
  readonly safety: DiskSafety;
  /** Whether and how it can be undone. */
  readonly undo: string;
  /** D71: false when no check here can prove the clean loses nothing; the page then shows the command, report only. */
  readonly offered: boolean;
  /** D71: the no-loss check this clean passes (and re-runs before it runs), or why it is report only. */
  readonly check: string;
}

export type DiskSectionState = "ok" | "absent" | "unavailable" | "unmeasured";

export interface DiskSection {
  readonly id: DiskSectionId;
  readonly title: string;
  /** `absent`: the tool isn't installed (Docker); `unavailable`: it is, but it didn't answer (the daemon is down); `unmeasured`: never measured yet. */
  readonly state: DiskSectionState;
  /** When the measurement finished, or null when unmeasured. */
  readonly at: string | null;
  /** How long the measurement took. */
  readonly took_ms: number | null;
  /** Why the section is absent, unavailable or partial, or null. */
  readonly note: string | null;
  readonly rows: readonly DiskRow[];
  readonly actions: readonly DiskAction[];
  /** The rows' measured sizes added up (MB). */
  readonly total_mb: number;
}

export const SECTION_TITLES: Readonly<Record<DiskSectionId, string>> = Object.freeze({
  docker: "Docker",
  leftovers: "Loomwright leftovers",
  worktrees: "Worktrees and clones",
  caches: "Caches",
  downloads: "Downloads",
});

export function unmeasured(id: DiskSectionId): DiskSection {
  return { id, title: SECTION_TITLES[id], state: "unmeasured", at: null, took_ms: null, note: null, rows: [], actions: [], total_mb: 0 };
}

export function totalOf(rows: readonly DiskRow[]): number {
  return rows.reduce((sum, r) => sum + (r.size_mb ?? 0), 0);
}

/** Rows ranked by size, the largest first; an unmeasured row last. Ranking is the only order: no threshold (invariant 1). */
export function bySize<T extends { readonly size_mb: number | null; readonly id: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => (b.size_mb ?? -1) - (a.size_mb ?? -1) || a.id.localeCompare(b.id));
}
