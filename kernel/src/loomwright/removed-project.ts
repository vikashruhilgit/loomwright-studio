// D313: what a project the owner removed still holds back. Its row is in `removed_workspaces` until the owner's Undo
// (`../console/workspaces.ts`), so everything that reads `saved_workspaces` leaves it out. A run is found by its folder
// too, so what goes on with a run by itself (`./coordinator-wake.ts`, `./auto-resume.ts`) asks here. Reads only.
import { resolve } from "node:path";
import { readLoomwrightActionMode } from "../store/migrations/027_loomwright_cockpit.js";
import type { Store } from "../store/store.js";

/** The cockpit command whose Automate mode a run's own steps respect. */
const AUTOMATE_ACTION = "automate";

/** Why a run may not go on by itself: its project was removed, or its project's Automate mode is Manual. */
export type ProjectBlock = "project_removed" | "automate_mode_manual";

/**
 * What the project of a run in `checkout` says about it going on by itself. A run started from a project's page names
 * that project (`workspaceId`) and stops with it. Any other run (a playbook's) is not the project's, so a removal
 * doesn't stop it, but the Manual mode the owner set for the folder still does, removed or not.
 */
export function projectBlock(store: Store, checkout: string, workspaceId?: number): ProjectBlock | undefined {
  const manual = (id: number): ProjectBlock | undefined => (readLoomwrightActionMode(store, id, AUTOMATE_ACTION) === "manual" ? "automate_mode_manual" : undefined);
  if (workspaceId !== undefined) {
    const saved = store.prepare<[number], number>("SELECT 1 FROM saved_workspaces WHERE id = ?").pluck().get(workspaceId) !== undefined;
    return saved ? manual(workspaceId) : "project_removed";
  }
  const want = resolve(checkout);
  const at = (table: "saved_workspaces" | "removed_workspaces", newest: string): number | undefined =>
    store
      .prepare<[], { id: number; path: string }>(`SELECT id, path FROM ${table} ORDER BY ${newest}`)
      .all()
      .find((w) => resolve(w.path) === want)?.id;
  const id = at("saved_workspaces", "id") ?? at("removed_workspaces", "removed_at DESC, id DESC");
  return id === undefined ? undefined : manual(id);
}
