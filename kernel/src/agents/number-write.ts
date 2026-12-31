// The owner's press that sets one token number of an agent (D327): its number a day, or for one browser task. The same
// write as the Edit form's, for one field. No session reaches it.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { NO_REF, appendEvent } from "../loop/internal.js";
import { numberSaved } from "../budget/token-limits.js";
import type { Store } from "../store/store.js";
import type { AgentAuditKind } from "./charter-files.js";
import { releaseDailyLimitParks } from "./roster.js";
import { agentSettingsPath, readAgentSettings } from "./settings.js";
import { ConcurrentEditError, replaceTogether } from "./settings-write.js";

type Body = Record<string, unknown>;
const bodyOf = (v: unknown): Body => (typeof v === "object" && v !== null && !Array.isArray(v) ? { ...(v as Body) } : {});

/** Writes it, or answers why not. */
export function setTokenNumber(store: Store, scope: "agent" | "browser", id: string, number: number, now: Date): string | undefined {
  const read = readAgentSettings(store.dataDir, id, { homeDir: homedir() });
  if (!read.ok && read.error !== "model_unset") return read.message;
  const file = agentSettingsPath(store.dataDir, id);
  const was = readFileSync(file);
  const next = bodyOf(JSON.parse(was.toString("utf8")));
  const holder = scope === "agent" ? next : bodyOf(next.browser);
  const limits = bodyOf(holder.limits);
  const field = scope === "agent" ? "tokens_per_day" : "tokens";
  if (scope === "browser" && limits.tokens === undefined) return "The browser is off for this member.";
  const old = (limits[field] ?? null) as number | null;
  limits[field] = number;
  holder.limits = limits;
  if (scope === "browser") next.browser = holder;
  const at = now.toISOString();
  try {
    replaceTogether(store, [{ file, was }], [{ file, was, text: `${JSON.stringify(next, null, 2)}\n` }], () => {
      numberSaved(store, { scope, key: id }, old, number, at);
      appendEvent(store, "agent_settings_set" satisfies AgentAuditKind, NO_REF, { id, field: scope === "agent" ? "limits.tokens_per_day" : "browser.limits.tokens", old, new: number, by: "owner" }, at);
    });
  } catch (err) {
    if (err instanceof ConcurrentEditError) return `${file} changed while it was being set; nothing was written.`;
    throw err;
  }
  if (scope === "agent") releaseDailyLimitParks(store, id, at);
  return undefined;
}
