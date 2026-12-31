// D120: how many phases Loomwright's tier routing (L19, Loomwright 18.25.0, `automate-routes-each-item-by-tier`) skipped,
// per item of a run, read from the run file's own lines. Read-only; nothing here routes an item (Loomwright owns that).
//
// What Loomwright writes (`skills/automate-loop/per-item-loop.md` "Tier routing", `run-file.md`): a run whose
// `## Run Config` carries `- tiering: on` gets a `tier` step between `picked` and `plan`, which appends to `## Progress`
//   `- <ts> picked <item>`                            (the item starts)
//   `- <ts> tier: trivial|standard|risky (<reasons>)` (the script's verdict)
//   `- <ts> tier brief written <brief>`               (trivial only: no Launch Pad, no Plan Review; straight to run)
//   `- <ts> tier: trivial → standard (<why>)`         (a trivial item re-routed to plan: the phases ran after all)
//   `- <ts> tier_override_refused: <r> — tier stays risky`
// So an item skipped Launch Pad and Plan Review when its segment has a trivial verdict and a `tier brief written` line
// and no later re-route. A standard or risky item skips nothing. A run with no `tiering:` line (every run started
// before 18.25.0) and every lane run file (a lane never tiers) has no tier step: the figure says so, never zero.
//
// Live (2026-12-17): run automate-2026-12-09-005520 is a `--parallel 3` run started on 18.11.x, so it has no tier data;
// the figure fills in from the first sequential run started on 18.25.0 or later (installed: 18.24.2 on this Mac).
// Honest limit: in Loomwright's branch mode the run file lives on the meta branch, not in the checkout, so the route
// reports `run_file_missing` there.

import { readRunText } from "../fence/read-plain.js";
import { existsSync } from "node:fs";
import type { ContributedRouteRequest, ContributedRouteResponse } from "../features/contribution.js";
import { runFileOf } from "../health/hold.js";
import type { Store } from "../store/index.js";
import { isRunId } from "./run-state.js";

/** The phases a trivial item skips. */
export const TRIVIAL_SKIPS = Object.freeze(["launch_pad", "plan_review"] as const);
export type SkippedPhase = (typeof TRIVIAL_SKIPS)[number];
export type Tier = "trivial" | "standard" | "risky";

export interface ItemTier {
  readonly item: string;
  readonly tier: Tier | null;
  readonly reasons: string | null;
  /** `rerouted`: trivial, then sent to plan (`tier: trivial → standard`). */
  readonly rerouted: boolean;
  readonly phases_skipped: readonly SkippedPhase[];
}

export interface RunTiers {
  /** The run's `- tiering:` line: `on`, `off`, or `absent` (a run before 18.25.0, or a lane run file). */
  readonly tiering: "on" | "off" | "absent";
  readonly items: readonly ItemTier[];
  readonly items_skipping: number;
  readonly phases_skipped: number;
  /** One plain line for the run page. */
  readonly line: string;
}

const PROGRESS_LINE = /^- (\S+) (.*)$/;
const VERDICT = /^tier: (trivial|standard|risky) \((.*)\)$/;
const REROUTE = /^tier: trivial → standard \(/;

/** Pure: the run file's tier record, per picked item, in order. */
export function runTiers(text: string): RunTiers {
  const lines = text.split("\n");
  const config = sectionOf(lines, "## Run Config");
  const t = config.map((l) => /^- tiering: (on|off)\b/.exec(l)?.[1]).find((v) => v !== undefined);
  const tiering: RunTiers["tiering"] = t === "on" || t === "off" ? t : "absent";
  const items: { item: string; tier: Tier | null; reasons: string | null; brief: boolean; rerouted: boolean }[] = [];
  for (const raw of sectionOf(lines, "## Progress")) {
    const m = PROGRESS_LINE.exec(raw);
    if (m === null) continue;
    const rest = m[2] as string;
    if (rest.startsWith("picked ")) {
      items.push({ item: rest.slice("picked ".length).trim(), tier: null, reasons: null, brief: false, rerouted: false });
      continue;
    }
    const cur = items.at(-1);
    if (cur === undefined) continue;
    const v = VERDICT.exec(rest);
    if (v !== null) {
      cur.tier = v[1] as Tier;
      cur.reasons = v[2] as string;
    } else if (rest.startsWith("tier brief written ")) cur.brief = true;
    else if (REROUTE.test(rest)) {
      cur.rerouted = true;
      cur.tier = "standard";
    }
  }
  // A re-pick of the same item (a resume) folds into its latest segment.
  const byItem = new Map<string, ItemTier>();
  for (const i of items) {
    const prev = byItem.get(i.item);
    const skipped: readonly SkippedPhase[] = i.brief && !i.rerouted && i.tier === "trivial" ? TRIVIAL_SKIPS : [];
    if (prev !== undefined && i.tier === null) continue;
    byItem.set(i.item, { item: i.item, tier: i.tier, reasons: i.reasons, rerouted: i.rerouted || (prev?.rerouted ?? false), phases_skipped: skipped });
  }
  const out = [...byItem.values()];
  const skipping = out.filter((i) => i.phases_skipped.length > 0).length;
  const phases = out.reduce((n, i) => n + i.phases_skipped.length, 0);
  const tiered = out.filter((i) => i.tier !== null).length;
  const line =
    tiering === "absent"
      ? "Not tiered: this run started before Loomwright 18.25.0, or it is a parallel run (lanes never tier)."
      : tiering === "off"
        ? "Tier routing is off for this run (.supervisor/config.json)."
        : `${skipping} of ${tiered} tiered item${tiered === 1 ? "" : "s"} skipped Launch Pad and Plan Review (${phases} phase${phases === 1 ? "" : "s"} skipped).`;
  return { tiering, items: out, items_skipping: skipping, phases_skipped: phases, line };
}

function sectionOf(lines: readonly string[], heading: string): string[] {
  const start = lines.findIndex((l) => l.trim() === heading || l.startsWith(`${heading} `));
  if (start < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (l.startsWith("## ")) break;
    out.push(l);
  }
  return out;
}

/** `GET /automate/tiers/:run_id?workspace_id=<saved project>`: the figure for one run of a saved project. */
export async function runTiersRoute(req: ContributedRouteRequest): Promise<ContributedRouteResponse> {
  const id = /^[1-9]\d{0,15}$/.test(req.query.workspace_id ?? "") ? Number(req.query.workspace_id) : undefined;
  if (id === undefined) return { status: 400, body: { error: "invalid_query", message: "needs ?workspace_id=<saved project id>" } };
  const runId = req.params.run_id;
  if (!isRunId(runId)) return { status: 400, body: { error: "invalid_run_id" } };
  const path = workspacePath(req.store, id);
  if (path === undefined) return { status: 404, body: { error: "no_such_workspace" } };
  const file = runFileOf(path, runId);
  if (!existsSync(file)) return { status: 404, body: { error: "run_file_missing", message: "the run file is not in the checkout (Loomwright's branch mode keeps it on the meta branch)" } };
  return { status: 200, body: { workspace_id: id, run_id: runId, ...runTiers(readRunText(file)) } };
}

function workspacePath(store: Store, id: number): string | undefined {
  return store.prepare<[number], string>("SELECT path FROM saved_workspaces WHERE id = ?").pluck().get(id);
}
