// What a notification is about, for the app's link (D312): the kernel's own numbers and names, stated by the code that
// records it and kept in its `notification_created` event, never read from its words. A project is found again at each
// read, so a link never leads to a folder that was removed and saved anew.
import { resolvedPath } from "../protected-paths.js";
import type { Store } from "../store/store.js";

/** What the writer knows. Every field is optional; the more it gives, the closer the link opens. */
export interface NotificationAbout {
  /** An approval card. */
  readonly card?: number | undefined;
  /** The saved project, or the run's checkout; and the run in it. */
  readonly project?: number | undefined;
  readonly checkout?: string | null | undefined;
  readonly run?: string | null | undefined;
  readonly lane?: string | undefined;
}

/** `GET /notifications/:id`'s `about`: what of it still stands. */
export interface NotificationTarget {
  /** The card, and whether it still waits on the owner. */
  readonly card: { readonly id: number; readonly pending: boolean } | null;
  /** The saved project the run is in, or null. */
  readonly project: number | null;
  readonly run: { readonly id: string; readonly parallel: boolean } | null;
  readonly lane: string | null;
}

/** A run id as the app's links take it; "(run unknown)" and the like name no run. */
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

const isText = (v: unknown): v is string => typeof v === "string" && v !== "";

/** What notification `id` is about, or `null` when its writer said nothing (every one from before D312). */
export function aboutOf(store: Store, id: number): NotificationTarget | null {
  const text = store
    .prepare<[number], string | null>("SELECT json_extract(payload_json, '$.about') FROM events WHERE kind = 'notification_created' AND json_extract(payload_json, '$.id') = ? ORDER BY id LIMIT 1")
    .pluck()
    .get(id);
  if (text === undefined || text === null) return null;
  const about = JSON.parse(text) as Record<keyof NotificationAbout, unknown>;
  const status = typeof about.card === "number" ? store.prepare<[number], string>("SELECT status FROM approvals WHERE id = ?").pluck().get(about.card) : undefined;
  const checkout = isText(about.checkout) ? resolvedPath(about.checkout) : undefined;
  const named = typeof about.project === "number" ? store.prepare<[number], number>("SELECT id FROM saved_workspaces WHERE id = ?").pluck().get(about.project) : undefined;
  const project = checkout === undefined ? named : store.prepare<[], { id: number; path: string }>("SELECT id, path FROM saved_workspaces ORDER BY id").all().find((w) => resolvedPath(w.path) === checkout)?.id;
  const run = isText(about.run) && RUN_ID.test(about.run) ? about.run : undefined;
  return {
    card: status === undefined ? null : { id: about.card as number, pending: status === "pending" },
    project: project ?? null,
    run: run === undefined ? null : { id: run, parallel: store.prepare<[string], number>("SELECT 1 FROM lane_runs WHERE parent_run_id = ? LIMIT 1").pluck().get(run) !== undefined },
    lane: isText(about.lane) ? about.lane : null,
  };
}
