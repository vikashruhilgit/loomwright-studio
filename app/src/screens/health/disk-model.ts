// The disk detail page's words (D133). Pure. No threshold ships (invariant 1): sizes are ink, never coloured by how
// big they are. The only colours are a cleanup's safety word (Docker's own volume risk is the one `danger`) and a
// failed read, both about the action or the read, never about the machine.
import type { BadgeTone } from "../../components/Badge/Badge";
import type { DiskCleanRecord, DiskKind, DiskSafety, DiskSection } from "../../api/contract";
import { formatAge } from "./model";

export const DISK_TEST_IDS = {
  screen: "disk-screen",
  link: "health-disk-link",
  back: "disk-back",
  section: "disk-section",
  measure: "disk-measure",
  stamp: "disk-stamp",
  note: "disk-note",
  row: "disk-row",
  action: "disk-action",
  clean: "disk-clean",
  confirm: "disk-confirm",
  confirmAsk: "disk-confirm-ask",
  confirmCancel: "disk-confirm-cancel",
  asked: "disk-asked",
  refused: "disk-refused",
  cleans: "disk-cleans",
  cleanRow: "disk-clean-row",
  composition: "disk-composition",
  reportOnly: "disk-report-only",
  check: "disk-check",
  problem: "disk-problem",
} as const;

/** The hash of the page, under System health. */
export const DISK_HASH = "#/health/disk";

/** Whether `hash` names the disk detail page (`#/health/disk`, with or without a trailing slash or query). */
export function isDiskHash(hash: string): boolean {
  return /^#\/health\/disk\/?(?:\?.*)?$/.test(hash);
}

/** How often the page re-reads while a section is being measured or a clean is running. */
export const DISK_POLL_MS = 2_000;

/** What kind of data a row is, as the page says it. */
export const KIND_WORDS: Readonly<Record<DiskKind, string>> = Object.freeze({
  cache: "regenerable cache",
  docker_image: "Docker images",
  docker_build_cache: "regenerable cache",
  docker_container: "Docker containers",
  docker_volume: "may hold data",
  leftover: "run leftover",
  worktree: "worktree",
  user_data: "your data",
  system_temp: "system temp",
});

export function safetyTone(s: DiskSafety): BadgeTone {
  return s === "risky" ? "danger" : s === "caution" ? "attention" : "neutral";
}

export const SAFETY_WORDS: Readonly<Record<DiskSafety, string>> = Object.freeze({ safe: "safe", caution: "costs a rebuild", risky: "may lose data" });

/** When a section was measured and how long it took, or why it wasn't. */
export function stampText(s: DiskSection, nowMs: number, measuring: boolean): string {
  if (measuring) return s.at === null ? "Measuring…" : `Measuring again… (last measured ${formatAge((nowMs - Date.parse(s.at)) / 1000)} ago)`;
  if (s.at === null) return "Not measured yet.";
  const age = Math.max(0, (nowMs - Date.parse(s.at)) / 1000);
  const took = s.took_ms === null ? "" : `, took ${s.took_ms < 1000 ? `${s.took_ms} ms` : `${(s.took_ms / 1000).toFixed(1)} s`}`;
  return `Measured ${age < 2 ? "just now" : `${formatAge(age)} ago`}${took}.`;
}

/** What an unmeasured section reads until the owner presses Measure. */
export const UNMEASURED_TEXT: Readonly<Record<DiskSection["id"], string>> = Object.freeze({
  docker: "Docker's disk use is read when the page opens.",
  leftovers: "Read from each project's latest janitor report.",
  worktrees: "Measured when you ask: it sizes each saved checkout's worktrees and asks git what is unsaved in each.",
  caches: "Measured when you ask: it sizes each known cache folder on this machine, one at a time.",
  downloads: "Measured when you ask: it sizes the items at the top of your Downloads folder.",
});

/** The outcome of a clean card, in the kernel's words once settled. */
export function cleanOutcomeText(c: DiskCleanRecord): string {
  if (c.text !== null) return c.text;
  if (c.status === "pending") return "Waiting for your approval.";
  return "Approved: the kernel checks it again before it runs.";
}

/** The page's honest limits. */
export const DISK_LIMITS =
  "Folder sizes come from du, so space two folders share (APFS clones, pnpm's hard links) is counted in each, and the sections can add up to more than is used. Docker's sizes and reclaimable figures are Docker's own. Measuring never deletes anything. A cleanup acts only after you approve its own card, and the kernel checks it again just before it runs. Once it runs, only a move to the Trash can be undone: each cleanup says whether it can.";
