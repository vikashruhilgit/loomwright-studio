// The disk page's Loomwright leftovers section (D133): each saved project's latest stored `/janitor` report (the one
// the cockpit already ran and keeps, `loomwright_report_results`), read again here, never re-derived. Its lanes,
// worktrees, stale run state, storage and beside-the-checkout clones, each with janitor's size, action and reason,
// and a link to the project's Cleanup section, where janitor's guarded `act` re-checks the row before it clears it
// (invariant 4, D71). Studio never acts on a Loomwright row from here. Reads only the kernel's own stored files.
import { join } from "node:path";
import type { Store } from "../../store/store.js";
import type { DiskRow, DiskSection } from "./types.js";
import { SECTION_TITLES, bySize, totalOf } from "./types.js";

/** Janitor's groups that hold disk space (`janitor-report.sh` GROUPS). Processes, locks and the like take none. */
export const DISK_GROUPS: readonly string[] = Object.freeze(["lanes", "worktrees", "stale-state", "storage", "plugin-adjacent"]);

/** A stored report body larger than this is not read. */
const MAX_BODY_BYTES = 8 * 1024 * 1024;

interface JanitorRow {
  readonly id: string;
  readonly what: string;
  readonly owner: string;
  readonly state: string;
  readonly evidence: string;
  readonly action: string;
  readonly reason: string;
  readonly size_mb: number | null;
}

const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** The disk-holding rows of one janitor `--json` body, by group; null when the body is not janitor's shape. */
export function janitorDiskRows(body: unknown): { group: string; title: string; rows: JanitorRow[] }[] | null {
  if (typeof body !== "object" || body === null || !Array.isArray((body as { groups?: unknown }).groups)) return null;
  const out: { group: string; title: string; rows: JanitorRow[] }[] = [];
  for (const g of (body as { groups: unknown[] }).groups) {
    if (typeof g !== "object" || g === null) continue;
    const group = text((g as { group?: unknown }).group);
    if (!DISK_GROUPS.includes(group)) continue;
    const rows = Array.isArray((g as { rows?: unknown }).rows) ? ((g as { rows: unknown[] }).rows) : [];
    out.push({
      group,
      title: text((g as { title?: unknown }).title) || group,
      rows: rows
        .filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null && typeof (r as { id?: unknown }).id === "string")
        .map((r) => ({ id: text(r.id), what: text(r.what), owner: text(r.owner), state: text(r.state), evidence: text(r.evidence), action: text(r.action) || "none", reason: text(r.reason), size_mb: typeof r.size_mb === "number" && Number.isFinite(r.size_mb) ? r.size_mb : null })),
    });
  }
  return out;
}

export interface LeftoverDeps {
  readonly store: Store;
  readonly dataDir: string;
  readonly readText: (path: string) => string | undefined;
  readonly now: () => Date;
}

function ageWords(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${Math.max(1, min)} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} days`;
}

export function scanLeftovers(deps: LeftoverDeps): DiskSection {
  const startMs = deps.now().getTime();
  const reports = deps.store
    .prepare<[], { workspace_id: number; path: string; status: string | null; finished_at: string | null; result_path: string | null }>(
      "SELECT w.id AS workspace_id, w.path AS path, r.status AS status, r.finished_at AS finished_at, r.result_path AS result_path FROM saved_workspaces w LEFT JOIN loomwright_report_results r ON r.workspace_id = w.id AND r.report = 'janitor' ORDER BY w.id",
    )
    .all();
  const rows: DiskRow[] = [];
  const notes: string[] = [];
  const firstByKey = new Map<string, { facts: string[] }>();
  for (const rep of reports) {
    const name = rep.path.split("/").pop() ?? rep.path;
    const link = { href: `#/loomwright/${rep.workspace_id}/cleanup`, label: `Open ${name}'s Cleanup` };
    if (rep.status !== "ok" || rep.result_path === null) {
      notes.push(rep.status === null ? `${name}: no janitor report yet; run one from Cleanup in its Settings.` : `${name}: its last janitor report did not finish (${rep.status}).`);
      continue;
    }
    const bodyText = deps.readText(rep.result_path.startsWith("/") ? rep.result_path : join(deps.dataDir, rep.result_path));
    let groups: ReturnType<typeof janitorDiskRows> = null;
    if (bodyText !== undefined && bodyText.length <= MAX_BODY_BYTES) {
      try {
        groups = janitorDiskRows(JSON.parse(bodyText) as unknown);
      } catch {
        groups = null;
      }
    }
    if (groups === null) {
      notes.push(`${name}: its janitor report could not be read.`);
      continue;
    }
    const age = rep.finished_at === null ? null : startMs - Date.parse(rep.finished_at);
    for (const g of groups) {
      for (const r of g.rows) {
        // A machine-wide row (Claude's scratch space, a plugin version) is in every project's report: shown once, so
        // the section's total counts its space once (the live case, 2026-12-17: one scratch root three times).
        const key = `${g.group}\u0000${r.what}\u0000${r.size_mb ?? ""}`;
        const seen = firstByKey.get(key);
        if (seen !== undefined) {
          seen.facts.push(`Also in ${name}'s report.`);
          continue;
        }
        const facts = [`${name} · ${g.title}${age === null || !Number.isFinite(age) ? "" : ` · janitor read it ${ageWords(age)} ago`}`, ...(r.state === "" ? [] : [`state: ${r.state}`]), ...(r.evidence === "" ? [] : [`evidence: ${r.evidence.slice(0, 300)}`])];
        firstByKey.set(key, { facts });
        rows.push({
          id: `${rep.workspace_id}:${r.id}`,
          what: r.what === "" ? r.id : r.what,
          path: null,
          size_mb: r.size_mb,
          kind: "leftover",
          why: r.action === "none" ? `Janitor leaves it: ${r.reason}` : `Janitor can ${r.action} it: ${r.reason}`,
          facts,
          action: null,
          link,
        });
      }
    }
  }
  const end = deps.now();
  return {
    id: "leftovers",
    title: SECTION_TITLES.leftovers,
    state: "ok",
    at: end.toISOString(),
    took_ms: end.getTime() - startMs,
    note: reports.length === 0 ? "No saved project: Loomwright's janitor reports per project." : notes.length === 0 ? null : notes.join(" "),
    rows: bySize(rows),
    actions: [],
    total_mb: totalOf(rows),
  };
}
